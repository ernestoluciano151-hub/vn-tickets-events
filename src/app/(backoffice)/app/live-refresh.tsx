"use client";

import { clsx } from "clsx";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";

type Status = "connecting" | "live" | "fallback";

const REFRESH_DEBOUNCE_MS = 1_500;
/** Com SSE ativo, um refresh de segurança raro; sem SSE, polling mais frequente. */
const SAFETY_POLL_MS = 60_000;
const FALLBACK_POLL_MS = 10_000;

/**
 * Atualiza o dashboard em tempo real: recebe sinais por Server-Sent Events e pede ao servidor
 * os números atualizados (`router.refresh`, com debounce). Se o SSE falhar (Redis, proxy,
 * limite de ligações), degrada para polling — a página nunca fica parada.
 */
export function LiveRefresh({ eventId }: { eventId: string }) {
  const router = useRouter();
  const [status, setStatus] = useState<Status>("connecting");
  const pending = useRef<number | null>(null);
  const lastRefresh = useRef(0);

  useEffect(() => {
    // A página acabou de ser renderizada no servidor: conta como a última atualização.
    lastRefresh.current = Date.now();
    const refresh = () => {
      if (document.visibilityState !== "visible") return;
      lastRefresh.current = Date.now();
      router.refresh();
    };
    const scheduleRefresh = () => {
      if (pending.current !== null) return;
      const wait = Math.max(0, REFRESH_DEBOUNCE_MS - (Date.now() - lastRefresh.current));
      pending.current = window.setTimeout(() => {
        pending.current = null;
        refresh();
      }, wait);
    };

    let live = false;
    let failures = 0;
    const source = new EventSource(`/api/realtime/events/${eventId}`);
    source.addEventListener("ready", () => {
      live = true;
      failures = 0;
      setStatus("live");
    });
    source.addEventListener("update", scheduleRefresh);
    source.onerror = () => {
      live = false;
      failures += 1;
      setStatus("fallback");
      // O EventSource reconecta sozinho; após falhas seguidas, desiste e fica em polling.
      if (failures >= 5) source.close();
    };

    const poll = window.setInterval(() => {
      const since = Date.now() - lastRefresh.current;
      if (since >= (live ? SAFETY_POLL_MS : FALLBACK_POLL_MS)) refresh();
    }, 5_000);

    return () => {
      source.close();
      window.clearInterval(poll);
      if (pending.current !== null) window.clearTimeout(pending.current);
    };
  }, [eventId, router]);

  return (
    <span
      role="status"
      className={clsx(
        "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-semibold",
        status === "live" ? "border-success-line bg-success-bg text-success-ink" : "border-divider bg-slate-100 text-slate-600",
      )}
    >
      <span
        className={clsx("h-1.5 w-1.5 rounded-full", status === "live" ? "animate-pulse bg-success" : "bg-slate-400")}
        aria-hidden
      />
      {status === "live" ? "Ao vivo" : status === "connecting" ? "A ligar…" : "Atualização periódica"}
    </span>
  );
}
