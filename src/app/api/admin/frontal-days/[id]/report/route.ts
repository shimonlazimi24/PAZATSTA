import { NextResponse } from "next/server";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { dayReportView } from "@/lib/frontal-days-server";
import { requireAdmin } from "@/lib/admin-api";
import { hebrewDateLabel } from "@/lib/group-lessons-server";
import { sendNotice } from "@/lib/email";
import { answersForRecipient, type ReportAnswer } from "@/lib/frontal-days";
import { summarizeSurvey, surveyRatio } from "@/lib/frontal-survey";


/**
 * The closing report. Every teacher files their own; the admin works on the one
 * summary merged from them: edit its wording, rebuild it from the reports,
 * approve it and send it to the school, or send it again after an edit. A single
 * teacher's report can be returned to that teacher with a note.
 * Approving twice does not resend; "resend" does, on purpose.
 */
export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  const { id } = await params;
  const body = (await req.json().catch(() => null)) as { action?: unknown; note?: unknown; answers?: unknown; includeSurvey?: unknown; reportId?: unknown } | null;
  const note = typeof body?.note === "string" ? body.note.trim().slice(0, 2000) : "";
  const day = await prisma.frontalDay.findUnique({ where: { id }, include: { signups: { select: { teacherId: true } }, reports: true } });
  if (!day || day.reports.length === 0) return NextResponse.json({ error: "עוד לא הוגש דוח ליום הזה" }, { status: 404 });
  const users = await prisma.user.findMany({ where: { id: { in: day.reports.map((r) => r.teacherId) } }, select: { id: true, name: true, email: true } });
  const userOf = new Map(users.map((u) => [u.id, u]));
  const view = dayReportView(day, (t) => userOf.get(t)?.name || userOf.get(t)?.email || "—")!;

  if (body?.action === "return") {
    if (!note) return NextResponse.json({ error: "כתבו למורה מה לתקן" }, { status: 400 });
    if (day.summarySentAt) return NextResponse.json({ error: "הסיכום כבר נשלח, ואי אפשר להחזיר דוח למורה" }, { status: 409 });
    // Older screens send no id; a day with a single report needs none.
    const report = typeof body.reportId === "string" ? day.reports.find((r) => r.id === body.reportId) : day.reports.length === 1 ? day.reports[0] : undefined;
    if (!report) return NextResponse.json({ error: "הדוח לא נמצא. רעננו את הדף" }, { status: 404 });
    if (report.status === "returned") return NextResponse.json({ error: "הדוח כבר הוחזר למורה" }, { status: 409 });
    await prisma.frontalDayReport.update({ where: { id: report.id }, data: { status: "returned", adminNote: note } });
    const email = userOf.get(report.teacherId)?.email;
    if (email) {
      await sendNotice("sendFrontalReportReturned", [email], `דוח הסיום של ${day.title} הוחזר לתיקון`, "הדוח הוחזר לתיקון", [
        `שחר החזיר את דוח הסיום שלך ליום ב${day.title} עם ההערה:`,
        note,
      ], { label: "לתיקון הדוח", path: `/teacher/frontal-days/${day.id}` }).catch((e) => console.error("[frontal report return] email failed", e));
    }
    return NextResponse.json({ ok: true });
  }

  if (body?.action === "rebuild") {
    // Drop the admin's wording: the summary is merged again from the teachers' reports.
    if (day.summarySentAt) return NextResponse.json({ error: "הסיכום כבר נשלח" }, { status: 409 });
    await prisma.frontalDay.update({ where: { id }, data: { summaryAnswers: Prisma.DbNull, summaryEditedAt: null } });
    return NextResponse.json({ ok: true });
  }

  if (body?.action === "edit") {
    // The admin's own wording: values (and the internal mark) change, the questions stay.
    const stored = view.answers;
    const incoming = Array.isArray(body.answers) ? body.answers : null;
    if (!incoming || incoming.length !== stored.length || stored.length === 0) return NextResponse.json({ error: "הדוח השתנה בינתיים. רעננו את הדף" }, { status: 409 });
    const edited: ReportAnswer[] = [];
    for (let i = 0; i < stored.length; i++) {
      const a = incoming[i] as { value?: unknown; internal?: unknown } | null;
      const value = typeof a?.value === "string" ? a.value.trim() : "";
      if (value.length > 8000) return NextResponse.json({ error: `${stored[i].label}: הטקסט ארוך מדי` }, { status: 400 });
      edited.push({ ...(stored[i].fieldId ? { fieldId: stored[i].fieldId } : {}), label: stored[i].label, value, ...(a?.internal === true ? { internal: true } : {}) });
    }
    await prisma.frontalDay.update({ where: { id }, data: { summaryAnswers: edited as unknown as Prisma.InputJsonValue, summaryEditedAt: new Date() } });
    return NextResponse.json({ ok: true });
  }

  const includeSurvey = body?.includeSurvey === true;
  if (body?.action === "resend") {
    if (!day.summarySentAt) return NextResponse.json({ error: "אפשר לשלוח מחדש רק סיכום שאושר" }, { status: 409 });
    if (!day.recipientEmail) return NextResponse.json({ error: "חסרה כתובת המייל של מקבל הדוח. הוסיפו אותה בפרטי היום" }, { status: 400 });
    await sendToRecipient(day, view.answers, includeSurvey);
    await prisma.frontalDay.update({ where: { id }, data: { summarySentAt: new Date() } });
    return NextResponse.json({ ok: true });
  }

  if (body?.action !== "approve") return NextResponse.json({ error: "פעולה לא מוכרת" }, { status: 400 });
  if (day.summarySentAt) return NextResponse.json({ ok: true, alreadySent: true });
  if (view.reportsIn === 0) return NextResponse.json({ error: "הדוח הוחזר למורה ועוד לא הוגש מחדש" }, { status: 409 });
  if (!day.recipientEmail) {
    return NextResponse.json({ error: "חסרה כתובת המייל של מקבל הדוח. הוסיפו אותה בפרטי היום" }, { status: 400 });
  }

  await sendToRecipient(day, view.answers, includeSurvey);
  // What was sent is kept as the day's summary, whatever the teachers' reports say later.
  await prisma.frontalDay.update({
    where: { id },
    data: { summaryAnswers: view.answers as unknown as Prisma.InputJsonValue, summaryEditedAt: day.summaryEditedAt ?? new Date(), summarySentAt: new Date() },
  });
  return NextResponse.json({ ok: true });
}

