import { AsyncLocalStorage } from "node:async_hooks";

/**
 * Contexto do pedido em curso (correlação de logs ponta a ponta, ADR-0015).
 *
 * `apiHandler` abre o contexto com o `requestId` do pedido; o logger acrescenta-o a cada linha
 * e `enqueueOutbox` grava-o no evento, para o worker o voltar a registar ao publicar.
 * Fora de um contexto (worker, scripts, server actions) as funções devolvem `undefined`.
 */
export interface RequestContext {
  requestId: string;
}

const globalForContext = globalThis as unknown as { vnRequestContext?: AsyncLocalStorage<RequestContext> };

// Uma única instância por processo, mesmo que o módulo seja carregado por bundles diferentes.
const storage: AsyncLocalStorage<RequestContext> =
  globalForContext.vnRequestContext ?? (globalForContext.vnRequestContext = new AsyncLocalStorage<RequestContext>());

export function runWithRequestContext<T>(context: RequestContext, fn: () => T): T {
  return storage.run(context, fn);
}

export function currentRequestId(): string | undefined {
  return storage.getStore()?.requestId;
}

/** Formato aceite para IDs de correlação vindos de fora (Nginx, clientes, outbox). */
export const REQUEST_ID_PATTERN = /^[A-Za-z0-9-]{8,64}$/;
