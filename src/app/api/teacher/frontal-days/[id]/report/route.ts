import { NextResponse } from "next/server";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { requireTeacher } from "@/lib/teacher-api";
import { resolveAdminRecipients } from "@/lib/admin";
import { todayIsraelYYYYMMDD } from "@/lib/dates";
import { buildReportAnswers } from "@/lib/frontal-days";
import { hebrewDateLabel, lessonDateStr } from "@/lib/group-lessons-server";
import { sendNotice } from "@/lib/email";

/**
 * The closing report: every registered teacher files their own, from the day
 * itself. The admin merges them into one summary for the school. A report the
 * admin returned can be fixed and sent again.
 */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireTeacher();
  if ("error" in auth) return auth.error;
  const { id } = await params;
  const me = auth.user;
  const day = await prisma.frontalDay.findUnique({
    where: { id },
    include: { signups: { select: { teacherId: true } }, reports: true },
  });
  if (!day || !day.signups.some((s) => s.teacherId === me.id)) return NextResponse.json({ error: "רק מורה שרשום ליום יכול להגיש דוח" }, { status: 403 });
  if (day.status !== "open") return NextResponse.json({ error: "היום בוטל" }, { status: 409 });
  const mine = day.reports.find((r) => r.teacherId === me.id);
  if (day.closedAt && !mine) return NextResponse.json({ error: "היום נסגר, ואין צורך בדוח" }, { status: 409 });
  if (day.summarySentAt && !mine) return NextResponse.json({ error: "סיכום היום כבר נשלח, ואין צורך בדוח" }, { status: 409 });
  if (lessonDateStr(day.date) > todayIsraelYYYYMMDD()) return NextResponse.json({ error: "אפשר להגיש את הדוח מיום הפעילות" }, { status: 409 });
  if (mine && mine.status !== "returned") return NextResponse.json({ error: "הדוח שלך כבר הוגש" }, { status: 409 });

  const fields = await prisma.frontalReportField.findMany({ where: { active: true, form: "report" }, orderBy: { sortOrder: "asc" } });
  const body = (await req.json().catch(() => null)) as { answers?: Record<string, unknown> } | null;
  const built = buildReportAnswers(fields, body?.answers ?? {});
  if (!built.ok) return NextResponse.json({ error: built.message }, { status: 400 });
  // Known facts are filled in, not asked: who taught, where, and when.
  const answers = [
    { label: "שם המורה", value: me.name || me.email },
    { label: "מיקום", value: `${day.title}, ${day.address}` },
    { label: "תאריך", value: hebrewDateLabel(day.date) },
    ...built.answers,
  ] as unknown as Prisma.InputJsonValue;

  try {
    if (mine) {
      await prisma.frontalDayReport.update({
        where: { id: mine.id },
        data: { answers, status: "submitted", submittedAt: new Date(), adminNote: "" },
      });
    } else {
      await prisma.frontalDayReport.create({ data: { dayId: id, teacherId: me.id, answers } });
    }
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") {
      return NextResponse.json({ error: "הדוח שלך כבר הוגש" }, { status: 409 });
    }
    throw e;
  }

  const admins = await resolveAdminRecipients();
  await sendNotice(
    "sendFrontalReportSubmitted",
    admins,
    `דוח סיום ממתין לאישור: ${day.title}`,
    "דוח סיום ממתין לאישור",
    [
      `${me.name || me.email} הגיש/ה דוח סיום ליום הפרונטלי ב${day.title}, ${hebrewDateLabel(day.date)}.`,
      `עד עכשיו הגישו ${new Set([...day.reports.filter((r) => r.status !== "returned").map((r) => r.teacherId), me.id]).size} מתוך ${day.signups.length} המורים הרשומים.`,
      "הדוחות מתאחדים לסיכום אחד. הוא נשלח אל המקום רק אחרי שתאשרו אותו.",
    ],
    { label: "לאישור הדוח", path: `/admin/frontal-days/${day.id}` }
  ).catch((e) => console.error("[frontal report] admin email failed", e));

  return NextResponse.json({ ok: true }, { status: 201 });
}
