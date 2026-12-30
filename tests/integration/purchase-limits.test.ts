import { randomInt, randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { MAX_PENDING_TICKETS, maxPendingPerIp } from "@/modules/ticketing/application/hold-quota";
import { cancelPendingOrder } from "@/modules/ticketing/application/checkout";
import { releaseExpiredReservations } from "@/modules/ticketing/application/reservations";
import { buyerSessionCookieName, issueBuyerSession } from "@/modules/ticketing/domain/buyer-session";
import { orderAccessToken } from "@/modules/ticketing/application/order-access";
import { initialActionState } from "@/shared/application/action-state";
import { AppError } from "@/shared/domain/errors";
import { getEnv } from "@/shared/infrastructure/env";
import { limitFailures } from "@/shared/infrastructure/rate-limit";
import { getRedis } from "@/shared/infrastructure/redis";
import { createOrgWithUser, createPublishedEvent, db, purchase, resetDb } from "../support/factories";

/**
 * Limites da compra (ADR-0023), exercidos nas próprias Server Actions: só o pedido HTTP é simulado
 * (cabeçalhos e cookies). Cada teste usa IPs aleatórios, porque os contadores vivem no Redis.
 */
interface FakeRequest {
  headers: Headers;
  cookies: Map<string, string>;
}
const http = vi.hoisted(() => ({ storage: undefined as unknown }) as { storage: import("node:async_hooks").AsyncLocalStorage<FakeRequest> });

vi.mock("next/headers", async () => {
  const { AsyncLocalStorage } = await import("node:async_hooks");
  http.storage = new AsyncLocalStorage<FakeRequest>();
  const current = () => {
    const req = http.storage.getStore();
    if (!req) throw new Error("Fora de um pedido");
    return req;
  };
  return {
    headers: async () => current().headers,
    cookies: async () => ({
      get: (name: string) => (current().cookies.has(name) ? { name, value: current().cookies.get(name) } : undefined),
      set: (name: string, value: string) => void current().cookies.set(name, value),
    }),
  };
});
class Redirected extends Error {
  constructor(readonly url: string) {
    super(`redirect:${url}`);
  }
}
vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/navigation")>()),
  redirect: (url: string) => {
    throw new Redirected(url);
  },
}));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));

const { checkoutAction, previewCouponAction } = await import("@/app/(public)/e/[slug]/actions");
const { simulatePaymentAction } = await import("@/app/(public)/pagamento-simulado/[paymentId]/actions");
const { requestRefundAction } = await import("@/app/(public)/pedido/[code]/actions");

beforeAll(() => {
  process.env.TRUST_PROXY_HOPS = "1";
});
beforeEach(resetDb);
afterAll(async () => {
  await db.$disconnect();
  getRedis().disconnect();
});

const randomIp = () => `10.${randomInt(256)}.${randomInt(256)}.${randomInt(1, 255)}`;

/** Um browser: guarda os cookies entre pedidos, como um comprador real. */
class Browser {
  readonly cookies = new Map<string, string>();
  constructor(
    readonly ip: string,
    opts: { session?: boolean } = {},
  ) {
    if (opts.session !== false) this.cookies.set(buyerSessionCookieName(), issueBuyerSession(getEnv().ORDER_ACCESS_SECRET));
  }
  private send<T>(run: () => Promise<T>): Promise<T> {
    return http.storage.run({ headers: new Headers({ "x-forwarded-for": this.ip }), cookies: this.cookies }, run);
  }
  /** `ok` com o destino do redirect, ou a mensagem de recusa. */
  async buy(slug: string, batchId: string, opts: { quantity?: number; coupon?: string; email?: string } = {}) {
    const form = new FormData();
    form.set("eventSlug", slug);
    form.set("idempotencyKey", randomUUID());
    form.set("buyerName", "Comprador Teste");
    form.set("buyerEmail", opts.email ?? `c-${randomUUID()}@exemplo.test`);
    form.set("couponCode", opts.coupon ?? "");
    form.set(`qty:${batchId}`, String(opts.quantity ?? 1));
    try {
      const state = await this.send(() => checkoutAction(initialActionState, form));
      return { ok: false as const, message: state.message ?? "", fieldErrors: state.fieldErrors };
    } catch (error) {
      if (error instanceof Redirected) return { ok: true as const, url: error.url };
      throw error;
    }
  }
  async pay(url: string): Promise<string> {
    const form = new FormData();
    form.set("paymentId", url.split("/").pop() ?? "");
    form.set("outcome", "approve");
    try {
      await this.send(() => simulatePaymentAction(form));
    } catch (error) {
      if (error instanceof Redirected) return error.url;
      throw error;
    }
    throw new Error("esperava um redirect");
  }
  preview(slug: string, code: string) {
    return this.send(() => previewCouponAction(slug, code));
  }
  refund(code: string, ticketId: string, k: string) {
    const form = new FormData();
    form.set("orderCode", code);
    form.set("k", k);
    form.append("ticketIds", ticketId);
    form.set("reason", "O evento foi cancelado");
    form.set("idempotencyKey", randomUUID());
    return this.send(() => requestRefundAction(initialActionState, form));
  }
}

