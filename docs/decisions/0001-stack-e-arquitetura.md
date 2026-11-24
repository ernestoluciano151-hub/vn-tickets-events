# ADR-0001 — Stack e arquitetura (monólito modular)

**Estado:** aceite · **Data:** 2026-11-24

## Contexto
SaaS multi-tenant de bilhética com picos curtos de tráfego (abertura de vendas, portas do evento), equipa pequena e alojamento numa VPS. O prompt mestre define Next.js + TypeScript estrito, PostgreSQL 16, Prisma, Redis 7, Tailwind, Nginx e Docker Compose.

## Decisão
- **Monólito modular** num único projeto Next.js 16 (App Router), módulos `identity`, `events`, `ticketing`, `payments`, `checkin` com camadas domain/application/infrastructure.
- **Prisma 6.19** (não 7): o Prisma 7 muda para driver adapters e novo gerador; adotar mais tarde, numa alteração isolada e testada.
- **Next.js 16.4.6**: `proxy.ts` (substitui `middleware`), `params`/`searchParams` assíncronos, Turbopack. `cacheComponents` desativado — as páginas de backoffice são dinâmicas por natureza.
- **Tailwind 4** com tokens em `@theme` (`globals.css`).
- **Vitest 3** com dois projetos: `unit` (puro) e `integration` (base `*_test` real, ficheiros em série).

## Consequências
+ Um deploy, transações ACID entre módulos, simplicidade operacional.
+ Fronteiras de módulo permitem extrair serviços se métricas o justificarem.
− Escala horizontal da app exige atenção a estado em memória (fallback do rate limiting) e ao worker único (ADR-0006).
− Atualização para Prisma 7 fica como dívida técnica conhecida.
