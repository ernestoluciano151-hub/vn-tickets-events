# MASTER BLUEPRINT & PROMPT DE EXECUÇÃO: VN TICKETS & EVENTS (VPS CONTABO)
**Versão de Negócios • Plataforma SaaS de Gestão de Eventos, Bilhética & Validação em Tempo Real**
*Guia Completo de Engenharia Full-Stack, Docker Compose, PostgreSQL 16 Self-Hosted, Redis Cache, Nginx SSL, PM2 e Prompt Mestre para Claude Code*

---

## 🎯 VISÃO GERAL DO PRODUTO & ARQUITETURA DE INFRAESTRUTURA (VPS CONTABO)

O **VN TICKETS & EVENTS** é uma plataforma SaaS soberana de bilhética digital, credenciação e gestão de eventos empresariais e culturais da **Versão de Negócios (VN)**.
Ao contrário de arquiteturas dependentes de BaaS (como Supabase), toda a stack é **100% autohospedada num VPS Contabo de alto desempenho** (Ubuntu 22.04 / 24.04 LTS), garantindo custos fixos previsíveis, zero dependências externas de cloud proprietária e validações atómicas ultrarrápidas (< 10ms).

### 🖥️ Especificação do Servidor & Conetividade VPS Contabo:
- **Servidor Bare/VPS:** VPS Contabo (6 a 8 vCPU Cores AMD EPYC / Intel Xeon, 16 a 30 GB RAM, NVMe Storage, IP Dedicado IPv4/IPv6).
- **Orquestração de Contentores (Docker Compose):**
  - **PostgreSQL 16:** Base de dados relacional pura com extensões `uuid-ossp`, `btree_gist`, `pgcrypto` para chaves assimétricas e integridade transacional.
  - **Redis 7:** Cache em memória para validação atómica de bilhetes (`SETNX`), sessões de scanners e WebSockets de sincronização.
- **Reverse Proxy & Segurança:** Nginx com HTTP/2, buffer WebSockets e SSL automático Let's Encrypt / Certbot.
- **Aplicação Web & API:** Next.js 14 (App Router) em TypeScript, Node.js 20 LTS gerido por **PM2** em Cluster Mode.
- **Pagamentos & Faturação:** Multicaixa Express (AO), MB WAY / Multibanco (PT), Cartão de Crédito e Transferência Bancária, interligados ao motor **VN INVOICE / SAF-T (AGT Angola / AT Portugal)**.

---

## 📋 AS 5 REGRAS DE OURO INVIOLÁVEIS DO PROJETO

1. **Infraestrutura Soberana Sem Dependências Externas (No Supabase):** A base de dados e os serviços de cache correm em contentores Docker na própria VPS Contabo, com portas 5432 e 6379 estritamente isoladas na rede interna (`127.0.0.1` / docker network).
2. **Validação Atómica de Bilhetes em < 10ms:** Leituras de QR Code nas portarias são validadas de forma atómica no Redis (`SETNX ticket:hash:validated 1`) antes da persistência no PostgreSQL, prevenindo reutilizações duplicadas em menos de 10 milissegundos.
3. **Resiliência Offline no Recinto (IndexedDB Fallback):** Em caso de falha de ligação externa de internet no recinto de eventos, o terminal PWA dos operadores valida ingressos através de cache local assinado criptograficamente (ECDSA/SHA-256), sincronizando em lote assim que restabelecido o sinal.
4. **Reembolsos e Invalidação Atómica:** O cancelamento ou reembolso de um ingresso invalida instantaneamente o seu hash no Redis e PostgreSQL, emitindo um alerta imediato via WebSocket a todas as portarias ativas e gerando automaticamente a respetiva Nota de Crédito no **VN INVOICE**.
5. **Fidelidade Estrita ao Design System "Liquid Glass UI":** Efeitos de vidro translúcido (`backdrop-blur: 20px`), reflexos de 1px com gradientes subtis, azuis tecnológicos (`#2563EB`, `#1D4ED8`), acentos âmbar VIP e cartões com cantos arredondados generosos (`rounded-2xl` / `rounded-3xl`).

---

## 💬 PROMPT MESTRE DE EXECUÇÃO PARA O CLAUDE CODE

Copie e cole as instruções abaixo diretamente no **Claude Code**:

