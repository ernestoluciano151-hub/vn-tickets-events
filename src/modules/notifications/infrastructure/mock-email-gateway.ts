import type { EmailGateway, OutgoingEmail, SendResult } from "../domain/email-gateway";

/**
 * Envio simulado: nada sai do servidor. A mensagem fica na caixa de correio da plataforma
 * (`/admin/emails`), onde o conteúdo é gerado de novo para leitura. Endereços `.invalid`
 * (RFC 2606) simulam uma recusa definitiva do fornecedor.
 */
export class MockEmailGateway implements EmailGateway {
  readonly name = "mock";
  readonly simulated = true;

  async send(email: OutgoingEmail): Promise<SendResult> {
    if (email.to.endsWith(".invalid")) return { status: "REJECTED", reason: "Endereço recusado pelo fornecedor (simulado)." };
    return { status: "SENT", providerMessageId: `mock_email_${email.idempotencyKey}` };
  }
}
