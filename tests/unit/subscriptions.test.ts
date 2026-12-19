import { describe, expect, it } from "vitest";
import {
  PAST_DUE_GRACE_MS,
  addMonthsUtc,
  classifyChange,
  computeEntitlement,
  listPriceMinor,
  periodEnd,
  planName,
  upgradeProrationMinor,
} from "@/modules/subscriptions/domain/plans";

const DAY = 86_400_000;
const now = new Date("2026-12-15T12:00:00Z");

describe("preços e períodos", () => {
  it("anual custa 10 mensalidades, com tabela própria por moeda", () => {
    expect(listPriceMinor("STARTER", "MONTHLY", "EUR")).toBe(4_900n);
    expect(listPriceMinor("STARTER", "ANNUAL", "EUR")).toBe(49_000n);
    expect(listPriceMinor("BUSINESS", "MONTHLY", "AOA")).toBe(12_900_000n);
    expect(listPriceMinor("BUSINESS", "ANNUAL", "AOA")).toBe(129_000_000n);
  });

  it("soma meses de calendário ajustando ao fim do mês e ao ano", () => {
    expect(addMonthsUtc(new Date("2026-01-31T10:00:00Z"), 1).toISOString()).toBe("2026-02-28T10:00:00.000Z");
    expect(addMonthsUtc(new Date("2028-01-31T10:00:00Z"), 1).toISOString()).toBe("2028-02-29T10:00:00.000Z");
    expect(addMonthsUtc(new Date("2026-12-15T12:00:00Z"), 1).toISOString()).toBe("2027-01-15T12:00:00.000Z");
    expect(periodEnd(new Date("2026-03-31T00:00:00Z"), "ANNUAL").toISOString()).toBe("2027-03-31T00:00:00.000Z");
  });

  it("rateia a subida de plano pelo tempo que falta, arredondando para cima", () => {
    const start = new Date(now.getTime() - 10 * DAY);
    const end = new Date(now.getTime() + 20 * DAY);
    // 2/3 do período por usar: (12900 - 4900) × 2/3 = 5333,33 → 5334
    expect(upgradeProrationMinor(4_900n, 12_900n, start, end, now)).toBe(5_334n);
    // Período que ainda não começou (subscrito durante o experimental): diferença completa.
    expect(upgradeProrationMinor(4_900n, 12_900n, new Date(now.getTime() + DAY), new Date(now.getTime() + 31 * DAY), now)).toBe(8_000n);
    expect(upgradeProrationMinor(4_900n, 12_900n, start, now, now)).toBe(0n);
    expect(upgradeProrationMinor(12_900n, 4_900n, start, end, now)).toBe(0n);
  });

  it("subir é imediato; descer ou mudar de ciclo fica para a renovação", () => {
    expect(classifyChange({ plan: "STARTER", interval: "MONTHLY" }, { plan: "BUSINESS", interval: "MONTHLY" })).toBe("upgrade");
    expect(classifyChange({ plan: "BUSINESS", interval: "MONTHLY" }, { plan: "STARTER", interval: "ANNUAL" })).toBe("downgrade");
    expect(classifyChange({ plan: "STARTER", interval: "MONTHLY" }, { plan: "STARTER", interval: "ANNUAL" })).toBe("interval");
    expect(classifyChange({ plan: "STARTER", interval: "ANNUAL" }, { plan: "STARTER", interval: "ANNUAL" })).toBe("same");
  });
});