/** Executa em grupos, como pedidos que chegam ao mesmo tempo, sem esgotar as ligações à BD. */
async function inWaves<T>(count: number, size: number, run: (i: number) => Promise<T>): Promise<T[]> {
  const out: T[] = [];
  for (let i = 0; i < count; i += size) {
    out.push(...(await Promise.all(Array.from({ length: Math.min(size, count - i) }, (_, j) => run(i + j)))));
  }
  return out;
}

async function setup(quantity: number) {
  const ctx = await createOrgWithUser();
  const { event, batch } = await createPublishedEvent(ctx, { quantity });
  const coupon = (code: string) =>
    db.discountCoupon.create({
      data: { organizationId: ctx.organizationId, eventId: event.id, code, type: "PERCENTAGE", value: 1000n, maxRedemptions: 1000 },
    });
  const reserved = async () => (await db.ticketBatch.findUniqueOrThrow({ where: { id: batch.id } })).quantityReserved;
  return { ctx, event, batch, coupon, reserved };
}

describe("muitos compradores atrás do mesmo IP", () => {
  it("120 compradores distintos compram e pagam no mesmo minuto, sem recusas", async () => {
    const { event, batch } = await setup(1000);
    const ip = randomIp();
    const results = await inWaves(120, 8, async () => {
      const browser = new Browser(ip);
      const bought = await browser.buy(event.slug, batch.id, { quantity: 2 });
      if (!bought.ok) return bought.message;
      return (await browser.pay(bought.url)).startsWith("/pedido/VN-") ? "ok" : "sem pedido";
    });
    expect(results.filter((r) => r !== "ok")).toEqual([]);
    expect(await db.order.count({ where: { status: "PAID" } })).toBe(120);
    expect((await db.ticketBatch.findUniqueOrThrow({ where: { id: batch.id } })).quantitySold).toBe(240);
  });

  it("60 compradores usam o mesmo cupão válido; os enganos de alguns não bloqueiam os outros", async () => {
    const { event, batch, coupon } = await setup(1000);
    await coupon("ABERTURA");
    const ip = randomIp();
    const results = await inWaves(60, 8, async (i) => {
      const browser = new Browser(ip);
      if (i % 3 === 0) await browser.preview(event.slug, "ABERTRUA");
      const preview = await browser.preview(event.slug, "abertura");
      const bought = await browser.buy(event.slug, batch.id, { coupon: "ABERTURA" });
      return preview.ok && bought.ok;
    });
    expect(results.every(Boolean)).toBe(true);
  });

  it("30 compradores pedem reembolso; quem adivinha acessos é travado", async () => {
    const { event, batch } = await setup(100);
    const ip = randomIp();
    const orders = await inWaves(30, 6, () => purchase(event.slug, batch.id, 1));
    const secret = getEnv().ORDER_ACCESS_SECRET;
    const results = await inWaves(30, 6, (i) =>
      new Browser(ip).refund(orders[i].orderCode, orders[i].tickets[0].id, orderAccessToken(secret, orders[i].orderId)),
    );
    expect(results.filter((r) => !r.ok)).toEqual([]);

    const other = randomIp();
    const guesses: (string | undefined)[] = [];
    for (let i = 0; i < 22; i++) {
      guesses.push((await new Browser(other).refund(orders[i].orderCode, orders[i].tickets[0].id, "token-errado")).message);
    }
    expect(guesses.slice(0, 20).every((m) => m === "Pedido não encontrado.")).toBe(true);
    expect(guesses.slice(20).every((m) => m?.startsWith("Demasiados pedidos"))).toBe(true);
  });
});

