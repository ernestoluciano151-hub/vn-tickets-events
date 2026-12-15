# ADR-0015 — Monitorização, alertas e logs centralizados

**Estado:** aceite · **Data:** 2026-12-15 · Completa o ADR-0003 (Redis), o ADR-0006 (instância única), o ADR-0008 (SSE) e o ADR-0010 (CI).

## Contexto
Até aqui havia `GET /api/health/live`, `GET /api/health/ready` (PostgreSQL e Redis) e logs JSON com redação de segredos. Faltava saber, numa VPS em produção, se o worker da outbox está vivo, se a outbox está a escoar, quanto demora o check-in, quantos 5xx há, se os webhooks e os reembolsos falham, e se o backup correu. Também faltava seguir um pedido ponta a ponta nos logs: o `requestId` existia no `apiHandler`, mas não chegava aos logs do caso de uso, à outbox nem ao worker.

Restrições: uma única instância da app e do worker (ADR-0006); nada ligado a serviços externos sem autorização; sem migrations nesta etapa; nenhum segredo nem dado pessoal em métricas ou logs.

## Decisão

### Health checks
- **Liveness** `GET /api/health/live`: sem alterações (processo responde; sem dependências). Usado pelo healthcheck do contentor `app`.
- **Readiness** `GET /api/health/ready`:
  - PostgreSQL em baixo → `unavailable`, **503**. Sem BD a app não serve nada útil.
  - Redis em baixo, worker sem heartbeat há mais de **60 s**, ou evento mais antigo da outbox por publicar há mais de **120 s** → `degraded`, **200**. A app continua a vender e a validar bilhetes; só o tempo real e o rate limiting partilhado ficam afetados (ADR-0003). Um 503 aqui tiraria a app de serviço por causa de um problema que ela própria não resolve.
  - **Público:** só `{ "status": … }`. **Com o token de monitorização:** detalhe por verificação (tempos, idade do heartbeat do worker, eventos por publicar). Nunca versões, hosts nem mensagens de erro. O Nginx continua a restringir a rota a `127.0.0.1`.
  - A contagem da outbox é uma sonda à parte do `SELECT 1`: se for lenta, marca a outbox como "não ok" sem declarar a BD indisponível.
- **Worker:** escreve a cada 10 s um heartbeat no Redis (`vn:worker:outbox:heartbeat`, TTL 5 min) e soma contadores num hash (`vn:worker:outbox:stats`: publicados, falhas, abandonados, ciclos falhados, reservas libertadas). Escreve também um ficheiro local, lido pelo healthcheck do contentor `worker` (não depende do Redis). Com o Redis em baixo, o estado do worker fica "desconhecido"; o atraso da outbox (lido do PostgreSQL) continua a denunciar um worker parado.

### Métricas (formato Prometheus)
- Endpoint **`GET /api/internal/metrics`**, protegido por `Authorization: Bearer <MONITORING_TOKEN>` (≥ 32 caracteres, comparação em tempo constante). Sem token configurado → 404 (desligado); token em falta ou errado → 401. O Nginx devolve 404 a todo o `/api/internal/` vindo de fora; o Prometheus lê a app diretamente pela rede Docker interna.
- **Código próprio, sem dependência nova** (`src/shared/infrastructure/metrics.ts`, ~250 linhas com testes): contadores, gauges e histogramas com etiquetas, no formato de texto 0.0.4.
  - Porquê: só precisamos destes três tipos, numa instância única, e o formato de exposição é simples e estável. Evita mais uma dependência na cadeia de fornecimento e no bundle do worker, em linha com o logger, que também não tem dependências.
  - Custo: mantemos nós o formato. Se for preciso agregação entre várias instâncias, métricas por defeito mais ricas ou OpenTelemetry, trocar por `prom-client` (a API usada é equivalente e está concentrada num ficheiro).
  - O registo vive em `globalThis`: route handlers, server actions e `instrumentation.ts` são bundles distintos e têm de partilhar os mesmos valores.
  - Limite de 500 séries por métrica. Etiquetas só de conjuntos fechados (nome da rota do `apiHandler`, estado HTTP, resultado do check-in, regra de rate limiting sem identificador). Nunca IDs, emails, IPs ou tokens.
