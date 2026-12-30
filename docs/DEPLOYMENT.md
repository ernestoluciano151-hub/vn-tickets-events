# Implantação (VPS) — guia

> Ensaiado num computador, com contentores isolados (ADR-0022), e aplicado no VPS da Contabo a 29 e 30/12/2026 (servidor partilhado), em `https://tickets.vninvoice.co.ao`, com pagamentos e emails simulados. Cada passo que toca DNS, firewall, SSH, certificados ou produção requer **autorização explícita**.

## Dois modos
| | Servidor só para esta app | **Servidor partilhado** (ADR-0024) |
|---|---|---|
| Quem recebe o público | Nginx no host | O proxy que já lá está (Caddy) |
| Limites de pedidos e logs sem tokens | O mesmo Nginx | Nginx em contentor (`proxy`), atrás do Caddy |
| Como se escolhe | por omissão | `--behind-proxy` na secção 1 |

O VPS da Contabo que já serve o VN INVOICE usa o segundo modo. O caminho é Cloudflare → Caddy → Nginx (`127.0.0.1:3180`) → app.

## Requisitos
- VPS Linux com Docker Engine + Compose v2, `git`, `age` (`apt install age`) e, no primeiro modo, Nginx no host; firewall a permitir só 22/80/443.
- Não é preciso Node no servidor: tudo o que o usa corre em contentores.
- Domínio a apontar para a VPS (ação manual do cliente).
- **Swap** (2 a 4 GB) se o servidor não tiver nenhuma: construir a imagem é o momento de maior uso de memória, e num servidor partilhado a falta dela pode fazer o sistema terminar processos da outra aplicação.

## 1. Preparar
```bash
git clone <repositório privado> vn-tickets && cd vn-tickets
docker run --rm -u "$(id -u):$(id -g)" -v "$PWD":/w -w /w node:24-bookworm-slim \
  node --no-warnings scripts/setup-env.ts --production --url https://<domínio>
```
Num servidor partilhado, acrescentar `--behind-proxy`: a app fica na porta 3100 e o Nginx na 3180, só em `127.0.0.1` (confirmar antes com `ss -ltn` que estão livres). O repositório é privado. O servidor da Contabo não tem acesso ao GitHub: o código vai num *bundle*, que é o `origin` do clone. No Mac, em `main` atualizado:
```bash
git bundle create /tmp/vn-tickets.bundle main HEAD && scp /tmp/vn-tickets.bundle deploy@<servidor>:vn-tickets.bundle
```
No servidor, a primeira vez é `git clone ~/vn-tickets.bundle /srv/vn-tickets`; depois, basta `git pull`. A alternativa é uma chave de leitura (*deploy key*) só deste repositório.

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

## 3. Proxy e HTTPS

### 3.1 Servidor só para esta app
Copiar a pasta `deploy/nginx` para `/etc/nginx/vn-tickets` e o `vn-tickets.conf` para `/etc/nginx/conf.d/`, substituir o domínio, emitir certificados pelo método aprovado, `nginx -t`, recarregar. O modelo foi validado no Nginx 1.24 (Ubuntu 24.04) e no 1.28.

### 3.2 Servidor partilhado (atrás do Caddy do VN INVOICE)
O `deploy.sh` arranca o Nginx em contentor sozinho, porque `PROXY_HOST_PORT` está no `.env`. Falta ligar o Caddy, que **pertence ao VN INVOICE**: a alteração faz-se no repositório dele (`deploy/production/Caddyfile`), senão a próxima atualização do VN INVOICE apaga-a.

1. **DNS (Cloudflare):** registo `A` `tickets` para o IP do servidor, com proxy (nuvem laranja), como os do VN INVOICE. SSL «Full (strict)» e «Always Use HTTPS» desligado já estão assim nesse domínio.
2. **Caddyfile:** colar no fim o bloco de `deploy/caddy/vn-tickets.caddy`. No filtro do `log default` das opções globais, acrescentar `recuperar` à lista `reset-password|verify-email|convite`: é para lá que vai um erro do proxy, com o endereço completo do pedido.
3. **Validar antes de aplicar**, na pasta do `compose.yaml` do VN INVOICE:
   ```bash
   docker run --rm -v "$PWD/Caddyfile":/etc/caddy/Caddyfile:ro caddy:2.10-alpine caddy validate --config /etc/caddy/Caddyfile
   ```
