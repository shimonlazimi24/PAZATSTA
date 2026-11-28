import { NextResponse } from "next/server";
import { getUserFromSession } from "@/lib/auth";
import { canAccessAdmin } from "@/lib/admin";
import { findPrivateTeacher, loadTransferLesson, moveLessonToTeacher, notifyTransfer, transferCandidates } from "@/lib/lesson-transfer";

export const dynamic = "force-dynamic";

/**
 * Admin moves a private lesson to another teacher, same date and time, instead
 * of canceling it when the teacher cannot come. The old teacher's slot returns
 * to their availability, the new teacher's matching slot is taken, and the old
 * teacher, the new teacher and the student are told.
 */

async function requireAdminUser() {
  const user = await getUserFromSession();
  if (!user || !canAccessAdmin(user)) return null;
  return user;
}

/** Teachers who could take the lesson: allowed for private lessons, teach the topic, and are free then. */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!(await requireAdminUser())) return NextResponse.json({ error: "אין הרשאה" }, { status: 403 });
  const { id } = await params;
  const lesson = await loadTransferLesson(id);
  if (!lesson || lesson.workshopId) return NextResponse.json({ error: "השיעור לא נמצא" }, { status: 404 });
  return NextResponse.json({ teachers: await transferCandidates(lesson) });
}

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!(await requireAdminUser())) return NextResponse.json({ error: "אין הרשאה" }, { status: 403 });
  const { id } = await params;
  const body = (await req.json().catch(() => null)) as { teacherId?: unknown } | null;
  const newTeacherId = typeof body?.teacherId === "string" ? body.teacherId : "";
  const lesson = await loadTransferLesson(id);
  if (!lesson || lesson.workshopId) return NextResponse.json({ error: "השיעור לא נמצא" }, { status: 404 });
  if (lesson.status !== "scheduled" && lesson.status !== "pending_approval") {
    return NextResponse.json({ error: "אפשר להעביר רק שיעור שמחכה לאישור או שנקבע" }, { status: 409 });
  }
  if (newTeacherId === lesson.teacherId) return NextResponse.json({ error: "זה כבר המורה של השיעור" }, { status: 400 });
  const newTeacher = await findPrivateTeacher(newTeacherId);
  if (!newTeacher) return NextResponse.json({ error: "המורה לא נמצא או שאינו מלמד שיעורים פרטיים" }, { status: 400 });

  const moved = await moveLessonToTeacher(lesson, newTeacher.id);
  if (!moved.ok) return NextResponse.json({ error: moved.error }, { status: moved.status });
  await notifyTransfer(lesson, newTeacher);
  return NextResponse.json({ ok: true });
}
