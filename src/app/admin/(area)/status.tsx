import type { OrganizationStatus } from "@prisma/client";
import type { Entitlement } from "@/modules/subscriptions/domain/plans";
import { planName } from "@/modules/subscriptions/domain/plans";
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
      if (ent.plan === "ENTERPRISE") {
        return <StatusPill tone="success">Enterprise{ent.periodEndsAt ? ` até ${shortDate.format(new Date(ent.periodEndsAt.getTime() - 60_000))}` : ""}</StatusPill>;
      }
      return <StatusPill tone="success">{ent.plan ? planName(ent.plan) : "Ativo"}</StatusPill>;
    case "PAST_DUE":
      if (ent.plan === "ENTERPRISE") return <StatusPill tone="warning">Enterprise · contrato expirado</StatusPill>;
      return <StatusPill tone="warning">{ent.plan ? planName(ent.plan) : "Plano"} · pagamento em atraso</StatusPill>;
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
  "platform.enterprise_assigned": "Enterprise atribuído",
  "platform.enterprise_updated": "Contrato Enterprise alterado",
  "platform.enterprise_ended": "Contrato Enterprise terminado",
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
