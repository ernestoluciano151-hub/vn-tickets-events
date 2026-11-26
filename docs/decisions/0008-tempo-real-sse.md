# ADR-0008 — Dashboards em tempo real (SSE)

**Estado:** aceite · **Data:** 2026-11-25

## Decisão
- **Server-Sent Events** (`GET /api/realtime/events/:eventId`) em vez de WebSockets: o fluxo é só servidor → browser, funciona sobre HTTP normal, reconecta sozinho e passa pelo Nginx com `proxy_buffering off`.
- **Fonte dos sinais:** a outbox (escrita na mesma transação do facto de negócio) → worker → Redis Pub/Sub `vn:events:<organizationId>`. Cada processo da app mantém **uma** ligação de subscrição partilhada, com subscrição por organização por contagem de referências.
- **Só sinais, nunca dados:** o SSE envia `{ topic }` (`order.paid`, `checkin.accepted`) filtrado pelo evento; a página faz `router.refresh()` (debounce 1,5 s) e relê os números do PostgreSQL com as permissões normais. Nenhum dado pessoal passa pelo canal.
- **Segurança:** sessão obrigatória com `dashboard.read`; o evento tem de pertencer à organização da sessão; rate limit de ligações por utilizador; cada ligação fecha ao fim de 5 min e o browser reconecta, revalidando a sessão; limite de 500 ligações por processo.
- **Degradação:** se o SSE falhar (Redis, proxy, limite), o cliente passa a polling a cada 10 s e mostra "Atualização periódica"; com SSE ativo, um refresh de segurança a cada 60 s.

## Evidência
No browser: check-in feito por `fetch` na própria página → contador "Entradas validadas" 1 → 2 em 3,7 s sem recarregar (o polling estava inativo nesse intervalo). Pedidos sem sessão → 401.

## Consequências
+ Latência de segundos para os dashboards sem carga de polling constante.
− Uma ligação HTTP aberta por dashboard; o limite por processo e a instância única (ADR-0006) definem a capacidade — medir na VPS.
− Revogação de sessão só corta um SSE já aberto na reconexão seguinte (≤ 5 min); os dados em si continuam protegidos porque cada refresh volta a validar a sessão.
