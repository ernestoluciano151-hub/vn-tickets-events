# ADR-0004 — Checkout, pagamentos e acesso a pedidos

**Estado:** aceite · **Data:** 2026-11-24

## Decisão

### Checkout
- Reserva de stock na criação do pedido (`PENDING_PAYMENT`, expira em `CHECKOUT_RESERVATION_MINUTES`, 15 por omissão). Preços e nomes são copiados para `order_items` (snapshot).
- `idempotencyKey` único por submissão: repetir o mesmo formulário devolve o mesmo pedido.
- Reservas expiradas são libertadas pelo worker (transição condicional `PENDING_PAYMENT → EXPIRED`).

### Pagamentos
- Interface `PaymentGateway` com adaptadores por fornecedor; registo escolhe por `PAYMENTS_MODE`:
  - `mock` (omissão) — gateway simulado local, webhooks assinados HMAC-SHA256.
  - `sandbox` — reservado para adaptadores reais em modo de teste (nenhum implementado).
  - `live` — **bloqueado** a menos que `PAYMENTS_LIVE_APPROVED=true`; a app recusa arrancar caso contrário.
- **Nunca** marcar como pago a partir do redirect do browser. Só o webhook verificado altera o estado.
- Webhooks: assinatura `t=<ts>,v1=<hmac>` com tolerância de 300 s; deduplicação por `(provider, externalEventId)`; `SELECT ... FOR UPDATE` no pagamento; comparação de valor e moeda.
- Pagamento confirmado após expiração da reserva: tenta-se recuperar stock; se não houver, o pedido vai para `PAYMENT_REVIEW` (reembolso manual) em vez de emitir bilhetes acima da capacidade.
- Índice único parcial: no máximo um pagamento `SUCCEEDED` por pedido. Ledger com entrada `SALE` idempotente.

### Acesso ao pedido (comprador sem conta)
- Token de acesso = `HMAC(ORDER_ACCESS_SECRET, orderId)` — nada guardado em BD; rodar o segredo invalida todos os links.
- Entregue como cookie `HttpOnly` `vn_order_<código>` (`Path=/`, `SameSite=Lax`, 30 dias) e como link privado `?k=`.
- **Nota:** o cookie tinha inicialmente `Path=/pedido/<código>`. O redirect de uma server action renderiza o destino dentro do mesmo POST (ex.: `/pagamento-simulado/...`), cujo pedido não transporta cookies com esse path — a página respondia 404 após o pagamento. Corrigido para `Path=/` (o nome continua específico do pedido).

## Consequências
+ Integração de gateways reais isolada num adaptador; o resto do fluxo já está testado.
− Link privado `?k=` dá acesso a quem o tiver (como um bilhete em papel); a página avisa para não partilhar.
