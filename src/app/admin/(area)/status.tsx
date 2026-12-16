import type { OrganizationStatus } from "@prisma/client";
import type { Entitlement } from "@/modules/subscriptions/domain/plans";
import { PLANS } from "@/modules/subscriptions/domain/plans";
import { StatusPill } from "@/shared/ui/primitives";

export const STATUS_LABEL: Record<OrganizationStatus, string> = {
  TRIAL: "Período experimental",
  ACTIVE: "Ativa",
  SUSPENDED: "Suspensa",
};

export function OrgStatusPill({ status }: { status: OrganizationStatus }) {
  const tone = status === "ACTIVE" ? "success" : status === "SUSPENDED" ? "danger" : "brand";
  return <StatusPill tone={tone}>{STATUS_LABEL[status]}</StatusPill>;
}

const shortDate = new Intl.DateTimeFormat("pt-PT", { dateStyle: "short" });

/** Plano em vigor (ADR-0017): decide se a organização vende. */
export function PlanPill({ ent }: { ent: Entitlement | undefined }) {
  if (!ent) return <span className="text-muted">—</span>;
  switch (ent.state) {
    case "TRIAL":
      return <StatusPill tone="brand">Experimental{ent.trialEndsAt ? ` até ${shortDate.format(ent.trialEndsAt)}` : ""}</StatusPill>;
    case "ACTIVE":
      return <StatusPill tone="success">{ent.plan ? PLANS[ent.plan].name : "Ativo"}</StatusPill>;
    case "PAST_DUE":
      return <StatusPill tone="warning">{ent.plan ? PLANS[ent.plan].name : "Plano"} · pagamento em atraso</StatusPill>;
    case "SUSPENDED":
      return <StatusPill tone="danger">Vendas fechadas</StatusPill>;
    default:
      return <StatusPill tone="danger">Sem plano · vendas fechadas</StatusPill>;
  }
}

export const AUDIT_LABELS: Record<string, string> = {
  "platform.organization_suspended": "Organização suspensa",
  "platform.organization_reactivated": "Organização reativada",
  "platform.trial_extended": "Período experimental prolongado",
  "platform.super_admin_granted": "Super-admin atribuído",
  "platform.super_admin_revoked": "Super-admin retirado",
  "auth.login": "Início de sessão",
  "auth.login_failed": "Início de sessão falhado",
  "auth.mfa_enabled": "2FA ativada",
  "auth.mfa_disabled": "2FA desativada",
  "auth.mfa_failed": "Código 2FA inválido",
  "auth.mfa_recovery_used": "Código de recuperação usado",
  "auth.mfa_recovery_regenerated": "Códigos de recuperação regenerados",
  "auth.step_up": "Identidade confirmada (plataforma)",
  "auth.sessions_revoked": "Outras sessões terminadas",
  "auth.password_reset_requested": "Recuperação de password pedida",
  "auth.password_reset": "Password redefinida por email",
  "platform.email_viewed": "Conteúdo de email consultado",
  "platform.email_retried": "Email reenviado",
};
