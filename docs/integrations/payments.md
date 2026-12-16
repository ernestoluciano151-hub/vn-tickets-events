# Integração de pagamentos

## Estado atual
Apenas o adaptador **`MOCK`** está implementado (`src/modules/payments/infrastructure/mock-gateway.ts`). Nenhum gateway real foi contratado, configurado ou contactado. Ver ADR-0004.

## Contrato do adaptador (`PaymentGateway`)

```ts
interface PaymentGateway {
  readonly provider: PaymentProvider;
  createCheckout(input: CreateCheckoutInput): Promise<{ providerReference: string; redirectUrl: string }>;
  verifyWebhook(rawBody: string, headers: Headers, now?: Date): VerifiedWebhookEvent; // lança WebhookVerificationError
}
```

`VerifiedWebhookEvent` normaliza: `eventId`, `type` (`payment.succeeded` | `payment.failed`), `providerReference`, `amountMinor`, `currency`, `failureReason?`. Definição em `src/modules/payments/domain/gateway.ts`.

## Fluxo

1. `startCheckout` cria o pedido (`PENDING_PAYMENT`) e o `Payment` (`PENDING`), chama `createCheckout`.
2. O comprador é enviado para `redirectUrl` (no mock: `/pagamento-simulado/<paymentId>`).
3. O fornecedor envia o webhook para `POST /api/webhooks/payments/<provider>`.
4. `processPaymentWebhook` verifica a assinatura, deduplica em `webhook_events`, e `applyPaymentEvent` aplica a transição numa transação (`FOR UPDATE`).
5. Em sucesso: pedido `PAID`, stock reservado → vendido, bilhetes emitidos, entrada `SALE` no ledger, auditoria, evento `order.paid` na outbox.

## Webhook simulado (mock)

- Cabeçalho `x-mock-signature: t=<unix>,v1=<hex HMAC-SHA256(secret, "<t>.<body>")>`.
- Segredo: `MOCK_PAYMENT_WEBHOOK_SECRET` (`.env`).
- Tolerância de relógio: 300 s. Assinaturas inválidas → 400 e registo, sem efeitos.

## Adicionar um fornecedor real (checklist)

1. Obter **documentação oficial** e credenciais **sandbox** do fornecedor (decisão e contrato do cliente).
2. Implementar `infrastructure/<fornecedor>-gateway.ts` com verificação de assinatura conforme a documentação — **não** inferir formatos.
3. Registar em `registry.ts` sob `PAYMENTS_MODE=sandbox`; testes de integração com payloads de exemplo oficiais.
4. Configurar URL de webhook no painel do fornecedor (ação manual do cliente).
5. Ensaiar: sucesso, falha, duplicado, fora de ordem, valor divergente, pagamento tardio.
6. Só então `PAYMENTS_MODE=live` + `PAYMENTS_LIVE_APPROVED=true`, com aprovação explícita.

## Fora de âmbito (por agora)
Pagamentos parciais, conciliação bancária automática, emissão de faturas certificadas (e notas de crédito).

## Reembolsos
O fluxo está implementado sobre a porta `PaymentGateway.refund()` e os webhooks `refund.succeeded` / `refund.failed` (ADR-0014). Só o gateway simulado o implementa. Cada adaptador real terá de:
- enviar a chave de idempotência do reembolso ao provider (se a API o suportar; caso contrário, consultar o estado antes de repetir);
- devolver `SUCCEEDED`, `PENDING` ou `FAILED` conforme a resposta documentada;
- mapear os eventos de reembolso do provider para `refund.succeeded` / `refund.failed`, com a referência devolvida no pedido.

Reembolsos reais exigem o provider contratado e autorização explícita, tal como os pagamentos.

## Levantamentos
A carteira e os levantamentos estão implementados sobre a porta `PayoutGateway.send()` (ADR-0016). Só existe o adaptador simulado (`mock_po_<id>`, confirmação imediata). Um adaptador bancário real terá de:
- receber o IBAN completo diretamente (o VN TICKETS só guarda a versão mascarada) e devolver uma referência de beneficiário;
- aceitar a chave de idempotência (id do levantamento) para que repetir nunca transfira duas vezes;
- devolver `SUCCEEDED`, `PENDING` (com referência) ou `FAILED` com motivo, e definir como confirma transferências pendentes (webhook ou consulta);
- permitir reconciliação com o extrato.

Levantamentos reais exigem o provider contratado, documentação oficial, credenciais e autorização explícita. Em `sandbox` e `live`, `getPayoutGateway()` recusa com `INTEGRATION_DISABLED`.

## Subscrições
A cobrança das subscrições usa a porta `SubscriptionBillingGateway.charge()` (ADR-0017). Só existe o adaptador simulado (`mock_sub_<chave>`, aceita no momento). Um adaptador real terá de:
- aceitar a chave de idempotência da cobrança, para que repetir nunca cobre duas vezes;
- confirmar ou recusar com motivo, e definir o fluxo para meios assíncronos (redirecionamento e webhook);
- emitir o documento fiscal através do VN INVOICE (as cobranças atuais não são faturas).

Cobranças reais exigem o provider contratado, documentação oficial, credenciais e autorização explícita. Em `sandbox` e `live`, `getSubscriptionBillingGateway()` recusa com `INTEGRATION_DISABLED`.

