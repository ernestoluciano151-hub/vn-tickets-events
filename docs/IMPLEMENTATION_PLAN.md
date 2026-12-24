# Plano de implementação

Estados: `done` · `in progress` · `todo` · `blocked` (bloqueado por decisão/credencial externa).
Atualizado: 2026-12-15.

## Fase 0 — Fundações

| Item | Estado | Notas |
|---|---|---|
| Auditoria e referências | done | `PROJECT_AUDIT.md` |
| Docker Compose (PostgreSQL 16, Redis 7) | done | Portas só em 127.0.0.1; Redis `noeviction` + AOF |
| Geração de `.env` com segredos aleatórios | done | `npm run setup:env` — recusa sobrescrever, nunca imprime |
| Prisma schema + migrações + constraints SQL | done | CHECK, índices únicos parciais, trigger append-only no ledger |
| Logger JSON com redação de segredos | done | |
| Lint, typecheck, testes (Vitest unit + integração) | done | 304 testes |
| Dockerfile (standalone + worker + migrate) | done | Build local verificado; não implantado |
| Nginx (modelo) | done | `deploy/nginx/` — no host ou em contentor atrás de outro proxy (ADR-0024) |
| Backup / restauro | done | `scripts/backup.sh`, `scripts/restore.sh` — drill testado em base temporária |
| CI (GitHub Actions) | done | ADR-0010: lint, tipos, testes, migrations, build e imagem Docker em cada PR; sem segredos |

## Fase 1 — Fatia vertical (prioridade do prompt mestre)

| Item | Estado | Notas |
|---|---|---|
| Registo de organizador + organização (TRIAL 30 dias) | done | Argon2id, password ≥ 12 |
| Sessões (token opaco, hash em BD, idle 12h, absoluto 7d) | done | ADR-0002 |
| RBAC por organização | done | ORGANIZER, GATE_CHIEF, GATE_OPERATOR, FINANCE_OFFICER, PARTNER |
| Isolamento multi-tenant provado por testes | done | Org A não lê/altera dados da Org B |
| Criar evento, lotes, portarias, publicar | done | Capacidade validada com lock |
| Bilheteira pública + checkout com reserva | done | Sem overselling (teste com 40 pedidos concorrentes) |
| Pagamento `mock` com webhook assinado e idempotente | done | ADR-0004 |
| Emissão de bilhetes com QR assinado (Ed25519) | done | Só o hash do token é guardado |
| Página de pedido com acesso por token HMAC | done | Cookie HttpOnly por pedido ou link privado `?k=` |
| Terminal de check-in (manual / leitor / câmara) | done | 1 entrada aceite em 50 leituras concorrentes; reenvios idempotentes por `scanId` |
| Dashboard do evento (vendas, entradas, latência p50/p95) | done | Tempo real por SSE (ADR-0008) |
| Lista de participantes com pesquisa | done | |
| Ledger append-only (venda) | done | Trigger impede UPDATE/DELETE |
| Worker da outbox → Redis Pub/Sub | done | At-least-once; libertação de reservas expiradas |

## Fase 2 — Operação de eventos

| Item | Estado | Notas |
|---|---|---|
| Gestão de equipa de portaria (convites, papéis) | done | ADR-0007 e ADR-0019 — convites de uso único por email (simulado), link e QR Code, reenvio, funções, portaria atribuída imposta no servidor, suspensão, remoção, terminar sessões |
| Emparelhamento de terminais | done | ADR-0009 — credencial por dispositivo (hash), validade até ao fim do evento, revogação em Equipa & Permissões |
| PIN de turno (troca rápida de operador no mesmo terminal) | done | ADR-0013 — terminal partilhado `/portaria` com a credencial do dispositivo; PIN de 6 dígitos por operador e evento, gerado no servidor e mostrado uma vez, guardado como HMAC com chave fora da BD; bloqueio às 5 tentativas, rate limit por terminal, rotação e revogação; leituras atribuídas ao operador de turno. Trocar de operador exige rede |
| Super-admin da plataforma (área separada) | done | ADR-0011 — `/admin` com 2FA obrigatória e reconfirmação a cada 60 min; organizações (suspender, reativar, prolongar período experimental, atribuir/alterar/terminar contrato Enterprise — ADR-0020) com motivo auditado; auditoria; sem acesso a dados pessoais dos tenants; atribuição só por CLI (`npm run admin:super`) |
| 2FA (TOTP) para organizadores e super-admin | done | ADR-0011 — RFC 6238, segredo cifrado (AES-256-GCM), anti-reutilização, 10 códigos de recuperação, login em dois passos (também nos convites), página `/conta/seguranca` com sessões ativas. Política "2FA obrigatória por organização" e passkeys ficam para depois |
| Recuperação de password | done (simulado) | ADR-0018 — link de uso único (60 min, token derivado por HMAC, não guardado), termina as sessões, mantém a 2FA; entrega real requer fornecedor de email aprovado |
| Envio de bilhetes por email | done (simulado) | ADR-0018 — fila na BD na transação do pagamento, envio pelo worker com novas tentativas; também reembolsos, fim do experimental, renovação recusada, fim do contrato Enterprise (ADR-0021) e levantamentos. Caixa de correio da plataforma em `/admin/emails`; entrega real requer fornecedor aprovado (`docs/integrations/email.md`) |
| Check-in offline (PWA, lista local, sync) | done | ADR-0009 — decisão provisória por hash do QR, fila em IndexedDB, sincronização idempotente, conflitos visíveis no dashboard; service worker só em `/app/checkin`. Verificado em Chromium com rede desligada (build de produção) |
| Tempo real por SSE | done | ADR-0008 — sinais via outbox → Redis → SSE; fallback para polling |
| Cupões de desconto | done | ADR-0012 — por evento, percentagem ou valor fixo, lotes abrangidos, limite garantido sob concorrência (reserva no checkout, libertação ao expirar/cancelar), validade, ativar/desativar, auditoria; página `/app/eventos/:id/cupoes`. Sem cupões de 100% nem cumulação |

