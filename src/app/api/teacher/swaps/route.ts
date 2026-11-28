import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { getUserFromSession } from "@/lib/auth";
import { sendNotice } from "@/lib/email";
import { formatIsraelYYYYMMDD, isLessonStarted } from "@/lib/dates";
import { isValidDeliveryEmail } from "@/lib/validation";
import { getTeacherPermissions, NO_PERMISSION_MESSAGE } from "@/lib/teacher-permissions";
import { findPrivateTeacher, loadTransferLesson, teacherLabel, transferCandidates, transferStudentName, transferWhen, type TransferLesson } from "@/lib/lesson-transfer";

export const dynamic = "force-dynamic";

/**
 * Teacher-to-teacher swap: a teacher who cannot come asks another teacher to
 * take the lesson. The lesson stays with the first teacher until the other one
 * accepts (see [id]/route.ts).
 */

/** Only a confirmed private lesson that has not started can be handed over. */
function swappable(lesson: TransferLesson | null, teacherId: string): lesson is TransferLesson {
  return (
    !!lesson &&
    !lesson.workshopId &&
    lesson.teacherId === teacherId &&
    lesson.status === "scheduled" &&
    !isLessonStarted(formatIsraelYYYYMMDD(lesson.date), lesson.startTime)
  );
}

/**
 * Without `lessonId`: the open requests sent to me and by me.
 * With `lessonId`: the teachers I can ask to take that lesson.
 */
export async function GET(req: Request) {
  const user = await getUserFromSession();
  if (!user || user.role !== "teacher") return NextResponse.json({ error: "אין הרשאה" }, { status: 403 });

  const lessonId = new URL(req.url).searchParams.get("lessonId");
  if (lessonId) {
    const lesson = await loadTransferLesson(lessonId);
    if (!swappable(lesson, user.id)) return NextResponse.json({ error: "אי אפשר להעביר את השיעור הזה" }, { status: 409 });
    const teachers = (await transferCandidates(lesson)).filter((t) => !t.busy);
    // Teachers of the lesson's topic first.
    teachers.sort((a, b) => Number(b.teachesTopic) - Number(a.teachesTopic));
    return NextResponse.json({ teachers: teachers.map(({ id, name, teachesTopic }) => ({ id, name, teachesTopic })) });
  }

  const rows = await prisma.lessonSwapRequest.findMany({
    where: { status: "pending", OR: [{ toTeacherId: user.id }, { fromTeacherId: user.id }] },
    orderBy: { createdAt: "asc" },
  });
  const lessons = await Promise.all(rows.map((r) => loadTransferLesson(r.lessonId)));
  const otherIds = [...new Set(rows.map((r) => (r.toTeacherId === user.id ? r.fromTeacherId : r.toTeacherId)))];
  const others = await prisma.user.findMany({
    where: { id: { in: otherIds } },
    select: { id: true, name: true, teacherProfile: { select: { displayName: true } } },
  });
  const nameOf = new Map(others.map((o) => [o.id, teacherLabel(o)]));

  const incoming: unknown[] = [];
  const outgoing: unknown[] = [];
  rows.forEach((r, i) => {
    const lesson = lessons[i];
    // A lesson that was canceled, moved or already started leaves its request behind.
    if (!swappable(lesson, r.fromTeacherId)) return;
    const mine = r.fromTeacherId === user.id;
    (mine ? outgoing : incoming).push({
      id: r.id,
      lessonId: r.lessonId,
      teacherName: nameOf.get(mine ? r.toTeacherId : r.fromTeacherId) ?? "מורה",
      date: formatIsraelYYYYMMDD(lesson.date),
      startTime: lesson.startTime,
      endTime: lesson.endTime,
      topic: lesson.topic,
      studentName: transferStudentName(lesson),
    });
  });
  return NextResponse.json({ incoming, outgoing });
}

/** Ask another teacher to take the lesson. */
export async function POST(req: Request) {
  const user = await getUserFromSession();
  if (!user || user.role !== "teacher") return NextResponse.json({ error: "אין הרשאה" }, { status: 403 });
  if (!(await getTeacherPermissions(user.id)).private) return NextResponse.json({ error: NO_PERMISSION_MESSAGE.private }, { status: 403 });

  const body = (await req.json().catch(() => null)) as { lessonId?: unknown; teacherId?: unknown } | null;
  const lessonId = typeof body?.lessonId === "string" ? body.lessonId : "";
  const toTeacherId = typeof body?.teacherId === "string" ? body.teacherId : "";
  const lesson = await loadTransferLesson(lessonId);
  if (!swappable(lesson, user.id)) return NextResponse.json({ error: "אי אפשר להעביר את השיעור הזה" }, { status: 409 });
  if (toTeacherId === user.id) return NextResponse.json({ error: "בחרו מורה אחר" }, { status: 400 });
  const target = await findPrivateTeacher(toTeacherId);
  if (!target) return NextResponse.json({ error: "המורה לא נמצא או שאינו מלמד שיעורים פרטיים" }, { status: 400 });
  const candidate = (await transferCandidates(lesson)).find((t) => t.id === target.id);
  if (!candidate || candidate.busy) return NextResponse.json({ error: "למורה הזה כבר יש שיעור באותה שעה" }, { status: 409 });

  try {
    await prisma.lessonSwapRequest.create({ data: { lessonId, fromTeacherId: user.id, toTeacherId: target.id } });
  } catch (e) {
    if ((e as { code?: string })?.code === "P2002") {
      return NextResponse.json({ error: "כבר שלחת בקשת החלפה לשיעור הזה. אפשר לבטל אותה ולשלוח למורה אחר." }, { status: 409 });
    }
    throw e;
  }

  const topic = lesson.topic ? ` (${lesson.topic})` : "";
  await sendNotice(
    "sendSwapRequest",
    [target.email].filter(isValidDeliveryEmail),
    "בקשה להחליף מורה בשיעור",
    "בקשת החלפה",
    [
      `בקשת החלפה מ${teacherLabel(lesson.teacher)}: השיעור עם ${transferStudentName(lesson)} ב${transferWhen(lesson)}${topic}.`,
      "השיעור יעבור אליך רק אחרי אישור שלך. אפשר גם לסרב.",
    ],
    { label: "לאישור או סירוב", path: "/teacher/dashboard" }
  ).catch(() => {});
  return NextResponse.json({ ok: true });
}