- **Métricas em memória do processo da app:**

  | Métrica | Tipo | O que mede |
  |---|---|---|
  | `vn_http_requests_total{route,method,status}` | contador | Pedidos às rotas de API (`apiHandler`) |
  | `vn_http_request_duration_seconds{route}` | histograma | Duração até à resposta (num SSE, até abrir o stream) |
  | `vn_unhandled_errors_total{route_type}` | contador | Erros não tratados em páginas, server actions e rotas (`onRequestError`) |
  | `vn_checkin_validation_duration_seconds{channel,result}` | histograma | Latência do check-in no servidor (`online` e terminal partilhado `shift`) |
  | `vn_webhooks_total{provider,outcome}` | contador | Webhooks `processed`, `duplicate`, `rejected` (assinatura) e `failed` |
  | `vn_auth_failures_total{step}` | contador | Falhas de password, de segundo fator e de reconfirmação da plataforma |
  | `vn_rate_limited_total{rule}` | contador | Pedidos recusados por rate limiting (`login:email`, `checkin:user`, …) |
  | `vn_rate_limit_memory_fallback_total` | contador | Verificações feitas em memória porque o Redis falhou |
  | `vn_reservations_released_total` | contador | Reservas libertadas pela app (no checkout) |
  | `process_resident_memory_bytes`, `process_start_time_seconds`, `nodejs_heap_used_bytes`, `nodejs_eventloop_delay_p99_seconds` | gauges | Saúde do processo |

- **Lidas no momento da recolha** (uma ida ao PostgreSQL com índices existentes, outra ao Redis, cada uma com timeout). Ficam num registo novo a cada recolha: se uma dependência falha, as suas séries desaparecem em vez de ficarem com valores antigos.

  | Métrica | O que mede |
  |---|---|
  | `vn_dependency_up{dependency}` | PostgreSQL e Redis acessíveis (1/0) |
  | `vn_outbox_pending_events`, `vn_outbox_oldest_pending_age_seconds` | Eventos por publicar e idade do mais antigo |
  | `vn_outbox_dead_events` | Eventos que esgotaram as 20 tentativas |
  | `vn_webhook_events_failed`, `vn_webhook_events_stuck` | Webhooks em `FAILED`; gravados e não processados há > 5 min |
  | `vn_refunds_failed`, `vn_refunds_stuck` | Reembolsos em `FAILED`; em `PROCESSING` há > 30 min sem confirmação |
  | `vn_reservations_overdue` | Pedidos por pagar com reserva expirada há > 5 min e ainda não libertada |
  | `vn_worker_up`, `vn_worker_last_heartbeat_timestamp_seconds`, `vn_worker_*_total` | Estado e contadores do worker (do Redis) |
  | `vn_realtime_connections` | Ligações SSE abertas |

- **Backups:** com `BACKUP_METRICS_DIR` definido, `scripts/backup.sh` escreve `vn_backup.prom` (hora e tamanho do último backup com sucesso) para o textfile collector do node-exporter. Escrita atómica, só em caso de sucesso.

### Logs
- Uma linha JSON por evento no stdout/stderr, como antes, agora com `service` (`app` ou `worker`) e, dentro de um pedido, `requestId`. A redação de segredos e emails mantém-se e passa a cobrir também o worker, que antes tinha um logger próprio sem redação.
- **Correlação ponta a ponta:**
  1. o Nginx gera `$request_id`, envia-o em `X-Request-Id` e regista-o no access log (`rid=` no formato atual, `requestId` no formato JSON alternativo `vn_json`);
  2. o `apiHandler` aceita-o (ou gera um UUID), abre um contexto `AsyncLocalStorage` e devolve-o em `x-request-id`; todos os logs feitos dentro do pedido, incluindo os dos casos de uso, levam-no sem o passar à mão;
  3. `enqueueOutbox` grava-o em `payload._requestId`; `recordAudit` usa-o quando não é indicado;
  4. o worker regista-o ao publicar (`outbox.event_published`, `outbox.publish_failed`, `outbox.event_abandoned`) e envia-o no envelope do Redis como `requestId`, fora do `payload`.
- `onRequestError` (em `src/instrumentation.ts`) regista `request.unhandled_error` com o caminho da rota (o ficheiro, não o URL, para não registar tokens de convites ou de pedidos), o tipo e o `digest`; não regista a mensagem do erro.
- **Pronto para um agregador, sem escolher fornecedor:** os contentores `app` e `worker` usam o driver `json-file` com rotação (20 MB × 5). Qualquer agregador que leia os logs do Docker (Loki/Promtail, Vector, Fluent Bit, …) consegue indexar por `requestId`, `service`, `level` e `msg`. A escolha e a ligação a um serviço externo ficam para decisão do titular.

