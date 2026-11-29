import { z } from "zod";
import type { PrismaClient } from "@prisma/client";
import {
  DEFAULT_CHECKLIST,
  DEFAULT_MESSAGE_TEMPLATE,
  DEFAULT_REMINDER_TEMPLATE,
  type TemplateValues,
  wazeUrl,
} from "@/lib/frontal-days";
import { hebrewDateLabel } from "@/lib/group-lessons-server";
import { dayReportState, mergeReports, type ReportAnswer } from "@/lib/frontal-days";

export const FRONTAL_DEFAULTS_KEY = "frontal_defaults";

export type FrontalDefaults = { messageTemplate: string; reminderTemplate: string; checklist: string[] };

export async function getFrontalDefaults(prisma: PrismaClient): Promise<FrontalDefaults> {
  const row = await prisma.appSetting.findUnique({ where: { key: FRONTAL_DEFAULTS_KEY } });
  const v = (row?.value ?? {}) as Partial<FrontalDefaults>;
  return {
    messageTemplate: typeof v.messageTemplate === "string" && v.messageTemplate.trim() ? v.messageTemplate : DEFAULT_MESSAGE_TEMPLATE,
    reminderTemplate: typeof v.reminderTemplate === "string" && v.reminderTemplate.trim() ? v.reminderTemplate : DEFAULT_REMINDER_TEMPLATE,
    checklist: Array.isArray(v.checklist) ? v.checklist.filter((x): x is string => typeof x === "string" && !!x.trim()) : DEFAULT_CHECKLIST,
  };
}

type DayForTemplate = {
  title: string;
  date: Date;
  startTime: string;
  endTime: string;
  address: string;
  topic: string;
  presentationUrl: string;
  contactName: string;
  contactPhone: string;
  whatsappUrl: string;
};

export function templateValues(day: DayForTemplate, teacherName: string): TemplateValues {
  return {
    שם_המורה: teacherName,
    כותרת: day.title,
    תאריך: hebrewDateLabel(day.date),
    שעות: `${day.startTime}–${day.endTime}`,
    כתובת: day.address,
    וויז: wazeUrl(day.address),
    נושא: day.topic,
    מצגת: day.presentationUrl,
    איש_קשר: day.contactName,
    טלפון_איש_קשר: day.contactPhone,
    וואטסאפ: day.whatsappUrl,
  };
}

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const optionalUrl = (label: string) =>
  z
    .string()
    .trim()
    .max(1000)
    .refine((v) => !v || /^https?:\/\/\S+$/i.test(v), { message: `${label}: קישור צריך להתחיל ב-https://` })
    .optional()
    .default("");
const text = (max: number) => z.string().trim().max(max).optional().default("");

export const FrontalDayInput = z
  .object({
    title: z.string().trim().min(1, "הזינו את שם בית הספר או המקום").max(200),
    date: z.string().regex(DATE, "בחרו תאריך"),
    startTime: z.string().regex(TIME, "שעת התחלה לא תקינה"),
    endTime: z.string().regex(TIME, "שעת סיום לא תקינה"),
    address: z.string().trim().min(1, "הזינו כתובת").max(300),
    topic: text(300),
    presentationUrl: optionalUrl("מצגת"),
    contactName: text(120),
    contactPhone: text(40),
    whatsappUrl: optionalUrl("קבוצת וואטסאפ"),
    courseCode: text(100),
    courseUrl: optionalUrl("קורס מתנה"),
    recipientName: text(200),
    recipientEmail: z
      .string()
      .trim()
      .max(200)
      .refine((v) => !v || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v), { message: "כתובת המייל של מקבל הדוח לא תקינה" })
      .optional()
      .default(""),
    teachersNeeded: z.coerce.number().int().min(1, "לפחות מורה אחד").max(50),
    classSize: z
      .union([z.null(), z.literal(""), z.coerce.number().int().min(1, "מספר התלמידים צריך להיות לפחות 1").max(2000, "מספר תלמידים גדול מדי")])
      .optional()
      .transform((v) => (typeof v === "number" ? v : null)),
  })
  .refine((v) => v.endTime > v.startTime, { message: "שעת הסיום צריכה להיות אחרי שעת ההתחלה", path: ["endTime"] });

export const TemplatesInput = z.object({
  messageTemplate: z.string().trim().min(1, "ההודעה לא יכולה להיות ריקה").max(6000),
  reminderTemplate: z.string().trim().min(1, "התזכורת לא יכולה להיות ריקה").max(6000),
  checklist: z.array(z.string().trim().min(1).max(300)).max(40),
});

type DayReports = {
  summaryAnswers: unknown;
  summaryEditedAt: Date | null;
  summarySentAt: Date | null;
  signups: { teacherId: string }[];
  reports: { id: string; teacherId: string; answers: unknown; status: string; adminNote: string; submittedAt: Date }[];
};

const asAnswers = (v: unknown): ReportAnswer[] => (Array.isArray(v) ? (v as ReportAnswer[]) : []);

/**
 * The admin's view of a day's closing report: every teacher's own report, who
 * is still missing, and the one summary for the school. The summary is the
 * admin's saved wording if there is one, otherwise it is merged from the reports.
 */
export function dayReportView(day: DayReports, nameOf: (teacherId: string) => string) {
  const stored = Array.isArray(day.summaryAnswers) ? (day.summaryAnswers as ReportAnswer[]) : null;
  if (day.reports.length === 0 && !stored) return null;
  const usable = day.reports.filter((r) => r.status !== "returned").sort((a, b) => a.submittedAt.getTime() - b.submittedAt.getTime());
  const reported = new Set(usable.map((r) => r.teacherId));
  const editedAt = day.summaryEditedAt;
  return {
    status: dayReportState(day.reports.map((r) => r.status), !!day.summarySentAt),
    teacherName: (usable.length > 0 ? usable : day.reports).map((r) => nameOf(r.teacherId)).join(", "),
    answers: stored ?? mergeReports(usable.map((r) => ({ teacherName: nameOf(r.teacherId), answers: asAnswers(r.answers) }))),
    adminNote: day.reports.filter((r) => r.status === "returned").map((r) => r.adminNote).filter(Boolean).join(" · "),
    sentToRecipientAt: day.summarySentAt,
    /** The admin saved their own wording. */
    edited: !!stored,
    /** A teacher's report came in after the admin saved the wording. */
    stale: !!stored && !!editedAt && usable.some((r) => r.submittedAt > editedAt),
    reportsIn: usable.length,
    missing: day.signups.filter((s) => !reported.has(s.teacherId)).map((s) => nameOf(s.teacherId)),
    teacherReports: day.reports
      .slice()
      .sort((a, b) => a.submittedAt.getTime() - b.submittedAt.getTime())
      .map((r) => ({ id: r.id, teacherName: nameOf(r.teacherId), status: r.status, adminNote: r.adminNote, answers: asAnswers(r.answers), submittedAt: r.submittedAt })),
  };
}
