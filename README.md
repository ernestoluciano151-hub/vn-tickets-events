# VN TICKETS & EVENTS

SaaS multi-tenant de eventos, bilhética, check-in e pagamentos (Angola e Portugal).
Monólito modular em Next.js 16 + PostgreSQL 16 + Redis 7.

> Estado: fatia vertical funcional em **modo de pagamentos simulado** (`PAYMENTS_MODE=mock`). Sem gateways reais, sem envio de emails, sem faturação certificada. Ver `docs/IMPLEMENTATION_PLAN.md`.

## Arranque local

Requisitos: Node ≥ 22 (recomendado LTS), Docker.

```bash
npm install
npm run setup:env                 # gera .env com segredos aleatórios (não sobrescreve)
docker compose up -d postgres redis
npm run db:migrate
npm run db:seed                   # dados fictícios (@demo.test); password em SEED_DEMO_PASSWORD no .env
npm run dev                       # http://localhost:3000
npm run worker:outbox             # opcional, noutro terminal
```

Fluxo de demonstração: `/` → evento "Summit de Negócios Demo" → comprar → aprovar pagamento simulado → página do pedido com QR → entrar em `/entrar` como `organizador@demo.test` → **Validação & Check-in** → introduzir o código `TK-…` do bilhete. O seed cria os cupões `DEMO10` (10% em todos os lotes) e `GERAL5000` (5 000 Kz no lote Geral); no evento, **Cupões** permite criar e gerir outros. Em **Equipa & Permissões** o organizador convida a equipa: o convite segue por email (simulado, ver ADR-0019) e o link de uso único também aparece como QR Code.

No terminal de check-in, **Modo offline → Preparar este terminal** descarrega a lista do evento para validar sem rede (entradas provisórias, sincronizadas quando a ligação volta). O teste offline deve ser feito com `npm run build` (o modo dev não é representativo).

**Terminal partilhado:** em **PINs de turno** o organizador ou o chefe de portaria gera um PIN de 6 dígitos para cada operador (mostrado uma vez). Depois de preparar o modo offline, **Usar como terminal partilhado** termina a sessão pessoal e abre `/portaria`, onde cada operador abre o seu turno com o PIN (ver ADR-0013).

**Reembolsos:** na página do pedido, o comprador pode pedir o reembolso de bilhetes até ao início do evento. Em **Reembolsos**, o organizador ou o responsável financeiro aprova ou recusa esses pedidos, ou procura um pedido e reembolsa bilhetes diretamente. Os bilhetes reembolsados deixam de dar entrada no momento e o estorno fica no ledger. Em modo simulado nenhum dinheiro é movido (ver ADR-0014).

**Carteira:** em **Carteira**, o organizador e o responsável financeiro veem o saldo por moeda, evento a evento, e pedem o levantamento para a conta bancária definida pelo organizador. A receita de cada evento fica disponível 7 dias depois do fim. A plataforma aprova cada levantamento em `/admin/levantamentos`. Em modo simulado nenhum dinheiro é movido (ver ADR-0016).

**Plano & Subscrição:** cada organização começa com 30 dias de período experimental. Em **Plano & Subscrição**, o organizador escolhe o Starter ou o Business Pro (mensal ou anual), muda de plano ou cancela. Sem plano em vigor, a bilheteira pública fecha e não é possível publicar eventos; o check-in dos bilhetes vendidos, os reembolsos e os levantamentos continuam. Em modo simulado nenhum dinheiro é cobrado (ver ADR-0017). O Enterprise é por contrato: a plataforma atribui-o na ficha da organização em `/admin/organizacoes`, com validade e limites próprios, e nunca é cobrado na aplicação (ver ADR-0020). Não se renova sozinho: a organização é avisada por email a 30, 7 e 1 dia do fim, e a plataforma vê os contratos a terminar na visão geral (ver ADR-0021).

**Emails:** os bilhetes seguem por email quando o pagamento é confirmado; também há recuperação de password ("Esqueceu-se da password?") e avisos de reembolsos, fim do experimental, renovação e levantamentos. Ainda não há fornecedor de email: em modo simulado nada sai do servidor e as mensagens ficam na área de plataforma, em **Emails** (ver ADR-0018).

**Segurança da conta:** em `/conta/seguranca` cada utilizador ativa a verificação em dois passos (app autenticadora + códigos de recuperação) e vê as sessões ativas. **Plataforma:** `admin@demo.test` (seed) é super-admin; no primeiro acesso a `/admin` tem de configurar a 2FA. Em produção, o papel atribui-se só por linha de comando: `npm run admin:super -- grant <email>` (ver ADR-0011).

Ao atualizar um `.env` antigo, `npm run setup:env -- --add-missing` acrescenta as chaves novas (ex.: `MFA_ENCRYPTION_KEY`) sem alterar as existentes.

Para o dashboard do evento atualizar em tempo real, o worker (`npm run worker:outbox`) tem de estar a correr; sem ele, a página atualiza periodicamente.

**Monitorização:** `/api/health/ready` mostra o estado (PostgreSQL, Redis, worker, outbox). Com `MONITORING_TOKEN` no `.env`, `curl -H "Authorization: Bearer <token>" http://localhost:3000/api/internal/metrics` devolve as métricas Prometheus. Os logs saem em JSON com `requestId`, também no worker. Regras de alerta e configuração em `deploy/monitoring/` (ver ADR-0015 e `docs/DEPLOYMENT.md`).

## Verificações

```bash
npm run lint
npm run typecheck
npm test                          # unit + integração (usa a base vntickets_test)
npm run build
```

As mesmas verificações correm no GitHub Actions em cada pull request e em cada push para `main`. O CI também confirma que as migrations correspondem ao `schema.prisma` e que a imagem Docker compila. Não precisa de segredos: cada execução gera um `.env` efémero. Ver `.github/workflows/ci.yml` e ADR-0010.

## Estrutura

```
src/app/            rotas (public, auth, backoffice, api)
src/modules/        identity · events · ticketing · payments · checkin
src/shared/         domínio partilhado, infraestrutura, UI
prisma/             schema, migrações, seed (só dev)
scripts/            setup-env, worker da outbox, deploy com regresso, backup cifrado/restauro
deploy/             init do PostgreSQL, modelo Nginx, monitorização (Prometheus/Alertmanager), teste de carga (k6)
docs/               auditoria, plano, arquitetura, ADRs, integrações, implantação
references/         protótipos visuais Stitch (não versionados em zip)
```

## Documentação
- [Auditoria](docs/PROJECT_AUDIT.md) · [Plano](docs/IMPLEMENTATION_PLAN.md) · [Arquitetura](docs/ARCHITECTURE.md)
- [Decisões (ADR)](docs/decisions/) · [Pagamentos](docs/integrations/payments.md) · [Implantação](docs/DEPLOYMENT.md)
- [Serviços externos](docs/SERVICE_LANDSCAPE.md) · [Critérios de avaliação](docs/SERVICE_EVALUATION.md)

## Segurança
Nunca versionar `.env`, chaves ou backups. Reportar vulnerabilidades em privado ao responsável do projeto.