```markdown
# PROMPT DE ENGENHARIA DE SOFTWARE: VN TICKETS & EVENTS (VPS CONTABO)

Atue como Engenheiro de Software Full-Stack Sénior, Arquiteto de Soluções e DevOps especializado em Next.js 14 (App Router), TypeScript, Prisma ORM, PostgreSQL 16, Redis 7, Tailwind CSS (Liquid Glass UI), Docker Compose e Nginx em servidores Linux VPS Contabo (Ubuntu 22.04/24.04 LTS).

O seu objetivo é implementar o ecossistema completo do **VN TICKETS & EVENTS** (Portal Público de Bilhética + Backoffice de Gestão de Eventos, Portarias e Finanças), executando o setup completo de infraestrutura e código de acordo com as especificações abaixo.

---

### 1. PROVISIONAMENTO DO VPS CONTABO, DOCKER COMPOSE & NGINX
Crie os ficheiros de infraestrutura na raiz do projeto:

#### A. `docker-compose.yml` (PostgreSQL 16 + Redis 7):
```yaml
version: '3.8'

services:
  postgres:
    image: postgres:16-alpine
    container_name: vn_postgres
    restart: always
    environment:
      POSTGRES_DB: vntickets_prod
      POSTGRES_USER: vntickets_admin
      POSTGRES_PASSWORD: ${DB_STRONG_PASSWORD}
    volumes:
      - pgdata:/var/lib/postgresql/data
      - ./deploy/postgres-init.sql:/docker-entrypoint-initdb.d/init.sql
    ports:
      - "127.0.0.1:5432:5432" # Acesso estritamente local à VPS
    command: >
      postgres -c shared_buffers=2GB
               -c effective_cache_size=6GB
               -c maintenance_work_mem=512MB
               -c checkpoint_completion_target=0.9
               -c wal_buffers=16MB
               -c default_statistics_target=100
               -c max_connections=120

  redis:
    image: redis:7-alpine
    container_name: vn_redis
    restart: always
    command: redis-server --requirepass ${REDIS_PASSWORD} --maxmemory 1gb --maxmemory-policy allkeys-lru
    ports:
      - "127.0.0.1:6379:6379" # Acesso estritamente local à VPS
    volumes:
      - redisdata:/data

volumes:
  pgdata:
  redisdata:
```

#### B. `deploy/postgres-init.sql`:
```sql
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";
CREATE EXTENSION IF NOT EXISTS "btree_gist";
CREATE EXTENSION IF NOT EXISTS "pgcrypto";
```

#### C. `deploy/nginx.conf`:
Configuração de upstream para Next.js na porta `3000`, headers de segurança (HSTS, CSP, X-Frame-Options), suporte a WebSockets (`Upgrade $http_upgrade`, `Connection "upgrade"`) para scanners em tempo real e terminação SSL Let's Encrypt via Certbot.

#### D. `ecosystem.config.js` (PM2 Cluster Mode):
```javascript
module.exports = {
  apps: [
    {
      name: 'vn-tickets',
      script: 'node_modules/next/dist/bin/next',
      args: 'start -p 3000',
      instances: 'max',
      exec_mode: 'cluster',
      autorestart: true,
      max_memory_restart: '1G',
      env: {
        NODE_ENV: 'production'
      }
    }
  ]
};
```

---

### 2. ESTRUTURA DE DIRETÓRIOS E MONÓLITO MODULAR (4 CAMADAS)
Organize o projeto com separação estrita de responsabilidades:
```
src/
├── app/
│   ├── (public)/                       # Portal Público de Bilhética B2C/B2B
│   │   ├── page.tsx                    # Landing Page do Evento, Lotes e Checkout
│   │   ├── bilhete/[code]/page.tsx     # Ecrã Dinâmico do Bilhete com QR Code
│   │   └── termos/
│   ├── (admin)/                        # Backoffice do Organizador / Gestor
│   │   ├── dashboard/page.tsx          # Visão Geral & Métricas de Afluência
│   │   ├── lotes/page.tsx              # Gestão de Lotes, Viragem e Cupões
│   │   ├── checkin/page.tsx            # Terminal de Portaria e Leitura Ótica 4K
│   │   ├── credenciacao/page.tsx       # Participantes, Passes e Impressão Térmica
│   │   ├── criar-evento/page.tsx       # Assistente de Criação de Evento e Lotes
│   │   ├── portarias/page.tsx          # Gestão de Scanners e Permissões QR
│   │   ├── financeiro/
│   │   │   ├── leads-reembolsos/page.tsx  # Fila de Reembolsos e Invalidação
│   │   │   ├── carteira/page.tsx          # Flash Payout (BAI / Millennium BCP)
│   │   │   └── subscricao/page.tsx        # Planos SaaS e Trial 30 Dias
│   │   └── parceiros/page.tsx          # Diretório de Fornecedores e Descontos VN
│   └── api/
│       ├── webhooks/payments/          # Multicaixa Express, Stripe, MB WAY
│       ├── checkin/validate/           # Rota Atómica Redis (< 10ms)
│       └── invoice/sync/               # Integração VN INVOICE (SAF-T)
├── application/                        # Casos de Uso & Orquestração
│   ├── checkin/
│   │   ├── validate-ticket.use-case.ts
│   │   └── generate-pass-badge.use-case.ts
│   ├── ticketing/
│   │   ├── purchase-tickets.use-case.ts
│   │   └── trigger-batch-switch.use-case.ts
│   └── finance/
│       ├── process-flash-payout.use-case.ts
│       └── execute-atomic-refund.use-case.ts
├── domain/                             # Entidades Puras & Regras de Negócio
│   ├── entities/
│   │   ├── Ticket.ts
│   │   ├── Batch.ts
│   │   ├── CheckinLog.ts
│   │   └── WalletTransaction.ts
│   └── errors/
│       └── TicketAlreadyValidatedError.ts
└── infra/                              # Conexões Concretas
    ├── db/
    │   ├── schema.prisma
    │   └── client.ts
    ├── redis/
    │   └── redis-client.ts             # Instância IORedis com retry e timeouts baixos
    └── integrations/
        ├── vn-invoice-client.ts        # API para emissão de faturas com SAF-T
        └── payment-gateways.ts         # Multicaixa Express GPO & Stripe
