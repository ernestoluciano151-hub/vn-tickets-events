# ADR-0024 — Instalação num servidor partilhado, atrás do Caddy e da Cloudflare

**Estado:** aceite · **Data:** 2026-12-24 · Completa o ADR-0022 (deploy) e o ADR-0023 (limites por IP).

## Contexto
O titular escolheu instalar no VPS da Contabo que já serve o VN INVOICE (Ubuntu 24.04, 6 vCPU, 11 GB de memória, sem swap), em `tickets.vninvoice.co.ao`. Nesse servidor:
- as portas 80 e 443 são de um **Caddy** do VN INVOICE, que trata dos certificados;
- a porta 3000 é da aplicação do VN INVOICE;
- a **Cloudflare** está à frente, por isso as ligações chegam com os endereços dela e não com os dos visitantes.

O modelo anterior supunha um servidor só para esta app, com o Nginx nas portas 80 e 443.

## Decisão

### O Nginx passa para trás do Caddy, em contentor
`Cloudflare → Caddy (HTTPS) → Nginx (127.0.0.1:3180) → app`

- O Caddy ganha um bloco novo e continua a ser o único a receber o público. O VN INVOICE não passa a depender de nada do VN Tickets.
- O Nginx mantém o que o Caddy não faz sem módulos extra: os limites de pedidos por IP (ADR-0023). Também mantém os registos sem tokens e o bloqueio de `/api/internal/`.
- **Rejeitado:** substituir o Caddy pelo Nginx (mexia num serviço em produção sem necessidade); ligar o Caddy diretamente à app (perdia os limites); um Caddy próprio com módulo de limites (imagem à medida para manter).

As regras ficam num só sítio (`deploy/nginx/http.conf` e `server.conf`), usadas nos dois modos. Só mudam os ficheiros que as incluem.

### IP do visitante
O Caddy só aceita o `CF-Connecting-IP` a ligações vindas dos endereços da Cloudflare, e **substitui** o `X-Forwarded-For` por esse IP. O Nginx lê-o dali e a app continua com `TRUST_PROXY_HOPS=1`. Quem se ligue diretamente ao servidor conta com o seu próprio IP, escreva o que escrever nos cabeçalhos.

### Um interruptor
`PROXY_HOST_PORT` no `.env` liga o Nginx em contentor. `setup-env --production --behind-proxy` preenche-o, e o `deploy.sh` valida as regras do Nginx **antes** de construir, arranca-o depois da app e recarrega-o a cada atualização.

### Recursos
A app, o worker, o PostgreSQL e o Nginx têm tetos de memória e processador, para um pico de vendas não parar o VN INVOICE. Os valores são um ponto de partida, a rever com o teste de carga.

### Registos de erros do Nginx
As mensagens de nível `error` do Nginx (limite excedido, app sem resposta) incluem o endereço completo do pedido, com os tokens de `/convite`, `/recuperar` e `/pedido`. O ADR-0022 só tinha tratado o registo de acessos. O registo de erros passa a `crit` nos dois modos; esses casos continuam visíveis no registo de acessos pelo estado 429 ou 502.

## Ensaio
Num computador, com um clone limpo e projeto Docker próprio, o **Caddyfile de produção do VN INVOICE** com o bloco novo, e contentores a simular a Cloudflare (com um endereço da lista dela) e um visitante direto:

| Verificação | Resultado |
|---|---|
| IP do visitante pela Cloudflare, com `X-Forwarded-For` forjado | O Nginx e a app veem o IP certo (IPv4 e IPv6) |
| Ligação direta com `CF-Connecting-IP` forjado | Conta o IP da ligação |
| Limite de `/entrar` | Recusa um visitante sem afetar outro |
| Registo, sessão, evento, tempo real (SSE) e login errado, por HTTPS | Passam |
| Tokens nos registos, com a app parada e com o Nginx parado | Nenhum |
| Sites do VN INVOICE no mesmo Caddy, com o VN Tickets parado | Respondem (com uma página de substituição) |
| Regra do Nginx inválida | A atualização para antes de construir; a versão em uso não muda |
| Atualização e regresso | Cerca de 8 s e 4 s de interrupção |
| App recriada com outro endereço interno | O Nginx encontra-a sem reiniciar |

## Riscos que ficam
- **As duas aplicações partilham a máquina.** Uma avaria ou um reinício do servidor para ambas.
- **A construção da imagem não tem teto de recursos.** Sem swap, pode levar o sistema a terminar processos do VN INVOICE. Criar swap antes da primeira instalação e atualizar fora das horas de uso.
- **Ligar o bloco no Caddy interrompe o VN INVOICE uns segundos**, porque o contentor tem de ser recriado.
- **A lista de endereços da Cloudflare é mantida à mão** no Caddyfile do VN INVOICE.
- O ensaio usou os endereços da Cloudflare numa rede simulada. Falta confirmar no servidor real, com o domínio e o certificado verdadeiros.
