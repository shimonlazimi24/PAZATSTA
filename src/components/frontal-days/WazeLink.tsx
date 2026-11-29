"use client";

import type { ReactNode } from "react";

/**
 * A "navigate with Waze" link. On a phone the plain web link often lands on the
 * app store (in-app browsers do not hand it to the app), so we open the app
 * directly with its own link and fall back to the web link if nothing happened.
 */
export function WazeLink({ address, href, className, children }: { address: string; href: string; className?: string; children: ReactNode }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className={className}
      onClick={(e) => {
        if (!/iPhone|iPad|iPod|Android/i.test(navigator.userAgent)) return;
        e.preventDefault();
        const started = Date.now();
        const fallback = window.setTimeout(() => {
          // Still here and visible: the app did not open (not installed), so use the web link.
          if (!document.hidden && Date.now() - started < 4000) window.location.href = href;
        }, 2000);
        const cancel = () => {
          if (document.hidden) window.clearTimeout(fallback);
        };
        document.addEventListener("visibilitychange", cancel, { once: true });
        window.addEventListener("pagehide", () => window.clearTimeout(fallback), { once: true });
        window.location.href = `waze://?q=${encodeURIComponent(address.trim())}&navigate=yes`;
      }}
    >
      {children}
    </a>
  );
}