```

---

### 3. MODELO DE DADOS POSTGRESQL (PRISMA SCHEMA)
No `src/infra/db/schema.prisma`, configure o modelo de dados soberano:

```prisma
datasource db {
  provider = "postgresql"
  url      = env("DATABASE_URL")
}

generator client {
  provider = "prisma-client-js"
}

enum Role {
  SUPER_ADMIN
  ORGANIZER
  GATE_CHIEF
  GATE_OPERATOR
  FINANCE_OFFICER
  PARTNER
}

enum TicketStatus {
  EMITIDO
  VALIDADO
  REEMBOLSADO
  INVALIDADO
  EXPIRADO
}

enum PaymentMethod {
  MULTICAIXA_EXPRESS
  MB_WAY
  CREDIT_CARD
  BANK_TRANSFER
}

enum Currency {
  EUR
  AOA
}

model Organization {
  id              String             @id @default(uuid())
  name            String
  taxNumber       String             @unique // NIF Portugal ou Angola
  email           String             @unique
  plan            String             @default("TRIAL_30_DAYS")
  trialEndsAt     DateTime
  isActive        Boolean            @default(true)
  walletBalance   BigInt             @default(0) // Cêntimos na moeda base
  createdAt       DateTime           @default(now())
  events          Event[]
  users           User[]
  payouts         PayoutRequest[]
}

model User {
  id           String       @id @default(uuid())
  email        String       @unique
  passwordHash String
  name         String
  role         Role         @default(GATE_OPERATOR)
  orgId        String
  org          Organization @relation(fields: [orgId], references: [id])
  pinCode      String?      // Autenticação sem senha no scanner de portaria
  createdAt    DateTime     @default(now())
}

model Event {
  id            String         @id @default(uuid())
  orgId         String
  org           Organization   @relation(fields: [orgId], references: [id])
  title         String
  slug          String         @unique
  description   String?
  venue         String
  startDate     DateTime       @db.Timestamptz
  endDate       DateTime       @db.Timestamptz
  capacity      Int
  baseCurrency  Currency       @default(EUR)
  batches       TicketBatch[]
  coupons       DiscountCoupon[]
  gates         Gate[]
  createdAt     DateTime       @default(now())
}

model TicketBatch {
  id             String    @id @default(uuid())
  eventId        String
  event          Event     @relation(fields: [eventId], references: [id])
  name           String    // "Early Bird", "Geral", "VIP Executive"
  priceEurCents  Int
  priceAoaCents  BigInt
  totalQuantity  Int
  soldQuantity   Int       @default(0)
  autoSwitchNext Boolean   @default(true)
  salesDeadline  DateTime? @db.Timestamptz
  tickets        Ticket[]
  createdAt      DateTime  @default(now())
}

model Ticket {
  id             String       @id @default(uuid())
  code           String       @unique // ex: "#VN-8902-LIS"
  batchId        String
  batch          TicketBatch  @relation(fields: [batchId], references: [id])
  attendeeName   String
  attendeeEmail  String
  attendeeTaxId  String?      // NIF do comprador para fatura
  qrHashSha256   String       @unique // Checksum criptográfico do QR Code
  status         TicketStatus @default(EMITIDO)
  seatOrSector   String?      // ex: "Mesa 04 / Setor VIP A"
  checkinLogs    CheckinLog[]
  createdAt      DateTime     @default(now())
}

model CheckinLog {
  id         String   @id @default(uuid())
  ticketId   String
  ticket     Ticket   @relation(fields: [ticketId], references: [id])
  gateName   String
  operatorId String
  deviceInfo String?
  result     String   // "AUTORIZADO", "DUPLICADO_RECUSADO", "REEMBOLSADO_BLOQUEADO"
  scannedAt  DateTime @default(now()) @db.Timestamptz
}

