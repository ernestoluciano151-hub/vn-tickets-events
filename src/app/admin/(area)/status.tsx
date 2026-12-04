import type { OrganizationStatus } from "@prisma/client";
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
};
