import type { CurrencyCode } from "@/shared/domain/money";

/**
 * Planos SaaS (ADR-0017). O catálogo vive no código (versionado com a aplicação); a subscrição
 * guarda o preço do período em curso e o preço de tabela aplica-se na renovação seguinte.
 *
 * Só se anunciam capacidades que o sistema controla de facto: eventos publicados em simultâneo
 * e equipa de portaria. Comissões por bilhete, SAF-T e parceiros ficam fora até existirem.
 */

/** Planos que se subscrevem na aplicação. */
export const PLAN_CODES = ["STARTER", "BUSINESS"] as const;
export type PlanCode = (typeof PLAN_CODES)[number];

/**
 * Plano de uma subscrição: os da aplicação ou o Enterprise, atribuído pela plataforma por contrato
 * (ADR-0020). O Enterprise não tem preço de tabela nem é cobrado na aplicação.
 */
export type SubscriptionPlanCode = PlanCode | "ENTERPRISE";

export function planName(code: SubscriptionPlanCode): string {
  return code === "ENTERPRISE" ? "Enterprise" : PLANS[code].name;
}

export const INTERVALS = ["MONTHLY", "ANNUAL"] as const;
export type Interval = (typeof INTERVALS)[number];

export interface PlanLimits {
  /** Eventos publicados que ainda não terminaram. `null` = sem limite. */
  maxActiveEvents: number | null;
  /** Membros com papel de portaria (chefe ou operador), incluindo convites pendentes. */
  maxGateTeam: number | null;
}

export interface PlanDefinition {
  code: PlanCode;
  name: string;
  audience: string;
  description: string;
  /** Preço mensal em unidades mínimas, por moeda (sem conversão cambial: cada moeda tem a sua tabela). */
  monthlyMinor: Record<CurrencyCode, bigint>;
  limits: PlanLimits;
  rank: number;
}

export const PLANS: Record<PlanCode, PlanDefinition> = {
  STARTER: {
    code: "STARTER",
    name: "Starter",
    audience: "Produtor independente",
    description: "Para conferências, workshops e eventos pontuais.",
    monthlyMinor: { EUR: 4_900n, AOA: 4_900_000n },
    limits: { maxActiveEvents: 2, maxGateTeam: 3 },
    rank: 1,
  },
  BUSINESS: {
    code: "BUSINESS",
    name: "Business Pro",
    audience: "Produtora de eventos",
    description: "Para produtoras e agências com vários eventos em simultâneo.",
    monthlyMinor: { EUR: 12_900n, AOA: 12_900_000n },
    limits: { maxActiveEvents: null, maxGateTeam: null },
    rank: 2,
  },
};

/** O período experimental dá acesso ao produto completo (limites do Business Pro). */
export const TRIAL_LIMITS: PlanLimits = PLANS.BUSINESS.limits;
/** Sem plano (experimental terminado ou subscrição terminada): limites do Starter na gestão da equipa. */
export const NO_PLAN_LIMITS: PlanLimits = PLANS.STARTER.limits;

/** Anual = 10 mensalidades ("2 meses grátis"). */
export const ANNUAL_MONTHS_CHARGED = 10n;
/** Tolerância depois de uma renovação falhada: o plano mantém-se enquanto se tenta cobrar. */
export const PAST_DUE_GRACE_MS = 7 * 86400_000;
/** Intervalo entre tentativas automáticas de cobrança de uma renovação falhada. */
export const RENEWAL_RETRY_MS = 24 * 3600_000;
/** Cobrança sem resposta do provider há mais do que isto pode ser verificada de novo. */
export const CHARGE_STUCK_AFTER_MS = 2 * 60_000;

export function isPlanCode(v: unknown): v is PlanCode {
  return typeof v === "string" && (PLAN_CODES as readonly string[]).includes(v);
}

export function listPriceMinor(plan: PlanCode, interval: Interval, currency: CurrencyCode): bigint {
  const monthly = PLANS[plan].monthlyMinor[currency];
  return interval === "MONTHLY" ? monthly : monthly * ANNUAL_MONTHS_CHARGED;
}

/** Soma meses de calendário em UTC, ajustando ao último dia do mês (31 jan + 1 mês = 28/29 fev). */
export function addMonthsUtc(date: Date, months: number): Date {
  const d = new Date(date.getTime());
  const day = d.getUTCDate();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + months);
  const lastDay = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(day, lastDay));
  return d;
}

export function periodEnd(start: Date, interval: Interval): Date {
  return addMonthsUtc(start, interval === "MONTHLY" ? 1 : 12);
}

/**
 * Valor a cobrar numa subida de plano a meio do período: a diferença de preço proporcional ao
 * tempo que falta, arredondada para cima à unidade mínima. 0 se o período já terminou.
 */
export function upgradeProrationMinor(
  currentPriceMinor: bigint,
  newPriceMinor: bigint,
  periodStart: Date,
  periodEnd: Date,
  now: Date,
): bigint {
  const total = BigInt(periodEnd.getTime() - periodStart.getTime());
  const remaining = BigInt(Math.max(0, Math.min(periodEnd.getTime() - now.getTime(), Number(total))));
  const diff = newPriceMinor - currentPriceMinor;
  if (diff <= 0n || remaining === 0n || total <= 0n) return 0n;
  return (diff * remaining + total - 1n) / total;
}

