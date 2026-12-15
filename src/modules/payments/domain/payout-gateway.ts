import type { Money } from "@/shared/domain/money";

/**
 * Porta para o provider bancário que executa os levantamentos (ADR-0016).
 * Só existe o adaptador simulado: levantamentos reais exigem contrato, documentação oficial,
 * credenciais e autorização explícita.
 */
export interface PayoutInput {
  payoutId: string;
  /** Enviada ao provider: repetir o pedido nunca transfere duas vezes. */
  idempotencyKey: string;
  amount: Money;
  holderName: string;
  ibanMasked: string;
}

export interface PayoutResult {
  providerReference: string | null;
  status: "SUCCEEDED" | "PENDING" | "FAILED";
  failureReason?: string;
}

export interface PayoutGateway {
  readonly name: string;
  send(input: PayoutInput): Promise<PayoutResult>;
}
