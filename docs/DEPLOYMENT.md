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
- `curl -fsS http://127.0.0.1:3000/api/health/ready` (na VPS)
- Fluxo completo em modo mock: compra → bilhete → check-in.

## 5. Backups
- `bash scripts/backup.sh` diário por cron (retenção local 14).
- Copiar `backups/` para armazenamento off-site **cifrado**.
- Drill mensal: `bash scripts/restore.sh <ficheiro> vntickets_restore_check` (cria base nova; nunca sobrescreve).

## 6. Atualizações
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