### Alertas
Regras em `deploy/monitoring/alerts.yml` (Prometheus), `alertmanager.yml` e `compose.monitoring.yml` (Prometheus, Alertmanager e node-exporter, interfaces só em `127.0.0.1`). O Alertmanager **não envia nada para fora**: o recetor por omissão não tem canais; ligar email, SMS ou outro canal é uma decisão do titular.

| Alerta | Condição | Durante | Severidade | Porquê este limiar |
|---|---|---|---|---|
| `VNAppDown` | `up{job="vn-app"} == 0` | 2 min | critical | Uma recolha falhada pode ser um reinício; 2 min já não |
| `VNPostgresDown` | `vn_dependency_up{postgres} == 0` | 1 min | critical | Sem BD não há vendas nem check-in online |
| `VNRedisDown` | `vn_dependency_up{redis} == 0` | 5 min | warning | A app degrada sem parar (ADR-0003) |
| `VNHighServerErrorRate` | 5xx > 5% das rotas de API, com > 0,1 pedidos/s | 5 min | critical | Abaixo de 0,1/s um único erro daria 100% |
| `VNUnhandledErrors` | > 5 erros não tratados em 10 min | — | warning | Páginas e actions não entram na taxa acima |
| `VNEventLoopLag` | p99 do event loop > 500 ms | 5 min | warning | Processo saturado; ver ADR-0006 para escalar |
| `VNWorkerHeartbeatMissing` | `vn_worker_up == 0` | 2 min | critical | Heartbeat a cada 10 s; 60 s sem ele + 2 min |
| `VNOutboxStalled` | evento mais antigo > 120 s | 5 min | warning | O worker publica a cada 1 s; 2 min é anómalo |
| `VNOutboxStalledCritical` | evento mais antigo > 600 s | 5 min | critical | Tempo real parado há > 10 min |
| `VNOutboxDeadEvents` | eventos abandonados > 0 | 5 min | warning | Não voltam a sair sozinhos |
| `VNReservationsNotReleased` | reservas por libertar > 0 | 10 min | warning | O varrimento corre a cada 60 s |
| `VNCheckinLatencyHigh` | p95 do check-in > 300 ms, com tráfego | 5 min | warning | Limiar de revisão do ADR-0006 |
| `VNCheckinLatencyCritical` | p95 do check-in > 1 s, com tráfego | 5 min | critical | Filas nas portarias; considerar o modo offline |
| `VNWebhooksFailed` | webhooks em `FAILED` > 0 | 15 min | warning | Dá tempo ao provider para reenviar |
| `VNWebhooksRejected` | > 5 assinaturas inválidas em 15 min | — | warning | Segredo errado ou falsificação |
| `VNWebhooksStuck` | webhooks gravados e não processados > 0 | 10 min | warning | Processamento interrompido a meio |
| `VNRefundsFailed` | reembolsos em `FAILED` > 0 | 30 min | warning | Precisam de decisão humana |
| `VNRefundsStuck` | reembolsos parados > 0 | 15 min | warning | Provider sem confirmação há > 45 min no total |
| `VNLoginFailuresSpike` | > 50 falhas de autenticação em 15 min | — | warning | Muito acima do uso normal; ataque de credenciais |
| `VNRateLimitingSustained` | > 1 recusa/s numa regra | 10 min | warning | Abuso ou limite baixo para um evento grande |
| `VNDiskSpaceLow` / `Critical` | disco `/` < 15% / < 5% livre | 10 / 5 min | warning / critical | BD, AOF do Redis, logs e backups no mesmo disco |
| `VNBackupOverdue` | último backup com sucesso há > 26 h | 15 min | warning | Cron diário + 2 h de folga |
| `VNBackupMetricMissing` | sem métrica de backup | 26 h | warning | Backup nunca correu ou métrica mal ligada |
| `VNNodeExporterDown` | `up{job="node"} == 0` | 5 min | warning | Sem disco nem backups à vista |

Os limiares são um ponto de partida: rever depois do teste de carga na VPS e dos primeiros eventos reais.

