"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";

/**
 * Atualização periódica dos dados do dashboard (polling simples). Pausa quando o separador
 * não está visível. Tempo real via SSE/Redis Pub/Sub está planeado (ver IMPLEMENTATION_PLAN).
 */
export function AutoRefresh({ intervalMs }: { intervalMs: number }) {
  const router = useRouter();
  useEffect(() => {
    const tick = () => {
      if (document.visibilityState === "visible") router.refresh();
    };
    const id = window.setInterval(tick, intervalMs);
    return () => window.clearInterval(id);
  }, [router, intervalMs]);
  return null;
}