describe("retenção de lugares por um só atacante", () => {
  it("um browser: no máximo 40 lugares por pagar, mesmo trocando de email", async () => {
    const { event, batch, reserved } = await setup(1000);
    const attacker = new Browser(randomIp());
    const results = [];
    for (let i = 0; i < 5; i++) results.push(await attacker.buy(event.slug, batch.id, { quantity: 20 }));
    expect(results.map((r) => r.ok)).toEqual([true, true, false, false, false]);
    expect(await reserved()).toBe(MAX_PENDING_TICKETS);
  });

  it("um email: três reservas por pagar, mesmo trocando de browser e de IP; noutro evento pode comprar", async () => {
    const { ctx, event, batch } = await setup(1000);
    const email = `alvo-${randomUUID()}@exemplo.test`;
    const results = [];
    for (let i = 0; i < 4; i++) {
      results.push(await new Browser(randomIp()).buy(event.slug, batch.id, { email: i % 2 ? email.toUpperCase() : email }));
    }
    expect(results.map((r) => r.ok)).toEqual([true, true, true, false]);
    const other = await createPublishedEvent(ctx);
    expect((await new Browser(randomIp()).buy(other.event.slug, other.batch.id, { email })).ok).toBe(true);
  });

  it("um IP que troca de browser e de email a cada pedido, em paralelo: nunca prende mais de um quarto do lote", async () => {
    const { event, batch, reserved } = await setup(1000);
    const ip = randomIp();
    const results = await inWaves(40, 10, () => new Browser(ip).buy(event.slug, batch.id, { quantity: 20 }));
    expect(maxPendingPerIp(1000)).toBe(250);
    expect(results.filter((r) => r.ok)).toHaveLength(12);
    expect(await reserved()).toBe(240);
    const refused = results.find((r) => !r.ok);
    expect(refused && !refused.ok && refused.message).toContain("mesma ligação à Internet");
    // Os lugares restantes continuam à venda para o resto da Internet.
    expect((await new Browser(randomIp()).buy(event.slug, batch.id, { quantity: 20 })).ok).toBe(true);
  });

  it("trocar de endereço dentro do mesmo /64 IPv6 não dá uma quota nova", async () => {
    const { event, batch, reserved } = await setup(100);
    const prefix = `2001:db8:${randomInt(1, 65535).toString(16)}:${randomInt(1, 65535).toString(16)}`;
    for (let i = 1; i <= 6; i++) await new Browser(`${prefix}::${i}`).buy(event.slug, batch.id, { quantity: 10 });
    expect(await reserved()).toBe(maxPendingPerIp(100));
  });

  it("lote muito pequeno: a primeira compra do IP passa sempre", async () => {
    const { event, batch } = await setup(5);
    const ip = randomIp();
    expect((await new Browser(ip).buy(event.slug, batch.id, { quantity: 4 })).ok).toBe(true);
    expect((await new Browser(ip).buy(event.slug, batch.id, { quantity: 1 })).ok).toBe(false);
    expect((await new Browser(randomIp()).buy(event.slug, batch.id, { quantity: 1 })).ok).toBe(true);
  });

  it("pagar, cancelar ou expirar liberta a quota e apaga a origem guardada", async () => {
    const { event, batch } = await setup(1000);
    const browser = new Browser(randomIp());
    const urls: string[] = [];
    for (let i = 0; i < 3; i++) {
      const r = await browser.buy(event.slug, batch.id);
      if (r.ok) urls.push(r.url);
    }
    expect(urls).toHaveLength(3);
    expect((await browser.buy(event.slug, batch.id)).ok).toBe(false);

    await browser.pay(urls[0]);
    expect((await browser.buy(event.slug, batch.id)).ok).toBe(true);
    expect((await browser.buy(event.slug, batch.id)).ok).toBe(false);

    const pending = await db.order.findMany({ where: { status: "PENDING_PAYMENT" } });
    expect(pending.every((o) => /^[0-9a-f]{32}$/.test(o.originIpHash ?? "") && /^[0-9a-f]{32}$/.test(o.originSessionHash ?? ""))).toBe(true);
    await cancelPendingOrder(db, pending[0].id, "teste");
    await db.order.update({ where: { id: pending[1].id }, data: { reservationExpiresAt: new Date(Date.now() - 1000) } });
    await releaseExpiredReservations(db);
    const closed = await db.order.findMany({ where: { status: { in: ["PAID", "CANCELLED", "EXPIRED"] } } });
    expect(closed.map((o) => o.status).sort()).toEqual(["CANCELLED", "EXPIRED", "PAID"]);
    expect(closed.every((o) => o.originIpHash === null && o.originSessionHash === null)).toBe(true);
    expect((await browser.buy(event.slug, batch.id)).ok).toBe(true);
  });
});

