import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { getUserFromSession } from "@/lib/auth";
import { resolveAdminRecipients } from "@/lib/admin";
import { sendNotice } from "@/lib/email";
import { formatIsraelYYYYMMDD, isLessonStarted } from "@/lib/dates";
import { isValidDeliveryEmail } from "@/lib/validation";
import { findPrivateTeacher, loadTransferLesson, moveLessonToTeacher, notifyTransfer, teacherLabel, transferStudentName, transferWhen } from "@/lib/lesson-transfer";

export const dynamic = "force-dynamic";

/**
 * Answer a swap request. The teacher who was asked accepts (the lesson moves to
 * them) or declines; the teacher who asked can cancel while it is still open.
 */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await getUserFromSession();
  if (!user || user.role !== "teacher") return NextResponse.json({ error: "אין הרשאה" }, { status: 403 });
  const { id } = await params;
  const body = (await req.json().catch(() => null)) as { action?: unknown } | null;
  const action = body?.action;
  if (action !== "accept" && action !== "decline" && action !== "cancel") return NextResponse.json({ error: "פעולה לא תקינה" }, { status: 400 });

  const request = await prisma.lessonSwapRequest.findUnique({ where: { id } });
  const allowed = request && (action === "cancel" ? request.fromTeacherId === user.id : request.toTeacherId === user.id);
  if (!request || !allowed) return NextResponse.json({ error: "הבקשה לא נמצאה" }, { status: 404 });
  if (request.status !== "pending") return NextResponse.json({ error: "הבקשה כבר לא בתוקף" }, { status: 409 });

  if (action !== "accept") {
    const done = await prisma.lessonSwapRequest.updateMany({
      where: { id, status: "pending" },
      data: { status: action === "cancel" ? "canceled" : "declined", respondedAt: new Date() },
    });
    if (done.count === 0) return NextResponse.json({ error: "הבקשה כבר לא בתוקף" }, { status: 409 });
    const lesson = await loadTransferLesson(request.lessonId);
    if (lesson) {
      const topic = lesson.topic ? ` (${lesson.topic})` : "";
      const what = `השיעור עם ${transferStudentName(lesson)} ב${transferWhen(lesson)}${topic}`;
      if (action === "decline") {
        const me = await findPrivateTeacher(user.id);
        await sendNotice(
          "sendSwapDeclined",
          [lesson.teacher.email].filter(isValidDeliveryEmail),
          "בקשת ההחלפה לא אושרה",
          "בקשת ההחלפה לא אושרה",
          [`בקשת ההחלפה ששלחת ל${me ? teacherLabel(me) : "מורה"} לא אושרה. ${what} נשאר אצלך.`, "אפשר לבקש ממורה אחר."],
          { label: "לשיעורים שלי", path: "/teacher/dashboard" }
        ).catch(() => {});
      } else {
        const other = await prisma.user.findUnique({ where: { id: request.toTeacherId }, select: { email: true } });
        await sendNotice(
          "sendSwapCanceled",
          [other?.email ?? ""].filter(isValidDeliveryEmail),
          "בקשת ההחלפה בוטלה",
          "בקשת ההחלפה בוטלה",
          [`בקשת ההחלפה מ${teacherLabel(lesson.teacher)} בוטלה. ${what} לא עובר אליך, ואין צורך לעשות דבר.`]
        ).catch(() => {});
      }
    }
    return NextResponse.json({ ok: true });
  }

  const lesson = await loadTransferLesson(request.lessonId);
  const stale =
    !lesson ||
    !!lesson.workshopId ||
    lesson.teacherId !== request.fromTeacherId ||
    lesson.status !== "scheduled" ||
    isLessonStarted(formatIsraelYYYYMMDD(lesson.date), lesson.startTime);
  if (stale) {
    await prisma.lessonSwapRequest.updateMany({ where: { id, status: "pending" }, data: { status: "expired", respondedAt: new Date() } });
    return NextResponse.json({ error: "הבקשה כבר לא בתוקף: השיעור בוטל, הוזז או כבר התחיל" }, { status: 409 });
  }
  const me = await findPrivateTeacher(user.id);
  if (!me) return NextResponse.json({ error: "אין לך הרשאה לשיעורים פרטיים. לשינוי פנו לשחר." }, { status: 403 });

  const moved = await moveLessonToTeacher(lesson, me.id, async (tx) => {
    const cur = await tx.lesson.findUnique({ where: { id: lesson.id }, select: { teacherId: true, status: true, startTime: true, date: true } });
    const same = cur && cur.teacherId === request.fromTeacherId && cur.status === "scheduled" && cur.startTime === lesson.startTime && cur.date.getTime() === lesson.date.getTime();
    if (!same) throw Object.assign(new Error("STALE"), { code: "STALE" });
    const taken = await tx.lessonSwapRequest.updateMany({ where: { id, status: "pending" }, data: { status: "accepted", respondedAt: new Date() } });
    if (taken.count === 0) throw Object.assign(new Error("STALE"), { code: "STALE" });
  });
  if (!moved.ok) {
    const error = moved.error === "למורה הזה כבר יש שיעור באותה שעה" ? "כבר יש לך שיעור באותה שעה" : moved.error;
    return NextResponse.json({ error }, { status: moved.status });
  }

  const topic = lesson.topic ? ` (${lesson.topic})` : "";
  await Promise.allSettled([
    notifyTransfer(lesson, me, true),
    resolveAdminRecipients().then((admins) =>
      sendNotice("sendSwapDoneAdmin", admins, "מורים החליפו שיעור", "מורים החליפו שיעור", [
        `השיעור עם ${transferStudentName(lesson)} ב${transferWhen(lesson)}${topic} עבר מ${teacherLabel(lesson.teacher)} ל${teacherLabel(me)}.`,
        "ההחלפה נעשתה בין המורים, באישור המורה המקבל. התלמיד קיבל הודעה.",
      ])
    ),
  ]);
  return NextResponse.json({ ok: true });
}