## Verificação
- Testes unitários (`tests/unit/monitoring.test.ts`, 17): formato de exposição (escape de etiquetas, buckets cumulativos), cardinalidade das regras de rate limiting, readiness com cada dependência em baixo, token interno, `requestId` nos logs dentro e fora do contexto (também depois de `await`), `apiHandler` a reaproveitar o `X-Request-Id` e a contar o pedido. Um teste lê `alerts.yml` e falha se uma regra usar uma métrica que a app, o backup ou o node-exporter não exponham.
- Testes de integração (`tests/integration/monitoring.test.ts`, 8) contra PostgreSQL e Redis reais: contagens da outbox, webhooks e reservas; readiness com Redis inacessível (degraded/200) e PostgreSQL inacessível (unavailable/503); rota pública sem detalhe; métricas 404/401/200; e o percurso completo: webhook com `X-Request-Id` → log `webhook.processed` → `payload._requestId` na outbox → envelope publicado no Redis e log `outbox.event_published`, sempre com o mesmo ID. Estes testes apanharam um erro real: o PostgreSQL recusava `make_interval(mins => $1)` com parâmetro `bigint`, corrigido com `::int`.
- Build de produção a correr localmente (`next start`), com a BD e o Redis de desenvolvimento:
  - `/api/health/live` 200; `/api/health/ready` público devolve só `{"status":"degraded"}` (sem worker, 20 eventos por publicar); com token, o detalhe por verificação.
  - `/api/internal/metrics`: 401 sem token e com token errado, 200 com o token, `Content-Type` do Prometheus.
  - Worker compilado (`scripts/dist/outbox-worker.cjs`) a correr ~25 s: publicou os 20 eventos, heartbeat no Redis e no ficheiro local, readiness passou a `ok` e `vn_worker_up 1`, `vn_worker_published_total 20`; parou limpo com SIGTERM. Logs do worker em JSON com `service: "worker"`.
  - Webhook com assinatura inválida e `X-Request-Id: verif-mon-000123`: resposta 401 com o mesmo ID no cabeçalho e no corpo, log `webhook.verification_failed` com o mesmo `requestId`, `vn_webhooks_total{outcome="rejected"}` e `vn_http_requests_total{status="401"}` incrementados.
- `docker compose -f docker-compose.yml -f deploy/monitoring/compose.monitoring.yml config` aceita a composição; os YAML de `deploy/monitoring/` são válidos (25 regras, todas com `expr` e `severity`).
- **Não verificado:** os ficheiros de `deploy/monitoring/` não foram carregados num Prometheus/Alertmanager real nem validados com `promtool`/`amtool` (exigiria descarregar as imagens), por isso a sintaxe PromQL só foi revista à mão; o healthcheck do worker dentro do contentor; o Nginx com as alterações (`nginx -t`); o contador de falhas de login em execução (só por revisão do código); o envio de logs para um agregador.

## Consequências
+ Um único endpoint dá ao Prometheus o estado da app, do worker, da outbox, dos pagamentos e das dependências.
+ Um `requestId` liga o access log do Nginx, os logs da app, a outbox e os logs do worker.
+ Sem dependências novas e sem serviços externos.
− Métricas em memória perdem-se a cada reinício da app (o Prometheus lida com reinícios de contadores); com várias instâncias seria preciso recolher cada uma (ver ADR-0006).
− As métricas HTTP cobrem as rotas de API; páginas e server actions só entram via erros não tratados e via access log do Nginx.
− As server actions não abrem contexto de pedido: os seus logs só levam `requestId` quando o passam explicitamente, e os eventos da outbox que criam não levam `_requestId`. Atrás do Nginx, `currentRequestMeta()` usa o `X-Request-Id`, por isso a auditoria fica correlacionada com o access log.
− O estado do worker depende do Redis; com o Redis em baixo vale o atraso da outbox.
− Os contadores do worker no Redis perdem-se se o Redis perder os dados (AOF ativo reduz o risco).

## Alternativas rejeitadas
- **`prom-client`:** boa biblioteca e bem mantida, mas traz funcionalidades que não usamos (agregação de cluster, métricas por defeito extensas) e mais uma dependência para o worker. Fica como primeira opção se as necessidades crescerem.
- **OpenTelemetry (traces + métricas):** mais completo, mas exige um coletor e normalmente um backend externo; desproporcionado para uma instância única nesta fase.
- **Segundo endpoint de métricas no worker:** obrigaria o worker a abrir uma porta HTTP. O heartbeat e os contadores no Redis chegam, com a app a expô-los.
- **Heartbeat do worker no PostgreSQL:** exigiria uma tabela nova (migration) e escrita a cada 10 s na BD principal.
- **Readiness 503 com o worker ou o Redis em baixo:** tiraria a app de serviço sem resolver nada; a app continua a vender e a validar bilhetes.
- **Fornecedor de logs/alertas gerido (SaaS):** envia dados para terceiros e tem custos; decisão do titular, fora desta etapa.