type DayForEmail = { id: string; title: string; date: Date; topic: string; recipientName: string; recipientEmail: string; classSize: number | null };

/**
 * Emails the closing summary to the school. Internal answers (the instructor's
 * self-review, notes on the school's teacher, suggestions for Pazatsta) stay
 * with Pazatsta. Optionally adds how many students answered the survey and the
 * multiple-choice results, never their free-text answers.
 */
async function sendToRecipient(day: DayForEmail, rawAnswers: unknown, includeSurvey: boolean) {
  const answers = answersForRecipient((Array.isArray(rawAnswers) ? rawAnswers : []) as ReportAnswer[]);
  const surveyLines: string[] = [];
  if (includeSurvey) {
    const [questions, responses] = await Promise.all([
      prisma.frontalReportField.findMany({ where: { form: "survey", active: true }, orderBy: { sortOrder: "asc" } }),
      prisma.frontalSurveyResponse.findMany({ where: { dayId: day.id }, select: { answers: true } }),
    ]);
    if (responses.length > 0) {
      surveyLines.push(`סקר המשוב של התלמידים: ${surveyRatio(responses.length, day.classSize)}`);
      const summary = summarizeSurvey(questions, responses.map((r) => (Array.isArray(r.answers) ? (r.answers as ReportAnswer[]) : [])));
      for (const q of summary) {
        if (q.kind === "choice" && q.answered > 0) {
          surveyLines.push(`${q.label}\n${q.counts.filter((c) => c.count > 0).map((c) => `${c.option}: ${Math.round((c.count / q.answered) * 100)}%`).join("\n")}`);
        } else if (q.kind === "number" && q.average !== null) {
          surveyLines.push(`${q.label}: ממוצע ${q.average}`);
        }
      }
    }
  }
  const greeting = day.recipientName ? `שלום ${day.recipientName},` : "שלום,";
  await sendNotice(
    "sendFrontalReportToRecipient",
    [day.recipientEmail],
    `סיכום היום הפרונטלי, ${hebrewDateLabel(day.date)}`,
    `סיכום היום הפרונטלי ב${day.title}`,
    [
      greeting,
      `מצורף סיכום היום הפרונטלי שהתקיים ב${hebrewDateLabel(day.date)}${day.topic ? `, בנושא ${day.topic}` : ""}.`,
      ...answers.filter((a) => a.value).map((a) => `${a.label}:\n${a.value}`),
      ...surveyLines,
      "תודה על שיתוף הפעולה,\nצוות פזצט״א",
    ]
  );
}