describe("direitos do plano", () => {
  const org = (trialEndsAt: Date | null, status: "TRIAL" | "ACTIVE" | "SUSPENDED" = "TRIAL") => ({ status, trialEndsAt });
  const sub = (over: Partial<{ plan: "STARTER" | "BUSINESS" | "ENTERPRISE"; maxActiveEvents: number | null; maxGateTeam: number | null; status: "ACTIVE" | "PAST_DUE" | "ENDED"; currentPeriodEnd: Date; cancelAtPeriodEnd: boolean }> = {}) => ({
    plan: "STARTER" as "STARTER" | "BUSINESS" | "ENTERPRISE",
    status: "ACTIVE" as "ACTIVE" | "PAST_DUE" | "ENDED",
    currentPeriodEnd: new Date(now.getTime() + 10 * DAY),
    cancelAtPeriodEnd: false,
    maxActiveEvents: null as number | null,
    maxGateTeam: null as number | null,
    ...over,
  });

  it("experimental: produto completo até ao fim; depois vendas fechadas", () => {
    const trial = computeEntitlement({ organization: org(new Date(now.getTime() + DAY)), subscription: null }, now);
    expect(trial).toMatchObject({ state: "TRIAL", canSell: true, limits: { maxActiveEvents: null } });
    const ended = computeEntitlement({ organization: org(new Date(now.getTime() - 1)), subscription: null }, now);
    expect(ended).toMatchObject({ state: "TRIAL_ENDED", canSell: false, limits: { maxActiveEvents: 2, maxGateTeam: 3 } });
  });

  it("plano ativo aplica os seus limites", () => {
    expect(computeEntitlement({ organization: org(null, "ACTIVE"), subscription: sub() }, now)).toMatchObject({
      state: "ACTIVE",
      plan: "STARTER",
      canSell: true,
      limits: { maxActiveEvents: 2, maxGateTeam: 3 },
    });
  });

  it("período terminado sem renovação: tolerância de 7 dias; cancelada termina logo", () => {
    const ended = new Date(now.getTime() - DAY);
    const grace = computeEntitlement({ organization: org(null, "ACTIVE"), subscription: sub({ currentPeriodEnd: ended }) }, now);
    expect(grace).toMatchObject({ state: "PAST_DUE", canSell: true });
    expect(grace.graceEndsAt?.getTime()).toBe(ended.getTime() + PAST_DUE_GRACE_MS);
    const over = computeEntitlement({ organization: org(null, "ACTIVE"), subscription: sub({ currentPeriodEnd: new Date(now.getTime() - 8 * DAY) }) }, now);
    expect(over).toMatchObject({ state: "ENDED", canSell: false });
    const cancelled = computeEntitlement({ organization: org(null, "ACTIVE"), subscription: sub({ currentPeriodEnd: ended, cancelAtPeriodEnd: true }) }, now);
    expect(cancelled).toMatchObject({ state: "ENDED", canSell: false });
  });

  it("Enterprise: limites do contrato (nulo = sem limite) e tolerância de 7 dias depois de expirar", () => {
    const enterprise = sub({ plan: "ENTERPRISE", maxActiveEvents: 25, maxGateTeam: null });
    expect(computeEntitlement({ organization: org(null, "ACTIVE"), subscription: enterprise }, now)).toMatchObject({
      state: "ACTIVE",
      plan: "ENTERPRISE",
      canSell: true,
      limits: { maxActiveEvents: 25, maxGateTeam: null },
      periodEndsAt: enterprise.currentPeriodEnd,
    });
    // Os limites próprios só valem no Enterprise.
    expect(computeEntitlement({ organization: org(null, "ACTIVE"), subscription: sub({ maxActiveEvents: 99 }) }, now).limits.maxActiveEvents).toBe(2);
    const expired = sub({ plan: "ENTERPRISE", maxActiveEvents: 25, currentPeriodEnd: new Date(now.getTime() - DAY) });
    expect(computeEntitlement({ organization: org(null, "ACTIVE"), subscription: expired }, now)).toMatchObject({ state: "PAST_DUE", canSell: true, limits: { maxActiveEvents: 25 } });
    const over = sub({ plan: "ENTERPRISE", currentPeriodEnd: new Date(now.getTime() - 8 * DAY) });
    expect(computeEntitlement({ organization: org(null, "ACTIVE"), subscription: over }, now)).toMatchObject({ state: "ENDED", canSell: false, plan: null });
    expect(planName("ENTERPRISE")).toBe("Enterprise");
    expect(planName("BUSINESS")).toBe("Business Pro");
  });

  it("organização suspensa nunca vende, mesmo com plano pago", () => {
    expect(computeEntitlement({ organization: org(null, "SUSPENDED"), subscription: sub() }, now)).toMatchObject({ state: "SUSPENDED", canSell: false });
  });
});
