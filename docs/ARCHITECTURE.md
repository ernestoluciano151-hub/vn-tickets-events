# Arquitetura

## Visão geral

**Monólito modular** em Next.js 16 (App Router), uma base de dados PostgreSQL 16 e Redis 7 auxiliar, atrás de Nginx numa VPS. Um processo web e um worker (outbox). Escala vertical primeiro; os módulos têm fronteiras claras para permitir extração futura se for justificada por dados.

```
 Browser ──HTTPS──▶ Nginx ──▶ Next.js (app)  ──▶ PostgreSQL (fonte de verdade)
                              │   ▲                  ▲
                              │   └── Redis ◀────────┤ (rate limit, Pub/Sub)
 Gateway ──webhook assinado──▶│                      │
                              └─ outbox_events ──▶ Worker ──▶ Redis Pub/Sub
```

## Módulos (`src/modules`)

| Módulo | Responsabilidade |
|---|---|
| `identity` | Utilizadores, organizações, equipa (convites, funções, portaria atribuída, suspensão), sessões, Argon2id. |
| `events` | Eventos, lotes de bilhetes, portarias; publicação; bilheteira pública. |
| `ticketing` | Checkout, reservas de stock, preços, emissão de bilhetes, tokens QR, acesso ao pedido. |
| `payments` | Interface `PaymentGateway`, adaptador `mock`, registo, webhooks, confirmação de pagamento, ledger. |
| `checkin` | Validação de bilhetes (online e offline provisória), terminais emparelhados, sincronização, logs de leitura, métricas do evento, participantes. |

Cada módulo tem `domain/` (regras puras, sem I/O), `application/` (casos de uso, transações) e `infrastructure/` (adaptadores). Código partilhado em `src/shared/` (dinheiro, erros, tempo, validação, BD, Redis, logger, crypto, UI).

## Princípios e invariantes

- **Dinheiro:** `BigInt` em unidades mínimas + moeda ISO 4217 (`EUR`, `AOA`). Sem `float`. Formatação via `Intl`.
- **Multi-tenancy:** todas as queries de backoffice filtram por `organizationId` do contexto de sessão (servidor). IDs vindos do cliente nunca dão acesso sem esse filtro. Testes provam o isolamento.
- **Autorização:** `requireAuth(permission)` em páginas/ações; `assertCan` nos casos de uso. Papéis em `identity/domain/permissions.ts`.
- **2FA e plataforma:** TOTP com segredo cifrado (`MFA_ENCRYPTION_KEY`) e login em dois passos (desafio sem sessão). A área `/admin` (módulo `platform`) exige super-admin + 2FA + verificação na sessão há < 60 min, relidos da BD em cada ação; não acede a dados pessoais dos tenants (ADR-0011).
- **Stock:** reserva por `UPDATE ... WHERE quantity_sold + quantity_reserved + q <= quantity_total`, com `CHECK` na tabela. Sem locks de aplicação.
- **Cupões:** a utilização é reservada no checkout com `UPDATE ... WHERE times_redeemed < max_redemptions` na mesma transação dos lugares e libertada com eles; o desconto fica congelado no pedido (`coupon_id`, `coupon_code`, `discount_minor`) (ADR-0012).
- **Check-in:** `UPDATE tickets SET status='CHECKED_IN' WHERE id=$1 AND status='VALID'` + índice único parcial (um `ACCEPTED` por bilhete). Todas as tentativas ficam em `checkin_logs`. Redis **não** participa na decisão (ADR-0003).
- **Check-in offline:** o terminal decide **provisoriamente** com uma lista local (hashes dos QR, sem emails) e sincroniza depois; o servidor reaplica a mesma transição e regista `local_result` vs `result`, marcando conflitos. Idempotência por `(organization_id, client_scan_id)` (ADR-0009).
- **PIN de turno:** o terminal partilhado (`/portaria`) usa a credencial do dispositivo; o operador abre turno com um PIN de 6 dígitos guardado como HMAC (subchave da `MFA_ENCRYPTION_KEY`), bloqueado às 5 tentativas por `UPDATE … RETURNING` atómico. `device_shifts` guarda o histórico de turnos e as leituras (online e offline) ficam com o operador de turno (ADR-0013).
- **Reembolsos:** por bilhete, com o desconto repartido de forma determinística (soma exata ao total). A aprovação anula os bilhetes (`UPDATE … WHERE status = 'VALID'`) e devolve os lugares na mesma transação; o pedido ao provider vai fora da transação com chave de idempotência; o estorno entra no ledger só quando o provider confirma. Um trigger impede reembolsos acima do pago (ADR-0014).
- **Carteira e levantamentos:** o saldo é derivado do ledger por moeda (sem coluna de saldo). A receita de cada evento fica retida até 7 dias depois do fim. A organização pede; a plataforma (super-admin com 2FA recente) aprova; a transferência vai fora da transação com chave de idempotência e só a confirmada entra no ledger (`PAYOUT`). Um trigger impede levantamentos acima do saldo; o IBAN só é guardado mascarado (ADR-0016).
- **Subscrições SaaS:** o estado do plano é calculado (organização + subscrição + hora), não guardado, por isso não depende do worker. Sem plano em vigor, o checkout e a publicação fecham; check-in, reembolsos e levantamentos nunca dependem do plano. Os limites são verificados com a organização bloqueada. A cobrança vai fora da transação com chave de idempotência (uma por confirmar por organização); o worker renova, com 7 dias de tolerância (ADR-0017).
- **Emails transacionais:** `email_messages` é a fila, escrita na transação do facto de negócio (`dedupe_key` única); guarda identificadores e não corpos nem tokens — o conteúdo e os links são gerados no envio. O worker envia com `SKIP LOCKED`, fora de transações, com novas tentativas; só existe o envio simulado, visível em `/admin/emails` (ADR-0018). Os convites da equipa também seguem por email, com o token derivado do id por HMAC (ADR-0019).
- **Pagamentos:** o estado "pago" só muda por webhook verificado (assinatura + janela temporal + deduplicação por `(provider, externalEventId)`), nunca pelo redirect do browser. Valor e moeda são comparados com o pedido; divergências → `PAYMENT_REVIEW`.
- **Ledger:** append-only (trigger SQL bloqueia `UPDATE`/`DELETE`), chave única `(type, referenceType, referenceId)` para idempotência.
- **Outbox:** factos de negócio e eventos de domínio na mesma transação; o worker publica no Redis (at-least-once).
- **QR:** `VN1.<payload>.<assinatura Ed25519>`; guarda-se apenas `sha256` do token; `qrVersion` permite revogar/rodar. Compatível com validação offline futura (chave pública no dispositivo).
- **Auditoria:** `audit_logs` para ações sensíveis (login, criação de evento, publicação, pagamentos).

