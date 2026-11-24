# ADR-0005 — Segurança HTTP e CSP

**Estado:** aceite · **Data:** 2026-11-24

## Decisão
- **CSP com nonce** gerado por pedido em `src/proxy.ts`: `script-src 'self' 'nonce-…' 'strict-dynamic'`; `object-src 'none'`; `base-uri 'self'`; `frame-ancestors 'none'`; `form-action 'self'`.
- `style-src 'self' 'unsafe-inline'`: necessário para estilos inline do React/Next e fontes; risco aceite (injeção de CSS tem impacto muito inferior ao de scripts).
- Cabeçalhos estáticos em `next.config.ts`: `X-Content-Type-Options`, `X-Frame-Options: DENY`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy` (câmara apenas `self`, para o leitor de QR), `Cross-Origin-Opener-Policy`.
- **HSTS** só em produção (evita fixar HTTPS em `localhost`).
- `poweredByHeader: false`; o Nginx esconde a versão (`server_tokens off`).
- IP do cliente: só se confia em `X-Forwarded-For` até `TRUST_PROXY_HOPS` saltos (Nginx substitui o cabeçalho).
- Os protótipos Stitch usam Tailwind por CDN e scripts inline — **não** foram copiados.

## Consequências
+ Mitigação forte de XSS por script; clickjacking bloqueado.
− Páginas com nonce não podem ser estáticas/cacheadas em CDN — aceitável para este produto.
