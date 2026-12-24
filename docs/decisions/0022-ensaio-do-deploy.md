# ADR-0022 — Ensaio do deploy: versões, regresso e backups cifrados

**Estado:** aceite · **Data:** 2026-12-24 · Completa o ADR-0006 (instância única), o ADR-0010 (CI) e o ADR-0015 (monitorização).

## Contexto
O guia `docs/DEPLOYMENT.md` nunca tinha sido executado. Ensaiou-se num computador, a partir de um clone limpo, com projeto Docker, portas e volumes próprios, Nginx 1.24 com HTTPS (certificado local) e só dados fictícios. O ensaio encontrou:

1. **Um defeito grave na aplicação** (abaixo), que não aparecia nos testes nem na utilização normal.
2. O modelo do Nginx não arrancava no Ubuntu 24.04: `http2 on;` só existe a partir da versão 1.25.1.
3. O log do Nginx escondia os tokens de `/convite` e `/pedido`, mas não os de `/recuperar/<token>`, que permitem mudar uma password.
4. `npm run setup:env` exigia Node e dependências no servidor, e gerava valores de desenvolvimento.
5. A imagem tinha sempre a mesma etiqueta: cada construção apagava a versão anterior e não havia regresso.
6. Os backups ficavam em claro.

## Decisão

### Formulários: identificadores em campos escondidos
Sete formulários usavam `useActionState(acao.bind(null, id), …)`. Num envio **sem JavaScript**, o React compara a ação do formulário com a que acabou de correr. Se ela tiver argumentos ligados ainda por resolver, suspende e volta a renderizar. Como o `bind` estava no render, cada tentativa criava outra ação por resolver, e o ciclo não acabava, nem quando o cliente se desligava. **Um só pedido ocupava um núcleo do servidor até ao reinício**, e dois dos formulários (pedido de reembolso e aceitação de convite) não exigem conta.

Os identificadores passam a campos escondidos, como nos restantes formulários. Isto não muda a autorização: os argumentos ligados também vinham do cliente, e o servidor continua a validar cada um. Uma regra de lint (`no-restricted-syntax`) impede o regresso do padrão.

### Uma etiqueta por versão, com regresso
- `VN_VERSION` (o commit) etiqueta as imagens da app e das migrações. `scripts/deploy.sh update` constrói, faz backup, migra, troca e espera que fique saudável. Só depois grava a versão no `.env`.
- `scripts/deploy.sh rollback <versão>` volta a uma imagem já construída. **Não mexe na base de dados**, por isso as migrações têm de ser compatíveis com a versão anterior.
- O regresso não é automático: quem atualiza vê o erro e o comando a correr.

### Backups cifrados com `age`
- Cifra de chave pública: o servidor só tem a chave que cifra (`BACKUP_AGE_RECIPIENT`). Quem ficar com os ficheiros não os lê.
- Rejeitado: cifra simétrica (a chave teria de estar no servidor) e GPG (gestão de chaves mais complexa para o mesmo fim).
- O ficheiro em claro só existe durante a validação, numa pasta 700, e é apagado mesmo em caso de erro. O restauro decifra em fluxo e confirma a chave e o ficheiro inteiro antes de criar a base.

### Teste de carga
`deploy/load/checkout-checkin.js` (k6) faz compras completas e valida cada bilhete duas vezes. Recusa arrancar sem `ALLOW_WRITES=sim`.

## Verificação (24 de dezembro de 2026)
- Primeiro deploy de uma base vazia, atualização, regresso, e atualização para uma versão que não arranca (a versão em uso não mudou e o regresso repôs o serviço).
- Interrupção medida pelo Nginx durante a troca: 5,3 s.
- Percurso por HTTPS sem JavaScript: registo, evento, lote, portaria, cupão, convite, compra, pagamento simulado, bilhete, check-in aceite e repetição recusada. Os sete formulários também no browser, com JavaScript.
- Super-admin atribuído dentro do contentor, 2FA ativada e entrada em `/admin`.
- Backup cifrado e restaurado com contagens iguais; recusados: sem chave, chave errada, ficheiro truncado e base já existente.
- k6 a 5 compras e 50 visitas por segundo: sem falhas nem entradas duplas. Os tempos **não** são representativos: computador partilhado com outros programas.

## Consequências
- O alojamento, o domínio, os certificados, o destino off-site e o teste de carga no servidor real continuam por fazer e dependem de autorização.
- **Limites por IP a rever antes do primeiro evento grande:** 15 compras por minuto e 20 pedidos por segundo por IP. Os operadores móveis põem muitos clientes atrás do mesmo IP, e compradores legítimos podem ser recusados na abertura das vendas.
