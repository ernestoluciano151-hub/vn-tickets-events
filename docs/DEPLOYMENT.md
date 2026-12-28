# Implantação (VPS) — guia

> Ensaiado de ponta a ponta num computador, com contentores isolados (ADR-0022); ainda não num servidor. Cada passo que toca DNS, firewall, SSH, certificados ou produção requer **autorização explícita**.

## Requisitos
- VPS Linux com Docker Engine + Compose v2, `git`, `age` (`apt install age`) e Nginx no host; firewall a permitir só 22/80/443.
- Não é preciso Node no servidor: tudo o que o usa corre em contentores.
- Domínio a apontar para a VPS (ação manual do cliente).

## 1. Preparar
```bash
git clone <repositório privado> vn-tickets && cd vn-tickets
docker run --rm -u "$(id -u):$(id -g)" -v "$PWD":/w -w /w node:24-bookworm-slim \
  node --no-warnings scripts/setup-env.ts --production --url https://<domínio>
```
Cria o `.env` (permissões 600) com segredos aleatórios, sem os mostrar, e já com `NODE_ENV=production`, `TRUST_PROXY_HOPS=1` e sem base de testes nem dados de demonstração. Ficam por decidir: `PAYMENTS_MODE=mock` até haver gateway aprovado, `EMAIL_MODE=mock` até haver fornecedor (os emails **não chegam a ninguém**: recuperação de password, convites e avisos só se veem em `/admin/emails`) e `BACKUP_AGE_RECIPIENT` (secção 5).

**`MFA_ENCRYPTION_KEY`** cifra os segredos TOTP (ADR-0011). Guardar uma cópia num cofre de segredos, **separada** dos backups da BD: sem ela, todos os utilizadores têm de reconfigurar a 2FA; com ela junto da BD, uma fuga de backups expõe os segredos.

Super-admin (depois de a conta existir, criada por registo ou convite):
```bash
docker compose --profile app run --rm migrate npm run admin:super -- grant <email>     # 'list' mostra os atuais
```
No primeiro acesso a `/admin`, a conta tem de configurar a 2FA.

## 2. Construir, migrar e arrancar
```bash
bash scripts/deploy.sh update
```
Constrói as imagens com a etiqueta do commit, arranca PostgreSQL e Redis, aplica as migrações, arranca a app e o worker e espera que fiquem saudáveis. Só depois grava `VN_VERSION` no `.env`. Recusa alterações locais por guardar, para a versão corresponder sempre a um commit.

## 3. Nginx + TLS
Copiar `deploy/nginx/vn-tickets.conf`, substituir o domínio, emitir certificados pelo método aprovado, `nginx -t`, recarregar. O modelo foi validado no Nginx 1.24 (Ubuntu 24.04) e no 1.28.

**Limites por IP (ADR-0023).** As páginas do comprador (`/`, `/e/`, `/pedido/`, `/pagamento-simulado/`) usam a zona `vn_public`: 60 pedidos/s por IP, com até 260 em espera em vez de recusa. O resto continua em `vn_general` (20/s) e `vn_auth` (10/min). Se um provider de pagamento real tiver páginas de retorno próprias, juntá-las à `location` do comprador. Depois do teste de carga no servidor real, rever em conjunto a taxa de `vn_public` e `IP_CEILING_PER_MINUTE` (`src/modules/ticketing/application/purchase-limits.ts`): ambos partem do ritmo ensaiado.

## 4. Verificar
- `curl -fsS https://<domínio>/api/health/live`
- `curl -fsS http://127.0.0.1:3000/api/health/ready` (na VPS; só `{"status":…}` sem token)
- Fluxo completo em modo mock: compra → bilhete → check-in.

## 5. Backups
- `bash scripts/backup.sh` diário por cron (retenção local 14); com `BACKUP_METRICS_DIR` para o alerta de atraso (secção 6).
- **Cifra.** Num computador de confiança, **fora do servidor**: `age-keygen -o vn-backups.key`. Guardar esse ficheiro num cofre (sem ele os backups não se recuperam) e pôr só a chave pública (`age1…`) em `BACKUP_AGE_RECIPIENT` no `.env`. Os ficheiros passam a `.dump.age`; sem a variável, o script avisa que o backup ficou em claro.
- Copiar `backups/` para armazenamento off-site (destino por decidir). Só copiar ficheiros `.dump.age`.
- Drill mensal, de preferência noutra máquina, para a chave privada não passar pelo servidor:
  ```bash
  BACKUP_AGE_IDENTITY=/caminho/vn-backups.key bash scripts/restore.sh backups/<ficheiro>.dump.age vntickets_restore_check
  ```
  Cria uma base nova, nunca sobrescreve, e confirma a chave e o ficheiro inteiro antes de a criar. Apagar no fim a base de verificação e a cópia da chave.
