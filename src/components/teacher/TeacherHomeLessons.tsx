"use client";

import { useState, useEffect, useRef, useMemo, Fragment } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { CalendarPlus } from "lucide-react";
import { addToCalendar } from "@/lib/calendar";
import { isLessonStarted } from "@/lib/dates";
import { formatLessonDate } from "@/lib/lesson-utils";
import { RescheduleLessonModal } from "./RescheduleLessonModal";
import { SwapLessonControl, type OutgoingSwap } from "./SwapLessonControl";
import { apiJson } from "@/lib/api";
import type { DisplayLesson } from "@/types";
import { isPhoneOnlyEmail } from "@/lib/phone-only";

type Lesson = DisplayLesson & {
  student: NonNullable<DisplayLesson["student"]> & { id: string };
  summary: { pdfUrl: string | null } | null;
};

export function TeacherHomeLessons() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [upcoming, setUpcoming] = useState<Lesson[]>([]);
  const [past, setPast] = useState<Lesson[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [followUpLoadingId, setFollowUpLoadingId] = useState<string | null>(null);
  const [cancelingId, setCancelingId] = useState<string | null>(null);
  const [notHeldId, setNotHeldId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [rescheduleLesson, setRescheduleLesson] = useState<Lesson | null>(null);
  const [swaps, setSwaps] = useState<Record<string, OutgoingSwap>>({});
  const [swapLessonId, setSwapLessonId] = useState<string | null>(null);
  const retryingRef = useRef(false);

  function loadSwaps() {
    apiJson<{ outgoing: OutgoingSwap[] }>("/api/teacher/swaps").then((r) => {
      if (r.ok) setSwaps(Object.fromEntries(r.data.outgoing.map((o) => [o.lessonId, o])));
    });
  }

  function load(retryCount = 0) {
    if (retryCount === 0) loadSwaps();
    setLoading(true);
    setLoadError(null);
    const maxRetries = 2;
    fetch("/api/teacher/lessons?upcoming=true&past=true", { cache: "no-store", credentials: "include" })
      .then((r) => {
        if (r.ok) return r.json();
        if (r.status === 403 && retryCount < maxRetries) {
          retryingRef.current = true;
          return new Promise<{ upcoming: Lesson[]; past: Lesson[] } | null>((resolve) => {
            setTimeout(() => {
              load(retryCount + 1);
              resolve(null);
            }, 400 + retryCount * 300);
          });
        }
        return null;
      })
      .then((data) => {
        if (data && Array.isArray(data.upcoming)) {
          setUpcoming(data.upcoming ?? []);
          setPast(data.past ?? []);
        } else if (data === null && !retryingRef.current) {
          setLoadError("שגיאה בטעינת השיעורים. נסו לרענן את הדף.");
        }
      })
      .catch(() => {
        if (retryCount < maxRetries) {
          retryingRef.current = true;
          setTimeout(() => load(retryCount + 1), 500);
        } else {
          setLoadError("שגיאה בטעינת השיעורים. נסו לרענן את הדף.");
        }
      })
      .finally(() => {
        if (!retryingRef.current) setLoading(false);
        retryingRef.current = false;
      });
  }

  useEffect(() => {
    load();
  }, []);

  useEffect(() => {
    const onVisibility = () => {
      if (document.visibilityState === "visible") load();
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, []);

  useEffect(() => {
    if (searchParams.has("r")) {
      router.replace("/teacher/dashboard", { scroll: false });
    }
  }, [router, searchParams]);

  useEffect(() => {
    const onRefresh = () => load();
    window.addEventListener("teacher-lessons-refresh", onRefresh);
    return () => window.removeEventListener("teacher-lessons-refresh", onRefresh);
  }, []);

  const sortedUpcoming = useMemo(() => {
    return [...upcoming].sort((a, b) => {
      const wa = a.workshopId ?? "";
      const wb = b.workshopId ?? "";
      if (wa !== wb) return wa.localeCompare(wb);
      return (a.student.name || a.student.email || "").localeCompare(
        b.student.name || b.student.email || "",
        "he"
      );
    });
  }, [upcoming]);

  async function handleFollowUpComplete(lesson: Lesson) {
    setFollowUpLoadingId(lesson.id);
    try {
      const res = await fetch(`/api/teacher/lessons/${lesson.id}/follow-up-complete`, {
        method: "POST",
        credentials: "include",
      });
      if (res.ok) {
        load();
        const screeningDate = lesson.student.screeningDate;
        const screeningType = (lesson.student.screeningType || "").trim();
        const studentName = lesson.student.name || lesson.student.email || "תלמיד";
        if (screeningDate) {
          const title = screeningType
            ? `פולואו אפ – ${screeningType} – ${studentName}`
            : `פולואו אפ – ${studentName}`;
          addToCalendar({
            date: screeningDate,
            startTime: "10:00",
            endTime: "10:30",
            title,
            description: `תזכורת למעקב אחרי תלמיד: ${studentName}`,
          });
        }
      }
    } finally {
      setFollowUpLoadingId(null);
    }
  }

  async function handleCancel(lessonId: string) {
    if (!confirm("האם לבטל את השיעור? המשבצת תחזור לזמינות.")) return;
    setCancelingId(lessonId);
    try {
      const res = await fetch(`/api/lessons/${lessonId}/cancel`, {
        method: "POST",
        credentials: "include",
      });
      if (res.ok) load();
    } finally {
      setCancelingId(null);
    }
  }

  /** A lesson that already passed without happening: take it out of the hours. */
  async function handleNotHeld(lessonId: string) {
    if (!confirm("לסמן שהשיעור לא התקיים? הוא יוסר מסיכום השעות ולא יהיה צורך במילוי דוח.")) return;
    setNotHeldId(lessonId);
    setActionError(null);
    try {
      const res = await fetch(`/api/lessons/${lessonId}/not-held`, { method: "POST", credentials: "include" });
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (res.ok) load();
      else setActionError(data.error ?? "לא הצלחנו לעדכן את השיעור. נסו שוב");
    } catch {
      setActionError("אין חיבור לאינטרנט. בדקו את החיבור ונסו שוב");
    } finally {
      setNotHeldId(null);
    }
  }

  const notHeldButton = (lessonId: string) => (
    <button
      type="button"
      onClick={() => handleNotHeld(lessonId)}
      disabled={!!notHeldId}
      className="min-h-[44px] px-3 rounded-[var(--radius-input)] border border-[var(--color-border)] bg-white text-sm font-medium text-[var(--color-text)] hover:bg-[var(--color-bg-muted)] disabled:opacity-50"
    >
      {notHeldId === lessonId ? "מעדכן…" : "השיעור לא התקיים"}
    </button>
  );

  if (loading) {
    return (
      <div className="rounded-[var(--radius-card)] border border-[var(--color-border)] bg-white p-8 shadow-[var(--shadow-card)] text-center">
        <div className="inline-block h-8 w-8 animate-spin rounded-full border-2 border-[var(--color-primary)] border-t-transparent" aria-hidden />
        <p className="mt-3 text-[var(--color-text-muted)]">טוען…</p>
      </div>
    );
  }

  const hasUpcoming = upcoming.length > 0;
  const hasPast = past.length > 0;
  if (loadError) {
    return (
      <div className="rounded-[var(--radius-card)] border border-[var(--color-border)] bg-white p-8 shadow-[var(--shadow-card)] text-center" dir="rtl">
        <p className="text-[var(--color-text)]">{loadError}</p>
        <button
          type="button"
          onClick={() => load()}
          className="mt-4 rounded-[var(--radius-input)] bg-[var(--color-primary)] px-4 py-2 text-sm font-medium text-white hover:opacity-90"
        >
          נסו שוב
        </button>
      </div>
    );
  }

  if (!hasUpcoming && !hasPast) {
    return (
      <p className="border-y border-[var(--color-border)] py-8 text-center text-[var(--color-text)]" dir="rtl">
        אין שיעורים כרגע.
        <span className="mt-1 block text-sm text-[var(--color-text-muted)]">
          כשתלמידים יקבעו שיעורים במועדים שפתחתם, הם יופיעו כאן.{" "}
          <Link href="/teacher/availability" className="text-[var(--color-primary)] underline">פתיחת זמינות</Link>
        </span>
      </p>
    );
  }

  return (
    <div className="space-y-8" dir="rtl">
      {actionError && (
        <p className="rounded-[var(--radius-input)] bg-red-50 px-3 py-2 text-sm text-red-700" role="alert">
          {actionError}
        </p>
      )}
      {hasUpcoming && (
        <section>
          <h2 className="mb-3 text-lg font-semibold text-[var(--color-text)]">
            השיעורים הקרובים
          </h2>
          <ul className="divide-y divide-[var(--color-border)] border-y border-[var(--color-border)]">
            {sortedUpcoming.map((l, idx) => {
              const prev = sortedUpcoming[idx - 1];
              const showWorkshopHeader = Boolean(l.workshopId && l.workshopId !== prev?.workshopId);
              const studentLabel = l.student.name || (isPhoneOnlyEmail(l.student.email) ? "תלמיד" : l.student.email);
              const teacherLabel = l.teacher?.name || l.teacher?.email || "מורה";
              const topicLabel = l.topic?.trim() || "שיעור פזצט״א";
              const calendarTitle = `${topicLabel} – ${studentLabel}`;
              const calendarDescription = [
                `שם מלא של התלמיד: ${studentLabel}`,
                l.student.email && !isPhoneOnlyEmail(l.student.email) ? `אימייל תלמיד: ${l.student.email}` : null,
                l.student.phone ? `טלפון תלמיד: ${l.student.phone}` : null,
                l.student.parentName ? `שם מלא של אחד ההורים: ${l.student.parentName}` : null,
                l.student.parentPhone ? `טלפון הורה: ${l.student.parentPhone}` : null,
                l.student.parentEmail ? `אימייל הורה: ${l.student.parentEmail}` : null,
                l.questionFromStudent ? `במה תרצו להתמקד בשיעור: ${l.questionFromStudent}` : null,
                `מורה: ${teacherLabel}`,
                topicLabel !== "שיעור פזצט״א" ? `סוג: ${topicLabel}` : null,
              ]
                .filter(Boolean)
                .join("\n");
              return (
                <Fragment key={l.id}>
                {showWorkshopHeader && (
                  <li className="bg-teal-50/90 px-4 py-2.5 text-sm font-semibold text-teal-900 border-b border-teal-100">
                    סדנה: {l.workshopName ?? l.topic ?? "—"}
                    <span className="font-normal text-teal-800 ms-2"> — דוח נפרד לכל משתתף</span>
                  </li>
                )}
                <li className="py-4">
                  <div className="flex flex-wrap justify-between items-start gap-2">
                    <div>
                      <p className="font-medium text-[var(--color-text)]">
                        {formatLessonDate(l.date)} {l.startTime}–{l.endTime}
                      </p>
                      <p className="text-sm text-[var(--color-text-muted)]">
                        {studentLabel}
                      </p>
                      {l.questionFromStudent && (
                        <p className="text-sm text-[var(--color-text)] mt-1">
                          שאלה: {l.questionFromStudent}
                        </p>
                      )}
                    </div>
                    <div className="flex items-center gap-4 flex-wrap">
                      {l.status === "scheduled" && isLessonStarted(l.date, l.startTime) && !l.summary && (
                        <Link
                          href={`/teacher/lesson/${l.id}/report`}
                          className="inline-flex min-h-[44px] items-center rounded-md bg-[var(--color-primary)] px-3 text-sm font-medium text-white hover:opacity-90"
                        >
                          מלא דוח שיעור
                        </Link>
                      )}
                      {l.status === "scheduled" && isLessonStarted(l.date, l.startTime) && !l.summary && notHeldButton(l.id)}
                      {l.status === "scheduled" && !isLessonStarted(l.date, l.startTime) && (
                        <button
                          type="button"
                          onClick={() => handleCancel(l.id)}
                          disabled={!!cancelingId}
                          className="text-sm text-[var(--color-text-muted)] hover:text-[var(--color-text)] hover:underline disabled:opacity-50"
                        >
                          {cancelingId === l.id ? "מבטל…" : "ביטול"}
                        </button>
                      )}
                      {l.status === "scheduled" && !isLessonStarted(l.date, l.startTime) && (
                        <button
                          type="button"
                          onClick={() => setRescheduleLesson(l)}
                          className="text-sm text-[var(--color-text-muted)] hover:text-[var(--color-text)] hover:underline disabled:opacity-50"
                        >
                          שינוי מועד
                        </button>
                      )}
                      {l.status === "scheduled" && !l.workshopId && !isLessonStarted(l.date, l.startTime) && !swaps[l.id] && swapLessonId !== l.id && (
                        <button
                          type="button"
                          onClick={() => setSwapLessonId(l.id)}
                          className="text-sm text-[var(--color-text-muted)] hover:text-[var(--color-text)] hover:underline"
                        >
                          העברה למורה אחר
                        </button>
                      )}
                      {l.status === "scheduled" && !isLessonStarted(l.date, l.startTime) && (
                        <button
                          type="button"
                          onClick={() =>
                            addToCalendar({
                              date: l.date,
                              startTime: l.startTime,
                              endTime: l.endTime,
                              title: calendarTitle,
                              description: calendarDescription,
                              attendees: [...(isPhoneOnlyEmail(l.student.email) ? [] : [l.student.email]), "admin@pazatsta.co.il"],
                            })
                          }
                          className="inline-flex items-center gap-1 text-sm text-[var(--color-text-muted)] hover:text-[var(--color-text)] hover:underline disabled:opacity-50"
                        >
                          <CalendarPlus className="h-3.5 w-3.5" aria-hidden />
                          ליומן
                        </button>
                      )}
                      {l.status === "scheduled" && isLessonStarted(l.date, l.startTime) && l.summary && (
                        <a
                          href={l.summary?.pdfUrl ?? `/api/pdf/lesson-summaries/lesson-${l.id}.pdf`}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-xs text-[var(--color-primary)] hover:underline"
                        >
                          צפייה ב-PDF
                        </a>
                      )}
                    </div>
                  </div>
                  {l.status === "scheduled" && !l.workshopId && !isLessonStarted(l.date, l.startTime) && (swaps[l.id] || swapLessonId === l.id) && (
                    <SwapLessonControl
                      lessonId={l.id}
                      pending={swaps[l.id] ?? null}
                      onClose={() => setSwapLessonId(null)}
                      onChanged={() => {
                        setSwapLessonId(null);
                        loadSwaps();
                      }}
                    />
                  )}
                </li>
                </Fragment>
              );
            })}
          </ul>
        </section>
      )}

      {rescheduleLesson && (
        <RescheduleLessonModal
          lessonId={rescheduleLesson.id}
          currentDate={rescheduleLesson.date}
          currentStartTime={rescheduleLesson.startTime}
          currentEndTime={rescheduleLesson.endTime}
          onClose={() => setRescheduleLesson(null)}
          onSuccess={() => load()}
        />
      )}

      {hasPast && (
        <section>
          <h2 className="mb-3 text-lg font-semibold text-[var(--color-text)]">
            שיעורים שעברו
          </h2>
          <ul className="divide-y divide-[var(--color-border)] border-y border-[var(--color-border)]">
            {past.map((l) => {
              const hasReport = !!l.summary;
              return (
                <li key={l.id} className="py-4">
                  <div className="flex flex-wrap justify-between items-start gap-2">
                    <div>
                      <p className="font-medium text-[var(--color-text)]">
                        {formatLessonDate(l.date)} {l.startTime}–{l.endTime}
                      </p>
                      <p className="text-sm text-[var(--color-text-muted)]">
                        {l.student.name || l.student.email}
                      </p>
                    </div>
                    <div className="flex items-center gap-2 flex-wrap">
                      {hasReport ? (
                        <>
                          <span className="rounded-full bg-green-100 px-2.5 py-0.5 text-xs font-medium text-green-800">
                            דוח הושלם
                          </span>
                          {l.followUpCompletedAt ? (
                            <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-medium text-slate-700">
                              מעקב הושלם
                            </span>
                          ) : (
                            <div className="flex flex-wrap items-center gap-2">
                              {(l.student.screeningDate || l.student.screeningType) && (
                                <span className="text-xs text-[var(--color-text-muted)]">
                                  תאריך מיון: {l.student.screeningDate
                                    ? new Date(l.student.screeningDate + "T12:00:00").toLocaleDateString("he-IL")
                                    : "—"}
                                  {l.student.screeningType ? ` (${l.student.screeningType})` : ""}
                                </span>
                              )}
                              <button
                                type="button"
                                onClick={() => handleFollowUpComplete(l)}
                                disabled={followUpLoadingId === l.id}
                                className="min-h-[44px] px-3 rounded-[var(--radius-input)] border border-[var(--color-border)] bg-white text-sm font-medium text-[var(--color-text)] hover:bg-[var(--color-bg-muted)] disabled:opacity-50"
                              >
                                {followUpLoadingId === l.id ? "שולח…" : "סימון מעקב הושלם"}
                              </button>
                            </div>
                          )}
                          {(l.summary?.pdfUrl || l.summary) && (
                            <a
                              href={l.summary?.pdfUrl ?? `/api/pdf/lesson-summaries/lesson-${l.id}.pdf`}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="text-sm text-[var(--color-primary)] hover:underline"
                            >
                              צפייה ב-PDF
                            </a>
                          )}
                        </>
                      ) : (() => {
                        if (l.status === "canceled") {
                          return (
                            <span className="text-sm text-[var(--color-text-muted)]">
                              <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-medium text-slate-700">בוטל</span>{" "}
                              לא נספר בשעות
                            </span>
                          );
                        }
                        if (l.status === "completed") {
                          return (
                            <span className="rounded-full bg-green-100 px-2.5 py-0.5 text-xs font-medium text-green-800">
                              הושלם
                            </span>
                          );
                        }
                        const isApproved = l.status === "scheduled";
                        const lessonStarted = isLessonStarted(l.date, l.startTime);
                        const canFillReport = isApproved && lessonStarted;
                        if (!canFillReport) {
                          const msg = !isApproved
                            ? "השיעור לא אושר"
                            : "אפשר למלא דוח רק אחרי תחילת השיעור";
                          return (
                            <span className="text-sm text-red-600">
                              {msg}
                            </span>
                          );
                        }
                        return (
                          <>
                            <span className="rounded-full bg-amber-100 px-2.5 py-0.5 text-xs font-medium text-amber-800">
                              חסר דוח
                            </span>
                            <Link
                              href={`/teacher/lesson/${l.id}/report`}
                              className="min-h-[44px] px-3 rounded-[var(--radius-input)] bg-[var(--color-primary)] text-white text-sm font-medium hover:opacity-90"
                            >
                              מלא דוח שיעור
                            </Link>
                            {notHeldButton(l.id)}
                          </>
                        );
                      })()}
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
        </section>
      )}
    </div>
  );
}
