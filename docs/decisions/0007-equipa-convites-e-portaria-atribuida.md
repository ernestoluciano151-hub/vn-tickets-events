# ADR-0007 — Equipa: convites sem email e portaria atribuída

**Estado:** aceite · **Data:** 2026-11-25

## Contexto
O organizador precisa de dar acesso a operadores de portaria, chefes de recinto e financeiros (referência visual: `equipa_de_portaria_permiss_es_qr`). Ainda não há fornecedor de email aprovado. O protótipo sugere "PIN provisório" e credenciais partilhadas — rejeitado: credenciais partilhadas impedem auditoria individual e revogação seletiva.

## Decisão
- **Convite por link de uso único** (`/convite/<token>`), partilhado manualmente pelo organizador (copiar, partilha nativa do telemóvel ou QR Code no ecrã). Token aleatório de 32 bytes; só o `sha256` é guardado; expira em 72 h; um novo convite para o mesmo email revoga o anterior; índice único parcial garante um convite pendente por (organização, email).
- **Cada pessoa tem conta própria** e define a sua password (≥ 12). Se o email já tiver conta, o convite só é aceite com a **password atual** — o link sozinho nunca dá acesso a uma conta existente.
- **Aceitação atómica:** `UPDATE … WHERE accepted_at IS NULL AND revoked_at IS NULL AND expires_at > now()`; 8 aceitações concorrentes → 1 vence (teste).
- **Portaria atribuída** (`memberships.assigned_gate_id`, só para `GATE_CHIEF`/`GATE_OPERATOR`): o servidor força essa portaria em `validateTicket`; leituras noutra portaria são recusadas como `GATE_NOT_AUTHORIZED` e registadas. A UI do terminal mostra só essa portaria.
- **Suspensão** (`memberships.suspended_at`): termina de imediato as sessões nessa organização e `resolveSession` ignora memberships suspensas. **Remoção** apaga a membership; o histórico (check-ins, auditoria) mantém-se.
- **Regra de segurança:** a organização mantém sempre pelo menos um organizador ativo; ninguém altera a própria função, nem se suspende ou remove. Mutações da equipa são serializadas por organização (`SELECT … FOR UPDATE` na organização).
- **Auditoria:** `member.invited`, `member.joined`, `member.updated`, `member.suspended`, `member.reactivated`, `member.removed`, `member.sessions_revoked`, `member.invitation_revoked`.
- Rate limiting: criação de convites por utilizador; aceitação por IP e por token.

## Consequências
+ Responsabilização individual por cada leitura; revogação de uma pessoa sem afetar as outras.
+ Funciona sem fornecedor de email; quando existir, o mesmo convite passa a ser enviado por email.
− O link é uma credencial temporária: quem o intercetar antes da pessoa pode criar a conta. Mitigações: uso único, 72 h, revogável, aviso na UI, e o Nginx mascara `/convite/<token>` e `?k=` nos access logs.
− "PIN de turno" e emparelhamento de dispositivos (modelo `Device`) ficam para a fase de check-in offline.
