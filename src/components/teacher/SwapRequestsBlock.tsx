"use client";

import { useEffect, useState } from "react";
import { apiJson } from "@/lib/api";

type Incoming = {
  id: string;
  teacherName: string;
  date: string;
  startTime: string;
  endTime: string;
  topic: string | null;
  studentName: string;
};

/** Requests from other teachers to take over one of their lessons. */
export function SwapRequestsBlock() {
  const [items, setItems] = useState<Incoming[]>([]);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  function load() {
    apiJson<{ incoming: Incoming[] }>("/api/teacher/swaps").then((r) => {
      if (r.ok) setItems(r.data.incoming);
    });
  }

  useEffect(() => {
    load();
  }, []);

  async function answer(id: string, action: "accept" | "decline") {
    setBusyId(id);
    setMessage(null);
    const r = await apiJson<{ ok: boolean }>(`/api/teacher/swaps/${id}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action }),
    });
    setBusyId(null);
    setMessage(r.ok ? { ok: true, text: action === "accept" ? "השיעור עבר אליך ומופיע בשיעורים הקרובים." : "הבקשה נדחתה. השיעור נשאר אצל המורה ששלח." } : { ok: false, text: r.error });
    load();
    if (r.ok && action === "accept") window.dispatchEvent(new Event("teacher-lessons-refresh"));
  }

  if (items.length === 0 && !message) return null;

  const dateLabel = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString("he-IL", { weekday: "long", day: "numeric", month: "long" });

  return (
    <section aria-labelledby="swaps-h" dir="rtl">
      <h2 id="swaps-h" className="mb-3 text-lg font-semibold text-[var(--color-text)]">
        בקשות החלפה ממורים
        {items.length > 0 && <span className="ms-2 text-sm font-normal text-[var(--color-text-muted)]">{items.length}</span>}
      </h2>
      {message && (
        <p role={message.ok ? "status" : "alert"} className={`mb-3 rounded-md px-3 py-2 text-sm ${message.ok ? "bg-green-50 text-green-800" : "bg-red-50 text-red-700"}`}>
          {message.text}
        </p>
      )}
      {items.length > 0 && (
        <ul className="divide-y divide-[var(--color-border)] border-y border-[var(--color-border)]">
          {items.map((s) => (
            <li key={s.id} className="flex flex-col gap-3 py-3 sm:flex-row sm:items-center sm:justify-between">
              <span>
                <span className="block font-medium text-[var(--color-text)]">
                  {dateLabel(s.date)}, <span className="tabular-nums">{s.startTime}–{s.endTime}</span>
                </span>
                <span className="block text-sm text-[var(--color-text-muted)]">
                  {s.teacherName} מבקש/ת שתחליפו בשיעור עם {s.studentName}
                  {s.topic ? ` · ${s.topic}` : ""}
                </span>
              </span>
              <span className="flex items-center gap-4">
                <button
                  type="button"
                  disabled={!!busyId}
                  onClick={() => answer(s.id, "accept")}
                  className="min-h-[44px] rounded-md bg-[var(--color-primary)] px-4 text-sm font-medium text-white hover:opacity-90 disabled:opacity-50"
                >
                  {busyId === s.id ? "מעדכן…" : "אישור, אני לוקח/ת"}
                </button>
                <button
                  type="button"
                  disabled={!!busyId}
                  onClick={() => answer(s.id, "decline")}
                  className="min-h-[44px] rounded-md border border-[var(--color-border)] bg-white px-4 text-sm text-[var(--color-text)] hover:bg-[var(--color-bg-muted)] disabled:opacity-50"
                >
                  לא יכול/ה
                </button>
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
