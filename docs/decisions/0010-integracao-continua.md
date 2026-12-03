# ADR-0010 — Integração contínua (GitHub Actions)

**Estado:** aceite · **Data:** 2026-12-01

## Decisão
- **Workflow único** `.github/workflows/ci.yml`. Corre em cada pull request, em cada push para `main` e quando é lançado à mão.
- **Runners alojados pelo GitHub** (`ubuntu-24.04`). Como o repositório é privado, as execuções gastam minutos da conta. Para poupar, uma execução de PR é cancelada quando chega um commit novo.
- **Nenhum segredo do repositório.**
  - Cada execução gera um `.env` efémero com valores aleatórios (`npm run setup:env`), que nunca são impressos.
  - O PostgreSQL e o Redis sobem pelo mesmo `docker-compose.yml` do desenvolvimento, o que inclui a base `*_test` e o `pgcrypto`.
  - O runner é descartado no fim da execução, e com ele o `.env` e os dados.
- **Job `verify`** (Node 24, a mesma versão da imagem de produção) corre por esta ordem:
  1. `npm ci`;
  2. lint;
  3. typecheck;
  4. testes unitários;
  5. testes de integração, contra o PostgreSQL e o Redis reais;
  6. migrations aplicadas de raiz a uma base vazia, seguidas de `prisma migrate diff --exit-code` contra o `schema.prisma`; falha se o schema tiver alterações sem migration;
  7. `next build`;
  8. build do worker da outbox.
- **Job `docker`.** Constrói a imagem de produção (alvo `runner`) **sem a publicar**. O cache de camadas fica no cache do GitHub Actions.
- **Endurecimento.**
  - `permissions: contents: read`.
  - O checkout não guarda credenciais (`persist-credentials: false`).
  - As actions de terceiros estão fixadas por SHA de commit, com a versão em comentário.
- **Fora do âmbito.**
  - Deploy (continua manual e sujeito a autorização, ver `DEPLOYMENT.md`).
  - Publicação de imagens num registo.
  - Testes E2E em browser: o E2E offline exige build de produção e Chromium com service workers, e fica para uma fase seguinte.

## Evidência
Simulei o job `verify` localmente, passo a passo, num clone limpo, com um projeto compose e portas isolados.
- `npm ci`, `setup:env` e o `docker compose up --wait` correram sem erros.
- O lint e os tipos passaram.
- Passaram 29 testes unitários e 48 de integração.
- Todas as migrations se aplicaram a uma base vazia e o diff não encontrou diferenças (exit 0).
- Contraprova: com uma coluna acrescentada ao schema sem migration, o diff falha (exit 2).
- O `next build` e o build do worker passaram.

A simulação mostrou ainda um cuidado necessário: exportar o `.env` inteiro na shell põe `NODE_ENV=development` no ambiente, e isso faz falhar o `next build` em `/_global-error`. Por isso o passo das migrations lê apenas o `DATABASE_URL`.

A primeira execução real no GitHub é a prova definitiva.

## Consequências
+ Cada PR mostra se o lint, os tipos, os testes, as migrations, o build e a imagem Docker passam, antes do merge.
+ Não há segredos a gerir nem a rodar para o CI.
− Os minutos consumidos contam para a quota do plano GitHub. Uma execução completa deve rondar 5–10 min, porque os dois jobs correm em paralelo.
− Para o CI bloquear merges, é preciso ativar a proteção do ramo `main` com o check obrigatório. É uma definição do repositório e fica para o titular decidir.
− As versões das actions fixadas por SHA têm de ser atualizadas à mão, ou com o Dependabot se for ativado.

## Alternativas rejeitadas
- **Service containers do GitHub Actions** em vez do docker compose: obrigariam a declarar palavras-passe fixas no YAML e a duplicar a configuração do compose (base de testes, extensões). O compose mantém o CI igual ao desenvolvimento.
- **Segredos do repositório para o CI:** desnecessários, porque nenhum passo chama serviços externos e valores aleatórios bastam.
- **Runner próprio na VPS:** misturaria código de PRs com a máquina de produção, o que é um risco de segurança, e não traz ganho nesta fase.