model Gate {
  id        String   @id @default(uuid())
  eventId   String
  event     Event    @relation(fields: [eventId], references: [id])
  name      String   // "Portaria 01 (VIP Norte)", "Portaria 02 (Geral)"
  active    Boolean  @default(true)
  qrToken   String   @unique // Token de pareamento rápido por QR
}

model DiscountCoupon {
  id             String    @id @default(uuid())
  eventId        String
  event          Event     @relation(fields: [eventId], references: [id])
  code           String    @unique // ex: "VN-SUMMIT-20"
  discountPct    Int?      // Percentagem de desconto (ex: 20%)
  fixedEurCents  Int?
  maxRedemptions Int
  timesRedeemed  Int       @default(0)
  expiresAt      DateTime? @db.Timestamptz
}

model PayoutRequest {
  id            String   @id @default(uuid())
  orgId         String
  org           Organization @relation(fields: [orgId], references: [id])
  amountEurCent Int
  destination   String   // "BANCO_BAI_STR" ou "MILLENNIUM_BCP"
  iban          String
  status        String   // "PROCESSANDO", "LIQUIDADO", "RECUSADO"
  swiftReceipt  String?  // Caminho do comprovativo bancário
  createdAt     DateTime @default(now()) @db.Timestamptz
}
```

---

### 4. CASO DE USO CRÍTICO: VALIDAÇÃO ATÓMICA DE PORTARIA EM < 10MS
Implemente em `src/application/checkin/validate-ticket.use-case.ts`:
1. Recebe `qrHashSha256`, `gateName`, `operatorId`.
2. Executa validação em memória no Redis no VPS:
   ```typescript
   // Atomicidade imediata: se já existe, retorna 0 (duplicado)
   const acquired = await redis.set(`ticket:${qrHashSha256}:validated`, '1', 'EX', 86400 * 7, 'NX');
   if (!acquired) {
     return { success: false, reason: 'DUPLICADO_RECUSADO', message: 'Bilhete já utilizado neste ou noutro portão!' };
   }
   ```
3. Caso adquirido com sucesso no Redis, procura os detalhes no PostgreSQL:
   - Se o status for `REEMBOLSADO` ou `INVALIDADO`, apaga a chave do Redis e retorna recusa vermelha de estorno.
   - Atualiza `Ticket.status = 'VALIDADO'` e persiste `CheckinLog`.
4. Emite evento via Redis Pub/Sub para atualizar os contadores no Dashboard Executivo em tempo real.

---

### 5. DESIGN SYSTEM "LIQUID GLASS UI" (TAILWIND & ESTILO VISUAL)
Configure no `tailwind.config.ts`:
- **Cores Oficiais:**
  - `primary-blue`: `#2563EB` (Azul Cobalto)
  - `primary-dark`: `#1D4ED8`
  - `accent-cyan`: `#38BDF8` (Ciano Elétrico)
  - `surface-bg`: `#F8F9FF`
  - `surface-dark`: `#0F172A`
  - `vip-gold`: `#F59E0B` / `#D4A843`
  - `success-emerald`: `#10B981`
  - `danger-crimson`: `#EF4444`
- **Efeitos:** `backdrop-blur: 20px`, bordas de 1px com gradiente translúcido `rgba(255, 255, 255, 0.6)` em cartões claros e `rgba(37, 99, 235, 0.25)` em cartões de destaque.
- **Tipografia:** `Plus Jakarta Sans` para toda a interface e números de grande impacto.

---

### 6. ROTEIRO DE EXECUÇÃO EM 6 FASES PARA O CLAUDE CODE
Proceda sequencialmente:
- **Fase 1:** Setup do Next.js 14, dependências (`@prisma/client`, `ioredis`, `lucide-react`, `html5-qrcode`, `ws`), configuração do Docker Compose e Tailwind Liquid Glass.
- **Fase 2:** Inicialização da base de dados PostgreSQL no Docker, execução de migrações e seed com organizadores de teste (Versão de Negócios, Summit Lisboa '25).
- **Fase 3:** Construção do Portal Público de Bilhética (`(public)/page.tsx`) com contagem decrescente, seletor de lotes multi-moeda (EUR/AOA), checkout modal e preview de crachá digital.
- **Fase 4:** Implementação do Terminal de Portaria (`(admin)/checkin/page.tsx`) com leitor de câmara 4K, validação atómica em Redis (< 10ms) e alerta hápico/sonoro.
- **Fase 5:** Módulos de Finanças e Vendas: Flash Payout imediato (Banco BAI / Millennium BCP), Fila de Reembolsos com invalidação de QR em tempo real e sincronização fiscal com VN INVOICE.
- **Fase 6:** Testes de concorrência com 1.000 leituras simultâneas no Redis, verificação do modo offline em IndexedDB e script de inicialização PM2 em produção.
```
