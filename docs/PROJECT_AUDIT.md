# Auditoria inicial do projeto

**Data:** 2026-11-24 · **Âmbito:** estado do repositório antes da implementação e decisões tomadas a partir dele.

## 1. Estado encontrado

| Item | Situação inicial |
|---|---|
| Código da aplicação | Scaffold Next.js 16.4.6 (`create-next-app`), sem domínio, sem base de dados. |
| Controlo de versões | Pasta sem repositório git. Criado repositório privado no GitHub (`ernestoluciano151-hub/vn-tickets-events`) a pedido; ainda sem commits. |
| Infraestrutura | Sem Docker Compose, sem Nginx, sem scripts de backup. |
| Documentação | Nenhuma (`docs/` inexistente). |
| Referências | `references/stitch_sistema_de_fatura_o_mobile/` — ver §2. |
| Ambiente local | Docker com outros projetos a usar 5432/5433/6380 → este projeto usa **55432** (PostgreSQL) e **56379** (Redis), só em `127.0.0.1`. Node v26 x86_64 a correr sob Rosetta num Mac arm64 (ver riscos). |

## 2. Referências visuais e funcionais analisadas

12 ecrãs Stitch (`code.html` + `screen.png`) e dois documentos:

| Pasta | Usado para |
|---|---|
| `vn_tickets_portal_bilheteira_oficial` | Página pública do evento e checkout (`/e/[slug]`). |
| `vis_o_geral_m_tricas_de_evento` | Visão geral do backoffice e dashboard do evento (`/app`, `/app/eventos/[id]`). |
| `criar_evento_lotes_promo_es`, `gest_o_de_lotes_pre_os_de_bilhetes` | Criação de evento e gestão de lotes. |
| `valida_o_check_in_qr_em_tempo_real` | Terminal de check-in (`/app/checkin`) — estados autorizado/recusado, histórico. |
| `participantes_credencia_o_de_eventos` | Lista de participantes (`/app/eventos/[id]/participantes`). |
| `equipa_de_portaria_permiss_es_qr` | Modelo de papéis (GATE_CHIEF / GATE_OPERATOR) — UI de equipa **pendente**. |
| `carteira_levantamentos_imediatos`, `leads_vendas_reembolsos` | Modelo de ledger, payouts e reembolsos — UI **pendente**. |
| `parceiros_descontos_em_servi_os` | Papel PARTNER e cupões — UI **pendente**. |
| `planos_subscri_o_saas_per_odo_trial` | Estado TRIAL da organização (30 dias) — faturação SaaS **pendente**. |
| `vn_tickets_prot_tipo_interativo_global_liquid_glass` | Linguagem "Liquid Glass" (vidro, gradientes, tipografia). |
| `faturaflow/DESIGN.md` | Tokens de design: cores, raios, tipografia (Plus Jakarta Sans / Inter), espaçamento. |
| `vn_tickets_master_prompt_de_execu_o_claude_code_vps_contabo.md` | Versão anterior do prompt mestre; o v2 prevalece quando divergem. |

**Nota:** os ecrãs Stitch são protótipos estáticos com dados fictícios e Tailwind via CDN. Foram usados como referência visual — a implementação reescreve-os em componentes React tipados (`src/shared/ui/primitives.tsx`) com tokens em `src/app/globals.css`, sem copiar scripts CDN (incompatíveis com a CSP).

## 3. Lacunas e riscos identificados no início

1. **Sem fonte de verdade para dinheiro** → decidido: inteiros em unidades mínimas (`BigInt`) + ISO 4217; nunca `float`.
2. **Check-in concorrente** → decidido: PostgreSQL como fonte de verdade com `UPDATE` condicional e índice único parcial (ADR-0003).
3. **Overselling** → reserva de stock por `UPDATE` condicional com `CHECK` na base de dados.
4. **Pagamentos reais** → nenhum gateway real contratado; apenas adaptador `mock` com webhooks assinados (ADR-0004). Modo `live` bloqueado por omissão.
5. **Conformidade fiscal (AGT/AT/SAF-T)** → **não** implementada nem declarada. Requer software certificado ou integração com fornecedor certificado.
6. **Runtime local sob Rosetta** → desempenho de desenvolvimento degradado; produção usa imagem Docker nativa (Node 24 LTS).

## 4. Conclusão

O projeto começou praticamente do zero. A prioridade foi a fatia vertical pedida no prompt mestre — organização/utilizador → evento/lote → compra simulada → QR → validação de entrada — com garantias de concorrência, isolamento multi-tenant e idempotência provadas por testes. O detalhe está em `IMPLEMENTATION_PLAN.md`.