- O `.env` **não** vai no backup. Guardar à parte, no cofre: `MFA_ENCRYPTION_KEY`, `ORDER_ACCESS_SECRET` e as chaves de assinatura dos bilhetes. Com uma chave de assinatura nova, os QR já emitidos deixam de ser aceites.

## 6. Monitorização (ADR-0015)

> Modelo — ainda não aplicado num servidor. Nada é enviado para fora: ligar um canal de alertas (email, SMS, …) ou um agregador de logs gerido exige decisão e autorização do titular.

**Token.** `MONITORING_TOKEN` no `.env` (gerado na secção 1; para acrescentar variáveis novas a um `.env` antigo, o mesmo comando com `--add-missing` em vez de `--production --url …`). Sem ele, `/api/internal/metrics` responde 404 e a readiness só mostra o estado agregado. O Prometheus lê o mesmo valor de um ficheiro fora do repositório:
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
| `VNLoginFailuresSpike` / `VNRateLimitingSustained` | `audit_logs` (`auth.login_failed`); IPs no access log do Nginx. A regra diz o que recusou: `hold:ip`, `checkout:ip` ou `coupon-guess:ip-event` na abertura das vendas podem ser compradores a mais no mesmo IP (ADR-0023); `*:session` e `hold:email` são um só browser ou email |
| `VNDiskSpace*` | `df -h`; backups locais antigos, logs, volumes Docker (`docker system df`) |
| `VNBackup*` | correr `scripts/backup.sh` à mão e ver o erro; confirmar o cron |

## 7. Atualizar e voltar atrás
```bash
git pull
bash scripts/deploy.sh update              # constrói, faz backup, migra e troca a versão
bash scripts/deploy.sh status              # versão em uso e imagens disponíveis
bash scripts/deploy.sh rollback <versão>   # volta a uma imagem já construída
```
- Se a construção, o backup ou a migração falharem, a versão antiga continua a servir. Se a nova arrancar mas não ficar saudável, o script para e mostra o comando para voltar atrás.
- Há instância única (ADR-0006): a troca interrompe o serviço durante alguns segundos (cerca de 5 s no ensaio). Não atualizar durante um evento; os terminais em modo offline continuam a validar (ADR-0009).
- **O rollback não mexe na base de dados.** As migrações têm de ser aditivas e compatíveis com a versão anterior (expand → migrate → contract). Restaurar um backup perde as vendas feitas entretanto: é o último recurso.
- Cada versão ocupa disco. Manter as duas ou três últimas e apagar as outras com `docker image rm vn-tickets-app:<versão> vn-tickets-migrate:<versão>`.

## 8. Teste de carga (k6)

`deploy/load/checkout-checkin.js` abre a página do evento, compra, paga no simulador e faz check-in duas vezes (a segunda tem de ser recusada). **Cria pedidos e bilhetes:** correr na VPS antes de haver dados reais, com `PAYMENTS_MODE=mock`, e no fim recomeçar com uma base vazia.

Preparar pela interface um evento publicado com um lote grande (a decorrer, para o check-in ser aceite) e contas de operador sem 2FA. Depois:
```bash
docker run --rm --network host -v "$PWD/deploy/load":/load:ro \
  -e ALLOW_WRITES=sim -e BASE_URL=http://127.0.0.1:3000 \
  -e EVENT_SLUG=… -e EVENT_ID=… -e BATCH_ID=… -e OPERATORS=op1@…,op2@… -e OPERATOR_PASSWORD \
  -e PURCHASES_PER_SECOND=5 -e DURATION=5m grafana/k6:2.4.0 run /load/checkout-checkin.js
```
- Limites: página p95 < 800 ms, compra completa p95 < 3 s, check-in p95 < 300 ms, menos de 1 % de falhas, **zero** entradas duplas. O k6 termina com erro se algum falhar.
- `dropped_iterations` acima de zero quer dizer que o servidor não acompanhou o ritmo pedido.
- Fala diretamente com a app, com um IP simulado por comprador. Não mede o TLS nem o Nginx.
- Para simular uma abertura com todos os compradores atrás do mesmo IP, usar `BASE_URL=https://<domínio>`: o Nginx substitui o IP simulado pelo do gerador. Passa até 5 compras/s (o teto por IP) e no máximo 3 contas de operador, por causa do limite de `/entrar`.

## Dimensionamento inicial
Ajustar `POSTGRES_SHARED_BUFFERS` (~25% da RAM dedicada), `POSTGRES_MAX_CONNECTIONS`, `REDIS_MAXMEMORY` e o pool do Prisma (`connection_limit` no `DATABASE_URL`). Fazer teste de carga (k6) na VPS antes do primeiro evento real.

## Node.js
Produção: Node 24 LTS (imagem Docker). Desenvolvimento local nesta máquina usou Node 26 x86_64 sob Rosetta — recomenda-se instalar Node LTS arm64 nativo.