4. **Aplicar sem parar o VN INVOICE:** `docker exec -i vn-invoice-caddy-1 caddy reload --config - --adapter caddyfile < Caddyfile`. O ficheiro vai pela entrada porque está montado como ficheiro: um `reload` normal volta a ler o antigo. Se for recusado, o Caddy mantém o que está no ar. Se o certificado falhar com «No such authorization» (404 da Let's Encrypt, visto a 30/12/2026), repetir uma ou duas vezes com `reload --force`.
5. **Voltar atrás:** repor o Caddyfile anterior e repetir o passo 4. O VN INVOICE não depende de nada do VN Tickets; com este parado, só `tickets.` responde 502.

**IP do visitante.** O Caddy só aceita o `CF-Connecting-IP` da Cloudflare a ligações que vêm dos endereços dela, e entrega esse IP ao Nginx. Se a Cloudflare mudar a [lista](https://www.cloudflare.com/ips/), atualizar o Caddyfile: sem isso, os visitantes que entram pelos endereços novos contam todos como um só IP e podem ser recusados.

**Recursos.** Os contentores têm tetos de memória e processador (`APP_MEMORY_LIMIT`, `APP_CPU_LIMIT`, `POSTGRES_…`, `WORKER_…`, com valores por omissão no `docker-compose.yml`). A **construção** da imagem não tem teto: atualizar fora das horas de uso do VN INVOICE.

**Limites por IP (ADR-0023).** As páginas do comprador (`/`, `/e/`, `/pedido/`, `/pagamento-simulado/`) usam a zona `vn_public`: 60 pedidos/s por IP, com até 260 em espera em vez de recusa. O resto continua em `vn_general` (20/s) e `vn_auth` (10/min). Se um provider de pagamento real tiver páginas de retorno próprias, juntá-las à `location` do comprador. Depois do teste de carga no servidor real, rever em conjunto a taxa de `vn_public` e `IP_CEILING_PER_MINUTE` (`src/modules/ticketing/application/purchase-limits.ts`): ambos partem do ritmo ensaiado.

## 4. Verificar
- `curl -fsS https://<domínio>/api/health/live`
- `curl -fsS http://127.0.0.1:3000/api/health/ready` (na VPS; só `{"status":…}` sem token). Em servidor partilhado, a porta é a 3100 aqui e nas secções seguintes.
- Em servidor partilhado: `docker compose --profile proxy logs --tail 5 proxy` depois de abrir o site. O `remoteAddr` tem de ser o IP de quem o abriu, e não um da Cloudflare nem um `172.…`.
- Fluxo completo em modo mock: compra → bilhete → check-in.

## 5. Backups
`scripts/backup.sh` faz o `pg_dump`, cifra-o com `age`, envia-o para fora do servidor com o `rclone` e guarda os últimos 14 no servidor. O `deploy.sh update` corre-o antes de migrar: se falhar, a atualização para e a versão antiga continua a servir.

| Variável (`.env`) | Para quê |
|---|---|
| `BACKUP_AGE_RECIPIENT` | Chave **pública** (`age1…`). Vazia: o ficheiro fica em claro, com aviso |
| `BACKUP_REMOTE` | Destino (`offsite:vn-tickets-backups`). Vazio: fica só no servidor. Sem cifra, o script recusa-se a enviar |

**1. Chave, no Mac, nunca no servidor.** Própria do VN Tickets, para uma fuga não abrir as cópias dos dois produtos:
```bash
age-keygen -o ~/vn-tickets-backup.key
```
Guardar o conteúdo na app Palavras-passe e no porta-chaves (o comando pede a chave duas vezes sem a mostrar; colar só a linha `AGE-SECRET-KEY-1…`):
```bash
security add-generic-password -a vn-tickets -s vn-tickets-backup-age -l "VN Tickets, chave age dos backups" -w
```
Este comando tem de mostrar a mesma `age1…` do ficheiro. Só depois se apaga `~/vn-tickets-backup.key`. **Sem a chave privada, nenhum backup abre.**
```bash
security find-generic-password -s vn-tickets-backup-age -w | age-keygen -y
```

**2. Destino: Backblaze B2**, como no VN INVOICE, com contentor e chave próprios. No site da Backblaze: contentor **privado** `vn-tickets-backups` (o nome é global; se estiver ocupado, escolher outro), Object Lock e cifra ligados, retenção Compliance de 30 dias, ciclo de vida de 90 dias (prazo provisório). Em «Application Keys», uma chave «Read and Write» só para esse contentor.

**3. No servidor.** A chave da Backblaze entra sem aparecer no ecrã nem no histórico:
```bash
install -d -m 700 ~/.config/vn-tickets && install -m 600 /dev/null ~/.config/vn-tickets/rclone.conf
read -rp 'keyID: ' ID && read -rsp 'applicationKey: ' K && echo && [ -n "$ID" ] && [ -n "$K" ] && printf '[offsite]\ntype = b2\naccount = %s\nkey = %s\nhard_delete = false\n' "$ID" "$K" > ~/.config/vn-tickets/rclone.conf && echo gravado; unset ID K
rclone --config ~/.config/vn-tickets/rclone.conf ls offsite:vn-tickets-backups
```
Preencher as duas variáveis no `.env` e correr `bash scripts/backup.sh` à mão: tem de terminar com «Enviado para …». Cron do utilizador `deploy`, às 03:45 UTC (04:45 em Luanda), meia hora depois do VN INVOICE:
```
45 3 * * * cd /srv/vn-tickets && bash scripts/backup.sh >> /srv/vn-tickets/backups/backup.log 2>&1
```
Com a monitorização ligada, juntar `BACKUP_METRICS_DIR` (secção 6). Sem ela, **ninguém é avisado de uma falha**: ver o `backup.log`. Se a Backblaze estiver em baixo e for preciso atualizar com urgência, `BACKUP_REMOTE= bash scripts/deploy.sh update` faz só a cópia local.

**4. Ensaio de restauro**, antes de haver dados reais e todos os meses, no Mac, para a chave privada não passar pelo servidor. Descarregar o `.dump.age` e o `.sha256` para `backups/` e:
```bash
(cd backups && shasum -a 256 -c <ficheiro>.dump.age.sha256)
security find-generic-password -s vn-tickets-backup-age -w | age -d -i - -o backups/ensaio.dump backups/<ficheiro>.dump.age
bash scripts/restore.sh backups/ensaio.dump vntickets_restore_check
```
O restauro cria uma base nova e nunca sobrescreve. No fim, apagar a base de verificação e `backups/ensaio.dump` (dados em claro).

O `.env` **não** vai no backup. Guardar à parte, no cofre: `MFA_ENCRYPTION_KEY`, `ORDER_ACCESS_SECRET` e as chaves de assinatura dos bilhetes. Com uma chave de assinatura nova, os QR já emitidos deixam de ser aceites.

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
- Há instância única (ADR-0006): a troca interrompe o serviço durante alguns segundos (5 a 8 s nos ensaios; cerca de 20 s no servidor a 30/12/2026). Não atualizar durante um evento; os terminais em modo offline continuam a validar (ADR-0009).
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
