/**
 * RBAC: permissões explícitas por ação/recurso. Os papéis de organização nunca incluem
 * capacidades de plataforma — SUPER_ADMIN é um atributo separado do utilizador.
 */

export const ORG_ROLES = ["ORGANIZER", "GATE_CHIEF", "GATE_OPERATOR", "FINANCE_OFFICER", "PARTNER"] as const;
export type OrgRole = (typeof ORG_ROLES)[number];

export const PERMISSIONS = [
  "dashboard.read",
  "event.read",
  "event.write",
  "batch.write",
  "order.read",
  "attendee.read",
  "gate.manage",
  "checkin.perform",
  "checkin.read",
  "finance.read",
  "finance.refund",
  "finance.payout",
  // Mudar a conta bancária de destino dos levantamentos: só o organizador (ADR-0016).
  "finance.payout_account",
  "member.manage",
  // Escolher, mudar e cancelar o plano SaaS: só o organizador (ADR-0017).
  "subscription.manage",
] as const;
export type Permission = (typeof PERMISSIONS)[number];

const ROLE_PERMISSIONS: Record<OrgRole, readonly Permission[]> = {
  ORGANIZER: PERMISSIONS,
  GATE_CHIEF: ["dashboard.read", "event.read", "attendee.read", "gate.manage", "checkin.perform", "checkin.read"],
  GATE_OPERATOR: ["event.read", "checkin.perform"],
  FINANCE_OFFICER: ["dashboard.read", "event.read", "order.read", "finance.read", "finance.refund", "finance.payout"],
  PARTNER: ["event.read"],
};

export function permissionsFor(role: OrgRole): ReadonlySet<Permission> {
  return new Set(ROLE_PERMISSIONS[role]);
}

export function roleHasPermission(role: OrgRole, permission: Permission): boolean {
  return ROLE_PERMISSIONS[role].includes(permission);
}

export const ROLE_LABELS: Record<OrgRole, string> = {
  ORGANIZER: "Organizador",
  GATE_CHIEF: "Chefe de Portaria",
  GATE_OPERATOR: "Operador de Portaria",
  FINANCE_OFFICER: "Responsável Financeiro",
  PARTNER: "Parceiro",
};

export const ROLE_DESCRIPTIONS: Record<OrgRole, string> = {
  ORGANIZER: "Acesso total: eventos, vendas, equipa e finanças.",
  GATE_CHIEF: "Supervisiona portarias: check-in, participantes e métricas do evento.",
  GATE_OPERATOR: "Apenas validação de bilhetes no terminal de check-in.",
  FINANCE_OFFICER: "Pedidos, receitas, reembolsos e levantamentos.",
  PARTNER: "Consulta de eventos (parceiros e patrocinadores).",
};

/** Papéis que podem ser limitados a uma portaria específica. */
export const GATE_SCOPED_ROLES: readonly OrgRole[] = ["GATE_CHIEF", "GATE_OPERATOR"];