## Segurança HTTP

CSP com nonce por pedido (`src/proxy.ts`), HSTS em produção, `X-Frame-Options: DENY`, `Referrer-Policy`, `Permissions-Policy` (câmara só em `self`). Cookies `HttpOnly`, `SameSite=Lax`, `Secure` em produção (`__Host-` para a sessão). Rate limiting em Redis com fallback em memória. Ver ADR-0005.

**Limites da compra (ADR-0023):** apertados por sessão de compra (cookie anónimo assinado, emitido em `/e/…`) e por email; por IP há só um teto folgado, porque os operadores móveis põem muitos compradores atrás do mesmo endereço. A retenção de lugares é travada na BD, contando as reservas por pagar por sessão, por email e por IP dentro da transação do checkout (`hold-quota.ts`).

## Dados (principais tabelas)

`organizations`, `users`, `memberships`, `sessions`, `events`, `ticket_batches`, `orders`, `order_items`, `payments`, `tickets`, `gates`, `devices`, `checkin_logs`, `refunds`, `ledger_entries`, `payout_requests`, `discount_coupons`, `webhook_events`, `audit_logs`, `outbox_events`. Esquema em `prisma/schema.prisma`; constraints adicionais na migração inicial.

## Processos

- **app** — `node server.js` (Next standalone), porta 3000 em 127.0.0.1.
- **worker** — `node scripts/dist/outbox-worker.cjs`; uma única instância (ADR-0006).
- **Tempo real** — o worker publica sinais no Redis; a app mantém uma subscrição partilhada por processo e serve SSE em `/api/realtime/events/:eventId` (só tópicos, nunca dados; ADR-0008).
- **migrate** — `prisma migrate deploy`, one-shot antes de cada deploy.

## Observabilidade

- **Health:** `/api/health/live` (processo) e `/api/health/ready` (PostgreSQL obrigatório → 503; Redis, heartbeat do worker e atraso da outbox → `degraded`). Detalhe só com `MONITORING_TOKEN`.
- **Métricas:** `/api/internal/metrics` (formato Prometheus, Bearer token, bloqueado no Nginx). Registo em memória partilhado por `globalThis` (`src/shared/infrastructure/metrics.ts`) + estado lido no momento da recolha (outbox, webhooks, reembolsos, reservas, worker).
- **Logs:** JSON por linha com `service` e `requestId`. O `apiHandler` abre um contexto `AsyncLocalStorage`; o ID vem do Nginx (`X-Request-Id`), passa para `outbox_events.payload._requestId` e volta aos logs do worker. O worker reporta heartbeat e contadores no Redis.
- **Alertas:** regras Prometheus em `deploy/monitoring/` (ADR-0015).

## Decisões

Ver `docs/decisions/` (ADR-0001 a ADR-0023).
