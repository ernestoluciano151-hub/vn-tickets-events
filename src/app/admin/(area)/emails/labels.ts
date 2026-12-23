import type { EmailStatus, EmailTemplate } from "@prisma/client";

export const EMAIL_TEMPLATE_LABEL: Record<EmailTemplate, string> = {
  PASSWORD_RESET: "Recuperação de password",
  PASSWORD_CHANGED: "Password alterada",
  ORDER_TICKETS: "Bilhetes do pedido",
  REFUND_SUCCEEDED: "Reembolso concluído",
  REFUND_REJECTED: "Reembolso recusado",
  TRIAL_ENDING: "Fim do experimental",
  SUBSCRIPTION_RENEWAL_FAILED: "Renovação recusada",
  SUBSCRIPTION_ENDED: "Subscrição terminada",
  PAYOUT_PAID: "Levantamento pago",
  PAYOUT_REJECTED: "Levantamento recusado",
  TEAM_INVITATION: "Convite para a equipa",
  ENTERPRISE_CONTRACT_ENDING: "Contrato Enterprise a terminar",
};

export const EMAIL_STATUS_LABEL: Record<EmailStatus, { label: string; tone: "warning" | "success" | "danger" }> = {
  PENDING: { label: "Por enviar", tone: "warning" },
  SENT: { label: "Enviado", tone: "success" },
  FAILED: { label: "Falhou", tone: "danger" },
};