export type ChangeKind = "same" | "upgrade" | "downgrade" | "interval";

/** Subir de plano é imediato (com rateio); descer ou mudar de ciclo fica para a renovação. */
export function classifyChange(current: { plan: PlanCode; interval: Interval }, target: { plan: PlanCode; interval: Interval }): ChangeKind {
  const rankDiff = PLANS[target.plan].rank - PLANS[current.plan].rank;
  if (rankDiff > 0) return "upgrade";
  if (rankDiff < 0) return "downgrade";
  return target.interval === current.interval ? "same" : "interval";
}

/* ------------------------------------------------------------ direitos */

export type EntitlementState = "TRIAL" | "TRIAL_ENDED" | "ACTIVE" | "PAST_DUE" | "ENDED" | "SUSPENDED";

export interface EntitlementInput {
  organization: { status: "TRIAL" | "ACTIVE" | "SUSPENDED"; trialEndsAt: Date | null };
  subscription: {
    plan: SubscriptionPlanCode;
    status: "ACTIVE" | "PAST_DUE" | "ENDED";
    currentPeriodEnd: Date;
    cancelAtPeriodEnd: boolean;
    /** Limites do contrato Enterprise (nulo = sem limite); ignorados nos outros planos. */
    maxActiveEvents: number | null;
    maxGateTeam: number | null;
  } | null;
}

/** Campos da subscrição de que `computeEntitlement` precisa (para os `select` do Prisma). */
export const ENTITLEMENT_SUBSCRIPTION_SELECT = {
  plan: true,
  status: true,
  currentPeriodEnd: true,
  cancelAtPeriodEnd: true,
  maxActiveEvents: true,
  maxGateTeam: true,
} as const;

/** Limites em vigor de uma subscrição: os do catálogo ou, no Enterprise, os do contrato. */
export function subscriptionLimits(sub: { plan: SubscriptionPlanCode; maxActiveEvents: number | null; maxGateTeam: number | null }): PlanLimits {
  if (sub.plan === "ENTERPRISE") return { maxActiveEvents: sub.maxActiveEvents, maxGateTeam: sub.maxGateTeam };
  return PLANS[sub.plan].limits;
}

export interface Entitlement {
  state: EntitlementState;
  plan: SubscriptionPlanCode | null;
  limits: PlanLimits;
  /** Fim do período pago ou do contrato Enterprise, enquanto há plano. */
  periodEndsAt: Date | null;
  /** Vendas públicas (checkout) e publicação de eventos. Check-in, reembolsos e levantamentos nunca dependem disto. */
  canSell: boolean;
  trialEndsAt: Date | null;
  /** Fim da tolerância de uma renovação falhada. */
  graceEndsAt: Date | null;
}

/**
 * Estado do plano calculado a partir dos dados e da hora atual. Não depende do worker ter
 * corrido: um período terminado sem renovação conta como terminado no momento certo.
 */
export function computeEntitlement(input: EntitlementInput, now: Date): Entitlement {
  const { organization: org, subscription: sub } = input;
  const base = { trialEndsAt: org.trialEndsAt, graceEndsAt: null, periodEndsAt: null };
  if (org.status === "SUSPENDED") {
    return { ...base, state: "SUSPENDED", plan: sub?.plan ?? null, limits: NO_PLAN_LIMITS, canSell: false };
  }
  if (sub && sub.status !== "ENDED") {
    const end = sub.currentPeriodEnd.getTime();
    const t = now.getTime();
    const limits = subscriptionLimits(sub);
    if (t < end) {
      return { ...base, state: sub.status, plan: sub.plan, limits, canSell: true, periodEndsAt: sub.currentPeriodEnd };
    }
    // Período terminado: cancelada → acabou; senão, tolerância enquanto a renovação é cobrada
    // (no Enterprise, enquanto a plataforma renova o contrato).
    if (!sub.cancelAtPeriodEnd && t < end + PAST_DUE_GRACE_MS) {
      return {
        ...base,
        state: "PAST_DUE",
        plan: sub.plan,
        limits,
        canSell: true,
        periodEndsAt: sub.currentPeriodEnd,
        graceEndsAt: new Date(end + PAST_DUE_GRACE_MS),
      };
    }
    return { ...base, state: "ENDED", plan: null, limits: NO_PLAN_LIMITS, canSell: false };
  }
  if (sub) return { ...base, state: "ENDED", plan: null, limits: NO_PLAN_LIMITS, canSell: false };
  if (org.trialEndsAt && now < org.trialEndsAt) {
    return { ...base, state: "TRIAL", plan: null, limits: TRIAL_LIMITS, canSell: true };
  }
  return { ...base, state: "TRIAL_ENDED", plan: null, limits: NO_PLAN_LIMITS, canSell: false };
}

/** Dias (arredondados para cima) até uma data; 0 se já passou. */
export function daysUntil(date: Date, now: Date): number {
  return Math.max(0, Math.ceil((date.getTime() - now.getTime()) / 86400_000));
}