describe("velocidade dos pedidos", () => {
  it("sem sessão de compra (ou com uma forjada) mantém-se o limite antigo: 15 por minuto por IP", async () => {
    const { event, batch } = await setup(1000);
    const ip = randomIp();
    const results = [];
    for (let i = 0; i < 17; i++) {
      const browser = new Browser(ip, { session: false });
      if (i % 2) browser.cookies.set(buyerSessionCookieName(), issueBuyerSession("segredo-errado-0123456789abcdef0123"));
      results.push((await browser.buy(event.slug, batch.id)).ok);
    }
    expect(results).toEqual([...Array(15).fill(true), false, false]);
    // Quem abriu a página normalmente, no mesmo IP, continua a comprar.
    expect((await new Browser(ip).buy(event.slug, batch.id)).ok).toBe(true);
  });

  it("um browser em ciclo é travado sem gastar o teto partilhado do IP", async () => {
    const { event } = await setup(1000);
    const ip = randomIp();
    const abuser = new Browser(ip);
    for (let i = 0; i < 40; i++) await abuser.buy(event.slug, randomUUID());
    expect(await getRedis().get(`rl:checkout:ip:${ip}`)).toBe("10");
  });

  it("trocar de sessão a cada pedido esbarra no teto por IP", async () => {
    const { event, batch } = await setup(1000);
    const ip = randomIp();
    await getRedis().set(`rl:checkout:ip:${ip}`, "299", "EX", 60);
    expect((await new Browser(ip).buy(event.slug, batch.id)).ok).toBe(true);
    expect((await new Browser(ip).buy(event.slug, batch.id)).ok).toBe(false);
    expect((await new Browser(randomIp()).buy(event.slug, batch.id)).ok).toBe(true);
  });
});

describe("adivinhação de cupões", () => {
  it("um browser: 10 códigos errados, somando pré-visualização e checkout; sem cupão continua a comprar", async () => {
    const { event, batch, coupon } = await setup(1000);
    await coupon("SEGREDO");
    const guesser = new Browser(randomIp());
    for (let i = 0; i < 5; i++) {
      expect((await guesser.preview(event.slug, `ERRADO${i}`)).message).toBe("Código de cupão inválido.");
      expect(await guesser.buy(event.slug, batch.id, { coupon: `TENTA${i}` })).toMatchObject({ message: "Código de cupão inválido." });
    }
    // Já não distingue um código certo de um errado, por nenhum dos caminhos.
    expect((await guesser.preview(event.slug, "SEGREDO")).message).toContain("Demasiados códigos errados");
    expect(await guesser.buy(event.slug, batch.id, { coupon: "SEGREDO" })).toMatchObject({
      ok: false,
      fieldErrors: { couponCode: expect.stringContaining("Demasiados códigos errados") },
    });
    expect((await guesser.buy(event.slug, batch.id)).ok).toBe(true);
  });

  it("um IP que troca de browser: 100 códigos errados por evento em 10 minutos, mesmo em paralelo", async () => {
    const { event, coupon } = await setup(1000);
    await coupon("SEGREDO");
    const ip = randomIp();
    const results = await inWaves(130, 13, (i) => new Browser(ip).preview(event.slug, `ERRADO${i}`));
    const answered = results.filter((r) => r.message === "Código de cupão inválido.").length;
    expect(answered).toBeLessThanOrEqual(100);
    expect(answered).toBeGreaterThan(85);
    expect((await new Browser(ip).preview(event.slug, "SEGREDO")).ok).toBe(false);
    expect((await new Browser(randomIp()).preview(event.slug, "SEGREDO")).ok).toBe(true);
  });

  it("sem sessão de compra: 20 códigos errados por IP, como antes", async () => {
    const { event } = await setup(10);
    const ip = randomIp();
    // Limite por minuto da pré-visualização (15) posto de parte: aqui mede-se só o dos códigos errados.
    const messages: (string | undefined)[] = [];
    for (let i = 0; i < 22; i++) {
      await getRedis().del(`rl:coupon-preview:ip-nosession:${ip}`);
      messages.push((await new Browser(ip, { session: false }).preview(event.slug, `ERRADO${i}`)).message);
    }
    expect(messages.filter((m) => m === "Código de cupão inválido.")).toHaveLength(20);
  });
});

describe("limitFailures", () => {
  const boom = () => Promise.reject(new AppError("VALIDATION", "x"));

  it("só conta falhas, mantém a validade da chave e não recria uma chave expirada", async () => {
    const key = `teste:falhas:${randomUUID()}`;
    const rules = [{ key, limit: 2, windowSeconds: 60 }];
    for (let i = 0; i < 5; i++) await limitFailures(rules, () => true, async () => "ok");
    expect(await getRedis().get(`rl:${key}`)).toBe("0");
    expect(await getRedis().ttl(`rl:${key}`)).toBeGreaterThan(0);

    await expect(limitFailures(rules, () => false, boom)).rejects.toMatchObject({ code: "VALIDATION" });
    await expect(limitFailures(rules, () => true, boom)).rejects.toMatchObject({ code: "VALIDATION" });
    await expect(limitFailures(rules, () => true, boom)).rejects.toMatchObject({ code: "VALIDATION" });
    await expect(limitFailures(rules, () => true, async () => "ok")).rejects.toMatchObject({ code: "RATE_LIMITED" });
    expect(await getRedis().get(`rl:${key}`)).toBe("2");

    await getRedis().del(`rl:${key}`);
    await limitFailures(rules, () => true, async () => void (await getRedis().del(`rl:${key}`)));
    expect(await getRedis().exists(`rl:${key}`)).toBe(0);
  });
});
