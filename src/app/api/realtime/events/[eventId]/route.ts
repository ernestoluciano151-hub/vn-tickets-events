import { z } from "zod";
import { can } from "@/modules/identity/domain/auth-context";
import { getAuthContext } from "@/modules/identity/infrastructure/next-session";
import { apiHandler } from "@/shared/application/http";
import { AppError } from "@/shared/domain/errors";
import { db } from "@/shared/infrastructure/db";
import { enforceRateLimit } from "@/shared/infrastructure/rate-limit";
import { localListenerCount, subscribeOrganization } from "@/shared/infrastructure/realtime";

/** Fecha a ligação periodicamente: o browser reconecta e a sessão volta a ser validada. */
const MAX_STREAM_MS = 5 * 60_000;
const HEARTBEAT_MS = 20_000;
/** Proteção do processo único (ADR-0006). Acima disto, os clientes ficam em polling. */
const MAX_LOCAL_STREAMS = 500;

/**
 * GET /api/realtime/events/:eventId — Server-Sent Events com sinais de atualização do evento
 * (`order.paid`, `checkin.accepted`). Só envia o tópico — nunca dados pessoais; a página relê
 * os números do servidor. Exige sessão com `dashboard.read` e evento da própria organização.
 */
export const GET = apiHandler("realtime.event", async (request, context: { params: Promise<{ eventId: string }> }) => {
  const { eventId: raw } = await context.params;
  const ctx = await getAuthContext();
  if (!ctx) throw new AppError("UNAUTHENTICATED", "Sessão expirada.");
  if (!can(ctx, "dashboard.read")) throw new AppError("FORBIDDEN", "Sem permissão.");
  const parsed = z.uuid().safeParse(raw);
  if (!parsed.success) throw new AppError("NOT_FOUND", "Evento não encontrado.");
  const event = await db.event.findFirst({
    where: { id: parsed.data, organizationId: ctx.organizationId },
    select: { id: true },
  });
  if (!event) throw new AppError("NOT_FOUND", "Evento não encontrado.");
  await enforceRateLimit({ key: `sse:user:${ctx.userId}`, limit: 30, windowSeconds: 60 });
  if (localListenerCount() >= MAX_LOCAL_STREAMS) {
    throw new AppError("UNAVAILABLE", "Tempo real temporariamente indisponível.");
  }

  const encoder = new TextEncoder();
  let cleanup = () => {};
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      let closed = false;
      const send = (chunk: string) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(chunk));
        } catch {
          cleanup();
        }
      };
      const unsubscribe = subscribeOrganization(ctx.organizationId, (signal) => {
        if (signal.eventId !== event.id) return;
        send(`event: update\ndata: ${JSON.stringify({ topic: signal.topic })}\n\n`);
      });
      const heartbeat = setInterval(() => send(`: ping\n\n`), HEARTBEAT_MS);
      const lifetime = setTimeout(() => cleanup(), MAX_STREAM_MS);
      cleanup = () => {
        if (closed) return;
        closed = true;
        clearInterval(heartbeat);
        clearTimeout(lifetime);
        unsubscribe();
        try {
          controller.close();
        } catch {
          /* já fechado */
        }
      };
      request.signal.addEventListener("abort", () => cleanup(), { once: true });
      send(`retry: 5000\nevent: ready\ndata: {}\n\n`);
    },
    cancel() {
      cleanup();
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
});
