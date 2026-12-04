# ADR-0002 — Autenticação, sessões e super-admin

**Estado:** aceite · **Data:** 2026-11-24

## Decisão
- **Passwords:** Argon2id (`@node-rs/argon2`, m=19456 KiB, t=2, p=1 — parâmetros mínimos OWASP). Mínimo 12 caracteres. Login com tempo equalizado (hash fictício quando o email não existe) e mensagem genérica.
- **Sessões opacas** em BD (não JWT): token aleatório de 32 bytes no cookie; só o `sha256` é guardado. Expiração por inatividade 12h (deslizante) e absoluta 7 dias. Revogação imediata (logout, futuro "terminar todas as sessões").
- **Cookie:** `__Host-vn_session` em produção (`Secure`, `Path=/`, sem `Domain`), `HttpOnly`, `SameSite=Lax`.
- **Contexto de organização** guardado na sessão (`activeOrganizationId`); o papel é sempre relido de `memberships`.
- **Super-admin:** flag `users.is_super_admin`, **separada** dos papéis de organização. Não herda acesso a dados de tenants por omissão; a área de plataforma (e 2FA obrigatório) fica por implementar.
- **Rate limiting** no login e registo (Redis, por IP e por email).

## Consequências
+ Revogação simples e auditável; sem segredos de assinatura de sessão a rodar.
− Uma leitura à BD por pedido autenticado (mitigado por `cache()` por pedido e índice único em `token_hash`).
− Recuperação de password pendente (depende de fornecedor de email). A 2FA e a área de plataforma foram implementadas no ADR-0011.
