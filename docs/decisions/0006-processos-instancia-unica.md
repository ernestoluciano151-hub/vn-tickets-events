# ADR-0006 — Estratégia de processos (instância única)

**Estado:** aceite · **Data:** 2026-11-24

## Decisão
Na primeira fase corre **uma instância** da app e **uma instância** do worker da outbox numa VPS, geridas por Docker Compose (`restart: unless-stopped`), com as migrações num serviço one-shot (`migrate`).

## Justificação
- A correção (stock, check-in, pagamentos) é garantida pelo PostgreSQL, não pelo processo — mais instâncias seriam seguras para a lógica de negócio.
- Mas: o fallback em memória do rate limiting é por processo; o worker processa a outbox sem "leasing" (`SELECT … FOR UPDATE SKIP LOCKED` ainda não implementado), por isso duas instâncias publicariam eventos em duplicado (tolerável, mas desnecessário).
- Simplicidade operacional enquanto não há medições reais de carga.

## Quando rever
- CPU da app sustentadamente > 70% em picos, ou p95 de check-in > 300 ms medido na VPS real.
- Antes de escalar: adicionar `SKIP LOCKED` ao worker, mover o fallback do rate limiting para "falhar fechado" em rotas sensíveis, e colocar o Nginx a balancear várias instâncias.
