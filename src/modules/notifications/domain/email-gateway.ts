import type { EmailContent } from "./templates";

/**
 * Porta para o fornecedor de email (ADR-0018). Só existe o adaptador simulado; um fornecedor real
 * (escolhido pelo titular, com documentação oficial, domínio verificado e credenciais) implementa
 * esta interface sem mudar o resto.
 *
 * - `SENT`: aceite pelo fornecedor (`providerMessageId` único).
 * - `REJECTED`: recusa definitiva (endereço inválido, bloqueado): não se tenta de novo.
 * - Exceção: falha temporária (rede, limite do fornecedor): tenta-se de novo mais tarde, com a
 *   mesma `idempotencyKey` (o id da mensagem) para o fornecedor descartar duplicados.
 */
export interface OutgoingEmail extends EmailContent {
  idempotencyKey: string;
  to: string;
}

export type SendResult = { status: "SENT"; providerMessageId: string } | { status: "REJECTED"; reason: string };

export interface EmailGateway {
  readonly name: string;
  readonly simulated: boolean;
  send(email: OutgoingEmail): Promise<SendResult>;
}
