# ADR-0003 — Consistência do check-in e papel do Redis

**Estado:** aceite · **Data:** 2026-11-24

## Contexto
O mesmo bilhete pode ser apresentado em portarias diferentes quase em simultâneo (cópias, partilha do QR). Só pode entrar uma vez. A decisão tem de sobreviver a reinícios e falhas do Redis.

## Decisão
- **PostgreSQL é a única fonte de verdade.** A validação faz `UPDATE tickets SET status='CHECKED_IN' ... WHERE id=$1 AND status='VALID'`; se 0 linhas forem afetadas, a leitura é recusada como duplicada.
- **Índice único parcial** em `checkin_logs (ticket_id) WHERE result='ACCEPTED'` como segunda barreira.
- **Todas as tentativas** (aceites e recusadas, com motivo, portaria, operador, latência) ficam em `checkin_logs`.
- **Redis** serve rate limiting e Pub/Sub para dashboards. Configurado com `maxmemory-policy noeviction` + AOF: se encher, falha de forma visível em vez de apagar contadores silenciosamente (`allkeys-lru` rejeitado).
- Se o Redis falhar, o check-in continua a funcionar (rate limiting com fallback em memória; publicação fica na outbox).

## Evidência
Teste de integração: 50 validações concorrentes do mesmo bilhete → exatamente 1 `ACCEPTED`. E2E no browser: primeira leitura autorizada (24 ms no servidor), segunda recusada com indicação da primeira entrada.

## Consequências
+ Correção garantida pela BD, sem locks distribuídos.
− Latência do check-in depende da BD; sob rajadas, o pool de ligações é o gargalo (medir na VPS real).
− Check-in offline exigirá reconciliação explícita (conflitos resolvidos a favor do primeiro registo sincronizado, com alerta).
