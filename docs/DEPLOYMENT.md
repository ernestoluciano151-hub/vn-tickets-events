# Implantação (VPS) — guia

> Nada disto foi executado num servidor. Cada passo que toca DNS, firewall, SSH, certificados ou produção requer **autorização explícita**.

## Requisitos
- VPS Linux com Docker Engine + Compose v2, Nginx no host, firewall a permitir só 22/80/443.
- Domínio a apontar para a VPS (ação manual do cliente).

## 1. Preparar
```bash
git clone <repositório privado> vn-tickets && cd vn-tickets
npm run setup:env        # ou criar .env a partir de .env.example num ambiente seguro
```
Rever o `.env`: `NODE_ENV=production`, `APP_URL=https://<domínio>`, `TRUST_PROXY_HOPS=1`, `PAYMENTS_MODE=mock` até haver gateway aprovado. **Não** definir `SEED_DEMO_PASSWORD` em produção. Permissões `chmod 600 .env`.

**`MFA_ENCRYPTION_KEY`** cifra os segredos TOTP (ADR-0011). Guardar uma cópia num cofre de segredos, **separada** dos backups da BD: sem ela, todos os utilizadores têm de reconfigurar a 2FA; com ela junto da BD, uma fuga de backups expõe os segredos.

Super-admin (depois de a conta existir, criada por registo ou convite):
```bash
npm run admin:super -- grant <email>     # requer acesso à BD (DATABASE_URL); 'list' mostra os atuais
```
Execução dentro do contentor (imagem `migrate`, que inclui `tsx`) ainda não foi testada.
No primeiro acesso a `/admin`, a conta tem de configurar a 2FA.

## 2. Construir e migrar
```bash
docker compose --profile app build
docker compose up -d postgres redis
docker compose --profile app run --rm migrate
docker compose --profile app up -d app worker
```

## 3. Nginx + TLS
Copiar `deploy/nginx/vn-tickets.conf`, substituir o domínio, emitir certificados pelo método aprovado, `nginx -t`, recarregar.

## 4. Verificar
- `curl -fsS https://<domínio>/api/health/live`
- `curl -fsS http://127.0.0.1:3000/api/health/ready` (na VPS; só `{"status":…}` sem token)
- Fluxo completo em modo mock: compra → bilhete → check-in.

## 5. Backups
- `bash scripts/backup.sh` diário por cron (retenção local 14); com `BACKUP_METRICS_DIR` para o alerta de atraso (secção 6).
- Copiar `backups/` para armazenamento off-site **cifrado**.
- Drill mensal: `bash scripts/restore.sh <ficheiro> vntickets_restore_check` (cria base nova; nunca sobrescreve).

## 6. Monitorização (ADR-0015)

> Modelo — ainda não aplicado num servidor. Nada é enviado para fora: ligar um canal de alertas (email, SMS, …) ou um agregador de logs gerido exige decisão e autorização do titular.

**Token.** `MONITORING_TOKEN` no `.env` (gerado por `npm run setup:env`; num `.env` antigo, `npm run setup:env -- --add-missing`). Sem ele, `/api/internal/metrics` responde 404 e a readiness só mostra o estado agregado. O Prometheus lê o mesmo valor de um ficheiro fora do repositório:
```bash
sudo install -d -m 700 /etc/vn-tickets
# copiar o valor de MONITORING_TOKEN do .env para este ficheiro, sem o mostrar no terminal
sudo sh -c 'grep "^MONITORING_TOKEN=" /caminho/para/.env | cut -d= -f2- | tr -d "\n" > /etc/vn-tickets/monitoring_token'
sudo chmod 644 /etc/vn-tickets/monitoring_token   # legível pelo utilizador do contentor prometheus
```

**Verificar à mão (na VPS):**
```bash
TOKEN_FILE=/etc/vn-tickets/monitoring_token
curl -fsS -H "Authorization: Bearer $(cat $TOKEN_FILE)" http://127.0.0.1:3000/api/health/ready
curl -fsS -H "Authorization: Bearer $(cat $TOKEN_FILE)" http://127.0.0.1:3000/api/internal/metrics | head
```
Pelo domínio público, `/api/internal/` devolve sempre 404 (Nginx).