## Fase 3 — Financeiro e pagamentos reais

| Item | Estado | Notas |
|---|---|---|
| Reembolsos (fluxo completo) | done | ADR-0014 — por bilhete, com o desconto do cupão repartido (soma exata ao total pago); pedido do comprador até ao início do evento, decisão pela equipa (`finance.refund`) ou reembolso direto; bilhetes anulados e lugares devolvidos na aprovação; estorno no ledger só com confirmação do provider (webhook `refund.*`); idempotente, trigger que impede devolver mais do que o pago; painel `/app/reembolsos`. Só em modo simulado: reembolsos reais continuam bloqueados |
| Carteira / pedidos de levantamento | done | ADR-0016 — saldo por moeda derivado do ledger; receita retida até 7 dias depois do fim do evento (cancelados retidos); conta de destino só com IBAN mascarado, mudada só pelo organizador, com bloqueio de 24 h; pedido pelo organizador ou responsável financeiro (um em aberto por moeda, idempotente, trigger contra saldo do ledger); aprovação ou recusa pela plataforma em `/admin/levantamentos`; transferência confirmada lançada no ledger (`PAYOUT`). Só em modo simulado: transferências reais bloqueadas |
| Multicaixa Express / referência (AO) | blocked | Requer contrato, documentação oficial e credenciais sandbox |
| MB WAY / Multibanco / cartão (PT) | blocked | Idem — ver `SERVICE_LANDSCAPE.md` |
| Faturação certificada (AGT / AT) | blocked | Requer software/fornecedor certificado; **não** declarar conformidade |
| Subscrições SaaS (planos) | done | ADR-0017 — Starter e Business Pro (mensal/anual = 10 mensalidades); Enterprise por contrato, atribuído pela plataforma (ADR-0020: limites próprios, sem cobrança na aplicação, 7 dias de tolerância no fim; ADR-0021: avisos por email a 30, 7 e 1 dia e na tolerância, lista "Contratos a terminar" na plataforma), catálogo no código; sem plano em vigor (experimental terminado, subscrição terminada, suspensão) o checkout e a publicação fecham e o evento sai da listagem, mas check-in, reembolsos e levantamentos continuam; limites no servidor (eventos publicados em simultâneo, equipa de portaria); subscrever durante o experimental não o encurta; subida imediata com rateio, descida/ciclo na renovação, cancelamento no fim do período; renovação pelo worker com 7 dias de tolerância. Cobrança só simulada; cobranças não são faturas (VN INVOICE). Preços em kwanzas provisórios |

## Fase 4 — Produção

| Item | Estado | Notas |
|---|---|---|
| Ensaio do deploy (local) | done | ADR-0022 — do zero, com HTTPS, atualização, regresso e versão partida; `scripts/deploy.sh`, imagens por versão, `.env` de produção sem Node no servidor |
| Limites de pedidos para IP partilhados | done | ADR-0023 — sessão de compra anónima, teto por IP folgado, reservas por pagar limitadas por sessão, email e IP, cupões por códigos errados; zona `vn_public` no Nginx |
| Instalação em servidor partilhado | done (ensaiada) | ADR-0024 — atrás do Caddy do VN INVOICE e da Cloudflare, com Nginx em contentor e tetos de recursos; por aplicar no servidor |
| Provisionamento VPS, DNS, TLS | blocked | VPS Contabo e endereço `tickets.vninvoice.co.ao` escolhidos; requer autorização explícita para o acesso e as alterações |
| Monitorização / alertas / logs centralizados | done | ADR-0015 — readiness com PostgreSQL (503), Redis, heartbeat do worker e atraso da outbox (degradado, 200), detalhe só com `MONITORING_TOKEN`; métricas Prometheus em `/api/internal/metrics` (token; Nginx bloqueia `/api/internal/`), código próprio sem dependências: HTTP por rota/estado, latência do check-in, outbox, webhooks, reembolsos, reservas, autenticação, rate limiting, worker, processo; logs JSON com `requestId` do Nginx → app → outbox → worker; alertas com limiares documentados em `deploy/monitoring/` (Prometheus, Alertmanager sem canais externos, node-exporter, métrica de backup). Configuração não aplicada num servidor; escolha de agregador de logs e canal de alertas fica para o titular |
| Teste de carga realista (k6) na VPS alvo | todo | Script pronto e ensaiado (`deploy/load/`, ADR-0022); medições locais não são representativas |
| Backups off-site cifrados + drill periódico | todo | Cifra com `age` e restauro ensaiados (ADR-0022); falta o destino off-site e a rotina no servidor |
