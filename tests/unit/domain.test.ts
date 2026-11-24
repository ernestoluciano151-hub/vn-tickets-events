import { describe, expect, it } from "vitest";
import { canTransitionBatch } from "@/modules/events/application/events";
import { roleHasPermission } from "@/modules/identity/domain/permissions";
import { hashPassword, verifyPassword } from "@/modules/identity/infrastructure/password";
import { buildMockWebhook, MockPaymentGateway } from "@/modules/payments/infrastructure/mock-gateway";
import { orderAccessToken, verifyOrderAccessToken } from "@/modules/ticketing/application/order-access";
import { priceOrder } from "@/modules/ticketing/domain/pricing";
import { publicCode } from "@/shared/infrastructure/crypto";
import { __test__ as loggerInternals } from "@/shared/infrastructure/logger";
import { zonedLocalToUtc } from "@/shared/domain/time";

const SECRET = "s".repeat(40);

describe("RBAC", () => {
  it("operador de portaria só faz check-in", () => {
    expect(roleHasPermission("GATE_OPERATOR", "checkin.perform")).toBe(true);
    expect(roleHasPermission("GATE_OPERATOR", "event.write")).toBe(false);
    expect(roleHasPermission("GATE_OPERATOR", "finance.read")).toBe(false);
  });
  it("financeiro não faz check-in nem cria eventos", () => {
    expect(roleHasPermission("FINANCE_OFFICER", "checkin.perform")).toBe(false);
    expect(roleHasPermission("FINANCE_OFFICER", "event.write")).toBe(false);
    expect(roleHasPermission("FINANCE_OFFICER", "finance.refund")).toBe(true);
  });
  it("parceiro só lê eventos", () => {
    expect(roleHasPermission("PARTNER", "event.read")).toBe(true);
    expect(roleHasPermission("PARTNER", "attendee.read")).toBe(false);
  });
});

describe("transições de lote", () => {
  it("permite apenas transições válidas", () => {
    expect(canTransitionBatch("DRAFT", "ON_SALE")).toBe(true);
    expect(canTransitionBatch("ON_SALE", "PAUSED")).toBe(true);
    expect(canTransitionBatch("CLOSED", "ON_SALE")).toBe(false);
    expect(canTransitionBatch("DRAFT", "PAUSED")).toBe(false);
  });
});

describe("pricing", () => {
  it("gera snapshot com totais exatos", () => {
    const p = priceOrder("EUR", [
      { batch: { id: "a", name: "Geral", currency: "EUR", priceMinor: 9500n }, quantity: 2 },
      { batch: { id: "b", name: "VIP", currency: "EUR", priceMinor: 25000n }, quantity: 1 },
    ]);
    expect(p.subtotal.amountMinor).toBe(44000n);
    expect(p.total.amountMinor).toBe(44000n);
    expect(p.lines[0].batchNameSnapshot).toBe("Geral");
  });
  it("rejeita lotes noutra moeda", () => {
    expect(() =>
      priceOrder("EUR", [{ batch: { id: "a", name: "X", currency: "AOA", priceMinor: 1n }, quantity: 1 }]),
    ).toThrow();
  });
});

describe("passwords Argon2id", () => {
  it("usa argon2id e verifica corretamente", async () => {
    const h = await hashPassword("uma-password-longa-e-segura");
    expect(h.startsWith("$argon2id$")).toBe(true);
    expect(await verifyPassword(h, "uma-password-longa-e-segura")).toBe(true);
    expect(await verifyPassword(h, "errada")).toBe(false);
    expect(await verifyPassword("hash-malformado", "x")).toBe(false);
  });
});

describe("webhook mock", () => {
  const gw = new MockPaymentGateway(SECRET);
  const make = (now = new Date()) =>
    buildMockWebhook(SECRET, { type: "payment.succeeded", providerReference: "mock_1", amountMinor: 9500n, currency: "EUR" }, now);

  it("aceita assinatura válida", () => {
    const { rawBody, headers } = make();
    const ev = gw.verifyWebhook(rawBody, headers);
    expect(ev.amountMinor).toBe(9500n);
    expect(ev.type).toBe("payment.succeeded");
  });
  it("rejeita corpo alterado, assinatura de outro segredo e replay antigo", () => {
    const { rawBody, headers } = make();
    expect(() => gw.verifyWebhook(rawBody.replace("9500", "1"), headers)).toThrow(/Assinatura inválida/);
    const other = buildMockWebhook("o".repeat(40), { type: "payment.succeeded", providerReference: "x", amountMinor: 1n, currency: "EUR" });
    expect(() => gw.verifyWebhook(other.rawBody, other.headers)).toThrow();
    const old = make(new Date(Date.now() - 10 * 60_000));
    expect(() => gw.verifyWebhook(old.rawBody, old.headers)).toThrow(/janela/);
    expect(() => gw.verifyWebhook(rawBody, new Headers())).toThrow(/em falta/);
  });
});

describe("utilitários", () => {
  it("token de acesso ao pedido é verificável e específico do pedido", () => {
    const t = orderAccessToken(SECRET, "order-1");
    expect(verifyOrderAccessToken(SECRET, "order-1", t)).toBe(true);
    expect(verifyOrderAccessToken(SECRET, "order-2", t)).toBe(false);
    expect(verifyOrderAccessToken(SECRET, "order-1", null)).toBe(false);
  });
  it("códigos públicos têm formato e são imprevisíveis", () => {
    const codes = new Set(Array.from({ length: 2000 }, () => publicCode("TK")));
    expect(codes.size).toBe(2000);
    for (const c of codes) expect(c).toMatch(/^TK-[0-9A-Z]{4}-[0-9A-Z]{4}$/);
  });
  it("logger redige segredos e emails", () => {
    const out = loggerInternals.redact({ password: "x", nested: { token: "y" }, email: "ana.silva@exemplo.pt" }) as Record<string, unknown>;
    expect(out.password).toBe("[REDACTED]");
    expect((out.nested as Record<string, unknown>).token).toBe("[REDACTED]");
    expect(out.email).toBe("a***@exemplo.pt");
  });
  it("converte hora local do evento para UTC (incluindo DST)", () => {
    expect(zonedLocalToUtc("2026-07-15T21:00", "Europe/Lisbon").toISOString()).toBe("2026-07-15T20:00:00.000Z");
    expect(zonedLocalToUtc("2026-01-15T21:00", "Europe/Lisbon").toISOString()).toBe("2026-01-15T21:00:00.000Z");
    expect(zonedLocalToUtc("2026-01-15T21:00", "Africa/Luanda").toISOString()).toBe("2026-01-15T20:00:00.000Z");
  });
});