**Stack Prometheus + Alertmanager + node-exporter:**
```bash
sudo install -d -m 755 /var/lib/vn-tickets/metrics
docker compose -f docker-compose.yml -f deploy/monitoring/compose.monitoring.yml \
  --profile app --profile monitoring up -d
```
Interfaces só em `127.0.0.1` (Prometheus 9090, Alertmanager 9093): aceder por túnel SSH (`ssh -L 9090:127.0.0.1:9090 …`). Antes de usar: rever as versões das imagens e validar com `promtool check config` / `promtool check rules` / `amtool check-config`.

**Backups com métrica:** no cron diário, `BACKUP_METRICS_DIR=/var/lib/vn-tickets/metrics bash scripts/backup.sh`. Sem isto, o alerta `VNBackupMetricMissing` dispara ao fim de 26 h.

**Logs:** JSON por linha no stdout dos contentores `app` e `worker` (`docker compose logs -f app worker`), com rotação local 20 MB × 5. Para seguir um pedido: o Nginx regista `rid=<id>` (ou `requestId` no formato `vn_json`); procurar esse ID nos logs da app e do worker (`docker compose logs app worker | grep <id>`). As respostas das rotas de API trazem o mesmo ID em `x-request-id`.

**O que fazer quando um alerta dispara** (limiares e razões no ADR-0015):

| Alerta | Primeiro passo |
|---|---|
| `VNAppDown` | `docker compose ps`; `docker compose logs --tail 200 app`; `/api/health/live` |
| `VNPostgresDown` | `docker compose ps postgres`; disco cheio? (`df -h`); logs do postgres |
| `VNRedisDown` | `docker compose ps redis`; memória (`noeviction` recusa escritas quando cheio) |
| `VNHighServerErrorRate` / `VNUnhandledErrors` | logs da app por `level":"error"`; seguir o `requestId` |
| `VNWorkerHeartbeatMissing` / `VNOutboxStalled*` | `docker compose ps worker`; logs do worker (`outbox.cycle_failed`, `redis.error`); reiniciar o worker é seguro (at-least-once) |
| `VNOutboxDeadEvents` | `SELECT id, topic, attempts, last_error FROM outbox_events WHERE published_at IS NULL AND attempts >= 20;` — corrigida a causa, repor `attempts = 0` para voltar a publicar |
| `VNReservationsNotReleased` | logs do worker (`reservations.release_failed`) |
| `VNEmailsOverdue` / `VNEmailsFailed` | `/admin/emails` (motivo de cada falha); logs do worker (`email.send_failed`, `email.worker_disabled`); `EMAIL_MODE=live` sem fornecedor deixa tudo por enviar. Corrigida a causa, "Voltar a enviar" |
| `VNCheckinLatency*` | carga da BD e pool de ligações; em evento, mudar os terminais para modo offline (ADR-0009) |
| `VNWebhooks*` | logs `webhook.verification_failed` / `webhook.processing_failed`; tabela `webhook_events` |
| `VNRefunds*` | `/app/reembolsos`; tabela `refunds` (`failure_reason`) |
| `VNLoginFailuresSpike` / `VNRateLimitingSustained` | `audit_logs` (`auth.login_failed`); IPs no access log do Nginx |
| `VNDiskSpace*` | `df -h`; backups locais antigos, logs, volumes Docker (`docker system df`) |
| `VNBackup*` | correr `scripts/backup.sh` à mão e ver o erro; confirmar o cron |

## 7. Atualizações
```bash
git pull
docker compose --profile app build
bash scripts/backup.sh
docker compose --profile app run --rm migrate
docker compose --profile app up -d app worker
```
Migrações devem ser aditivas/compatíveis com a versão anterior (expand → migrate → contract).

## Dimensionamento inicial
Ajustar `POSTGRES_SHARED_BUFFERS` (~25% da RAM dedicada), `POSTGRES_MAX_CONNECTIONS`, `REDIS_MAXMEMORY` e o pool do Prisma (`connection_limit` no `DATABASE_URL`). Fazer teste de carga (k6) na VPS antes do primeiro evento real.

## Node.js
Produção: Node 24 LTS (imagem Docker). Desenvolvimento local nesta máquina usou Node 26 x86_64 sob Rosetta — recomenda-se instalar Node LTS arm64 nativo.
