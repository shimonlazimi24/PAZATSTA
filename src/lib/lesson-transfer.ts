import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { sendNotice } from "@/lib/email";
import { formatDateInIsrael } from "@/lib/date-utils";
import { expirePendingForSlotInTx, restoreAvailabilityForLesson } from "@/lib/expire-pending-lessons";
import { formatIsraelYYYYMMDD, utcDayBounds } from "@/lib/dates";
import { teacherMatchesTopic } from "@/lib/topics";
import { teachersAllowed } from "@/lib/teacher-permissions";
import { isPhoneOnlyEmail } from "@/lib/phone-only";
import { isValidDeliveryEmail } from "@/lib/validation";

/**
 * Moving a private lesson to another teacher, same date and time. Used by the
 * admin (straight away) and by a teacher-to-teacher swap (after the other
 * teacher accepts). The old teacher's slot returns to their availability and
 * the new teacher's matching slot is taken.
 */

export function loadTransferLesson(id: string) {
  return prisma.lesson.findUnique({
    where: { id },
    include: {
      teacher: { select: { id: true, email: true, name: true, teacherProfile: { select: { displayName: true } } } },
      student: { select: { email: true, name: true, studentProfile: { select: { parentEmail: true, studentFullName: true } } } },
    },
  });
}
export type TransferLesson = NonNullable<Awaited<ReturnType<typeof loadTransferLesson>>>;

export function findPrivateTeacher(id: string) {
  return prisma.user.findFirst({
    where: { id, role: "teacher", ...teachersAllowed("private") },
    select: { id: true, email: true, name: true, teacherProfile: { select: { displayName: true } } },
  });
}
export type TransferTeacher = NonNullable<Awaited<ReturnType<typeof findPrivateTeacher>>>;

export function teacherLabel(t: { name: string | null; teacherProfile?: { displayName: string | null } | null }): string {
  return t.teacherProfile?.displayName || t.name || "המורה";
}

export function transferStudentName(lesson: TransferLesson): string {
  return lesson.student.studentProfile?.studentFullName?.trim() || lesson.student.name || "תלמיד";
}

export function transferWhen(lesson: { date: Date; startTime: string; endTime: string }): string {
  return `${formatDateInIsrael(lesson.date)}, ${lesson.startTime}–${lesson.endTime}`;
}

/** Teachers who could take the lesson: allowed for private lessons, with whether they teach the topic and are free then. */
export async function transferCandidates(lesson: TransferLesson) {
  const [teachers, busy] = await Promise.all([
    prisma.user.findMany({
      where: { role: "teacher", id: { not: lesson.teacherId }, ...teachersAllowed("private") },
      select: { id: true, name: true, email: true, teacherProfile: { select: { displayName: true, specialties: true } } },
      orderBy: { name: "asc" },
    }),
    prisma.lesson.findMany({
      // The whole calendar day, as booking and rescheduling match it: stored times of day can differ.
      where: { date: utcDayBounds(formatIsraelYYYYMMDD(lesson.date)), startTime: lesson.startTime, workshopId: null, status: { not: "canceled" }, id: { not: lesson.id } },
      select: { teacherId: true },
    }),
  ]);
  const busyIds = new Set(busy.map((b) => b.teacherId));
  return teachers.map((t) => ({
    id: t.id,
    name: t.teacherProfile?.displayName || t.name || t.email,
    teachesTopic: lesson.topic ? teacherMatchesTopic(t.teacherProfile?.specialties ?? [], lesson.topic) : true,
    busy: busyIds.has(t.id),
  }));
}

export type MoveResult = { ok: true } | { ok: false; status: number; error: string };

/**
 * Moves the lesson in one transaction. `inTx` runs first inside it and may throw
 * an error with `code: "STALE"` to stop the move.
 */
