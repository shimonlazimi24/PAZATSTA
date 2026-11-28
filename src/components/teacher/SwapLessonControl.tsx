"use client";

import { useEffect, useState } from "react";
import { apiJson } from "@/lib/api";

export type OutgoingSwap = { id: string; lessonId: string; teacherName: string };

type Candidate = { id: string; name: string; teachesTopic: boolean };

/**
 * Under a lesson: hand it to another teacher. The lesson stays with this teacher
 * until the other one accepts.
 */
export function SwapLessonControl({
  lessonId,
  pending,
  onClose,
  onChanged,
}: {
  lessonId: string;
  pending: OutgoingSwap | null;
  onClose: () => void;
  onChanged: () => void;
}) {
  const [teachers, setTeachers] = useState<Candidate[] | null>(null);
  const [teacherId, setTeacherId] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (pending) return;
    apiJson<{ teachers: Candidate[] }>(`/api/teacher/swaps?lessonId=${lessonId}`).then((r) => {
      if (r.ok) setTeachers(r.data.teachers);
      else {
        setTeachers([]);
        setError(r.error);
      }
    });
  }, [lessonId, pending]);

  async function send(url: string, body: object) {
    setBusy(true);
    setError(null);
    const r = await apiJson<{ ok: boolean }>(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    setBusy(false);
    if (r.ok) onChanged();
    else setError(r.error);
  }

  const box = "mt-3 rounded-md bg-[var(--color-bg-muted)]/60 px-3 py-3 text-sm";
  const secondary = "min-h-[44px] rounded-md border border-[var(--color-border)] bg-white px-4 text-sm text-[var(--color-text)] hover:bg-[var(--color-bg-muted)] disabled:opacity-50";

  if (pending) {
    return (
      <div className={`${box} flex flex-wrap items-center justify-between gap-2`}>
        <p className="text-[var(--color-text)]">
          מחכה לאישור של {pending.teacherName}. עד אז השיעור נשאר אצלך.
          {error && <span className="block text-red-700" role="alert">{error}</span>}
        </p>
        <button type="button" disabled={busy} onClick={() => send(`/api/teacher/swaps/${pending.id}`, { action: "cancel" })} className={secondary}>
          {busy ? "מבטל…" : "ביטול הבקשה"}
        </button>
      </div>
    );
  }

  return (
    <div className={box}>
      {teachers === null ? (
        <p className="text-[var(--color-text-muted)]">טוען מורים…</p>
      ) : teachers.length === 0 ? (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-[var(--color-text)]">{error ?? "אין כרגע מורה פנוי בשעה הזו. אפשר לשנות מועד או לפנות לשחר."}</p>
          <button type="button" onClick={onClose} className={secondary}>
            סגירה
          </button>
        </div>
      ) : (
        <>
          <label htmlFor={`swap-${lessonId}`} className="mb-1 block font-medium text-[var(--color-text)]">
            למי להעביר את השיעור?
          </label>
          <div className="flex flex-wrap items-center gap-2">
            <select
              id={`swap-${lessonId}`}
              value={teacherId}
              onChange={(e) => setTeacherId(e.target.value)}
              className="min-h-[44px] min-w-0 max-w-full flex-1 rounded-[var(--radius-input)] border border-[var(--color-border)] bg-white px-2 text-sm"
            >
              <option value="">— בחרו מורה —</option>
              {teachers.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                  {t.teachesTopic ? "" : " (לא מלמד את הנושא)"}
                </option>
              ))}
            </select>
            <button
              type="button"
              disabled={busy || !teacherId}
              onClick={() => send("/api/teacher/swaps", { lessonId, teacherId })}
              className="min-h-[44px] rounded-md bg-[var(--color-primary)] px-4 text-sm font-medium text-white hover:opacity-90 disabled:opacity-50"
            >
              {busy ? "שולח…" : "שליחת בקשה"}
            </button>
            <button type="button" disabled={busy} onClick={onClose} className={secondary}>
              ביטול
            </button>
          </div>
          <p className="mt-2 text-[var(--color-text-muted)]">מוצגים רק מורים שפנויים בשעה הזו. השיעור יעבור רק אחרי שהמורה יאשר.</p>
          {error && (
            <p className="mt-2 text-red-700" role="alert">
              {error}
            </p>
          )}
        </>
      )}
    </div>
  );
}
