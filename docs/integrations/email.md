# Integração de email

## Estado atual
Só existe o adaptador **simulado** (`src/modules/notifications/infrastructure/mock-email-gateway.ts`). Nenhum fornecedor de email foi contratado, configurado ou contactado. Ver ADR-0018.

- `EMAIL_MODE=mock` (por omissão): nada sai do servidor; as mensagens ficam na caixa de correio da plataforma (`/admin/emails`).
- `EMAIL_MODE=live`: ainda sem adaptador. `getEmailGateway()` recusa com `INTEGRATION_DISABLED` e a fila fica por enviar (alerta `VNEmailsOverdue`).

## Contrato do adaptador (`EmailGateway`)

```ts
interface EmailGateway {
  readonly name: string;
  readonly simulated: boolean;
  // SENT: aceite (providerMessageId único). REJECTED: recusa definitiva. Exceção: falha temporária.
  send(email: { idempotencyKey: string; to: string; subject: string; text: string; html: string }): Promise<SendResult>;
}
```

## O que um fornecedor real exige
1. Escolha do titular (ex.: Postmark, Amazon SES, Resend, Mailgun) e contrato, com a documentação oficial à mão.
2. Domínio de envio verificado: SPF, DKIM e DMARC (alteração de DNS, que exige autorização explícita).
3. Credenciais guardadas só no `.env` do servidor, nunca no repositório.
4. Idempotência: enviar `idempotencyKey` se o fornecedor a suportar. Se não suportar, aceitar a entrega pelo menos uma vez, já documentada.
5. Classificar os erros: endereço inválido ou suprimido → `REJECTED`; rede, limite de envio ou 5xx → exceção (nova tentativa).
6. Webhooks de devoluções e queixas (bounces e complaints), assinados, para suprimir endereços. Fica por desenhar.
7. Remetente (`EMAIL_FROM`) num domínio do titular, nunca inventado.

Até lá, nenhum email real é enviado.