export async function moveLessonToTeacher(
  lesson: TransferLesson,
  newTeacherId: string,
  inTx?: (tx: Prisma.TransactionClient) => Promise<void>
): Promise<MoveResult> {
  const dateStr = formatIsraelYYYYMMDD(lesson.date);
  const day = utcDayBounds(dateStr);
  try {
    await prisma.$transaction(async (tx) => {
      if (inTx) await inTx(tx);
      // A lapsed pending request of the new teacher at that time does not block the move.
      await expirePendingForSlotInTx(tx, newTeacherId, dateStr, lesson.startTime);
      const clash = await tx.lesson.findFirst({
        where: { teacherId: newTeacherId, date: day, startTime: lesson.startTime, workshopId: null, status: { not: "canceled" } },
        select: { id: true },
      });
      if (clash) throw Object.assign(new Error("BUSY"), { code: "BUSY" });
      await restoreAvailabilityForLesson(tx, lesson);
      await tx.availability.deleteMany({ where: { teacherId: newTeacherId, date: day, startTime: lesson.startTime } });
      await tx.lesson.update({
        where: { id: lesson.id },
        data: {
          teacherId: newTeacherId,
          // A request still waiting for approval gets a full window with the new teacher.
          ...(lesson.status === "pending_approval" ? { approvalExpiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000) } : {}),
        },
      });
      // Any open swap request for this lesson no longer applies.
      await tx.lessonSwapRequest.updateMany({ where: { lessonId: lesson.id, status: "pending" }, data: { status: "expired", respondedAt: new Date() } });
    });
    return { ok: true };
  } catch (e) {
    const code = (e as { code?: string })?.code;
    if (code === "STALE") return { ok: false, status: 409, error: "הבקשה כבר לא בתוקף" };
    if (code === "BUSY") return { ok: false, status: 409, error: "למורה הזה כבר יש שיעור באותה שעה" };
    // The unique (teacher, date, start) also counts a canceled lesson at that time.
    if (code === "P2002") return { ok: false, status: 409, error: "למורה הזה כבר רשום שיעור (גם אם בוטל) באותה שעה" };
    console.error("[lesson-transfer]", e);
    return { ok: false, status: 500, error: "ההעברה נכשלה" };
  }
}

/** Tells the old teacher, the new teacher and the student. `bySwap`: the new teacher accepted the old teacher's request. */
export async function notifyTransfer(lesson: TransferLesson, newTeacher: TransferTeacher, bySwap = false): Promise<void> {
  const when = transferWhen(lesson);
  const studentName = transferStudentName(lesson);
  const newName = teacherLabel(newTeacher);
  const topic = lesson.topic ? ` (${lesson.topic})` : "";
  const studentTo = [
    ...(isPhoneOnlyEmail(lesson.student.email) ? [] : [lesson.student.email]),
    ...(lesson.student.studentProfile?.parentEmail ? [lesson.student.studentProfile.parentEmail] : []),
  ].filter(isValidDeliveryEmail);
  const pending = lesson.status === "pending_approval";
  await Promise.allSettled([
    sendNotice(
      "sendLessonTransferredOldTeacher",
      [lesson.teacher.email].filter(isValidDeliveryEmail),
      bySwap ? "בקשת ההחלפה אושרה" : "השיעור הועבר למורה אחר",
      bySwap ? "בקשת ההחלפה אושרה" : "השיעור הועבר",
      [
        bySwap
          ? `${newName} אישר/ה את הבקשה, והשיעור עם ${studentName} ב${when}${topic} עבר אליו/ה.`
          : `השיעור עם ${studentName} ב${when}${topic} הועבר ל${newName}.`,
        "אין צורך לעשות דבר. השעה חזרה לזמינות שלך.",
      ]
    ),
    sendNotice(
      "sendLessonTransferredNewTeacher",
      [newTeacher.email].filter(isValidDeliveryEmail),
      bySwap ? "השיעור עבר אליך" : "שובץ לך שיעור חדש",
      bySwap ? "השיעור עבר אליך" : "שובץ לך שיעור",
      [
        bySwap ? `אישרת להחליף, והשיעור עם ${studentName} ב${when}${topic} מופיע עכשיו אצלך.` : `שובץ לך שיעור עם ${studentName} ב${when}${topic}.`,
        pending ? "השיעור ממתין לאישור שלך." : "השיעור כבר מאושר.",
      ],
      { label: "לשיעורים שלי", path: "/teacher/dashboard" }
    ),
    sendNotice("sendLessonTransferredStudent", studentTo, "עדכון: מורה אחר יעביר את השיעור", "המורה של השיעור התחלף", [
      `השיעור של ${studentName} ב${when}${topic} יועבר על ידי ${newName}.`,
      "המועד נשאר בדיוק אותו מועד.",
    ]),
  ]);
}
