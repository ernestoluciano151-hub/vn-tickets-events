# ADR-0023 — Limites de pedidos com muitos compradores no mesmo IP

**Estado:** aceite · **Data:** 2026-12-24 · Altera os limites dos ADR-0012 (cupões) e ADR-0014 (reembolsos). Responde ao risco assinalado no ADR-0022.

## Contexto
Os operadores móveis põem muitos clientes atrás do mesmo IP público (CGNAT). Não sabemos quantos, por isso nenhum limite pode depender desse número. Com os limites anteriores, a 16.ª compra num minuto vinda do mesmo IP era recusada, fosse de quem fosse.

Os mesmos limites também protegiam mal:
- **Retenção de lugares.** 15 compras por minuto × 15 minutos de reserva × 20 bilhetes = **4500 lugares presos** por um só IP, sem pagar nada.
- **Cupões.** O checkout também diz se um código existe. Os 20 códigos por 10 minutos da pré-visualização somavam-se a 150 pelo checkout.

### Limites por IP existentes

| Regra | Antes | Afeta compradores? | Decisão |
|---|---|---|---|
| `checkout:ip` | 15/min | **Sim** | alterado |
| `coupon-preview:ip` | 20/10 min | **Sim** | alterado |
| `mockpay:ip` (simulador) | 20/min | **Sim** | alterado |
| `refund-request:ip` | 20/h | **Sim**, por exemplo num evento cancelado | alterado |
| `login:ip`, `mfa:ip`, `stepup:ip` | 30, 30 e 20 por 15 min | Não | igual |
| `pwreset:ip`, `pwreset-set:ip` | 10 e 20 por 15 min | Não | igual |
| `invite-accept:ip` | 20/15 min | Não | igual |
| `register:ip` | 5/h | Não (organizadores) | igual |
| Nginx `vn_general` | 20/s, pico 40 | **Sim** (todas as páginas) | páginas do comprador saem para `vn_public` |
| Nginx `vn_auth`, `vn_checkin` | 10/min, 30/s | Não | igual |
| Nginx `vn_webhooks` | 10/s, pico 20 | Indiretamente (confirmação do pagamento) | igual; rever com o provider real |

As restantes regras usam utilizador, dispositivo de portaria, pedido ou convite como chave.

## Decisão

### 1. Sessão de compra anónima
Ao abrir `/e/…`, o `proxy.ts` emite um cookie assinado (`vn_buyer`, `HttpOnly`, 24 h) com um identificador aleatório. Não identifica ninguém, não dá acesso a nada e não fica guardado no servidor. Serve para distinguir browsers atrás do mesmo IP. **Sem sessão válida aplicam-se por IP os limites antigos**, por isso um programa que só envia formulários não ganha nada.

### 2. Velocidade

| | Por sessão | Sem sessão, por IP | Teto por IP |
|---|---|---|---|
| Compra | 10/min | 15/min | 300/min |
| Pré-visualização de cupão | 20/min | 15/min | 300/min |
| Simulador de pagamento | 10/min por pagamento | — | 300/min |

- **300 por minuto são 5 compras por segundo**, o ritmo total com que o servidor foi ensaiado (ADR-0022). Abaixo disso, um IP não é recusado por velocidade; acima, o limite seria o próprio servidor.
- A regra da sessão é verificada primeiro. Um browser em ciclo é recusado sem gastar o teto que partilha com os outros.
- Em IPv6 conta o /64, porque um cliente pode mudar de endereço dentro dele.

### 3. Reservas por pagar
A retenção de lugares deixa de depender da velocidade. Dentro da transação do checkout, e com o lote já bloqueado, contam-se as reservas **por pagar** nesse evento:

| Chave | Limite |
|---|---|
| Sessão de compra | 3 pedidos e 40 bilhetes |
| Email do comprador | 3 pedidos e 40 bilhetes |
| IP, por lote | um quarto do lote; nos lotes pequenos 40 lugares, sem passar de metade |

- Quem paga liberta logo a sua parte, por isso uma multidão a comprar avança e um atacante fica parado.
- 3 pedidos deixam o comprador voltar atrás e mudar a quantidade; 40 bilhetes são dois pedidos no máximo permitido.
- **Porquê um quarto:** se todos os compradores estiverem no mesmo IP e demorarem em média *T* a pagar, o lote vende-se em cerca de 4 × *T*. Com uma fração menor, a espera cresce. Com uma maior, bastam menos IPs para prender o lote inteiro.
- A primeira compra de um IP num lote passa sempre, mesmo que o lote seja muito pequeno.

O pedido guarda um HMAC do IP e da sessão, diferente em cada evento, e **apaga-o quando é pago, cancelado ou expira**. A migração só acrescenta duas colunas opcionais, compatíveis com a versão anterior.

### 4. Cupões: contam só os códigos errados
A pré-visualização e o checkout partilham a contagem: 10 por sessão, 20 por IP sem sessão e 100 por IP em cada evento, a cada 10 minutos. Um código válido usado por muita gente no mesmo IP não gasta nada. Atingido o limite, o comprador pode continuar sem cupão.

Por IP e por evento passam de 170 tentativas em 10 minutos (20 + 150) para 100. Um código de 5 caracteres aleatórios (36⁵ ≈ 60 milhões) levaria cerca de 11 anos a percorrer a partir de um IP. Códigos previsíveis, como `VERAO10`, continuam a poder ser adivinhados: protegem-se com o limite de utilizações.

### 5. Pedido de reembolso
Por IP contam só os acessos recusados (20/h). O limite por pedido mantém-se (5/h).

### 6. Nginx
`vn_public`: 60 pedidos/s por IP, com pico de 300, só para `/`, `/e/`, `/pedido/` e `/pagamento-simulado/`.
- 60/s fica abaixo dos cerca de 75/s do ensaio (50 visitas + 5 compras × 5 pedidos), para um só IP não ocupar a app toda.
- 40 pedidos passam logo, como antes, e os outros 260 **esperam** no máximo 4,4 s em vez de receberem um 429.
- `/convite`, `/entrar/verificar`, `/admin`, `/app` e o resto continuam na zona antiga.

## Verificação
- 23 testes novos. Entre eles: 120 compradores no mesmo IP compram e pagam no mesmo minuto; um atacante que muda de sessão e de email a cada pedido, em paralelo, não passa de um quarto do lote; a adivinhação de cupões para nos limites acima.
- Nginx 1.24 real com HTTPS e um só IP, 5 compras e 20 visitas por segundo: 229 compras, nenhuma recusada.
- 250 aberturas da página ao mesmo tempo, no mesmo IP: a configuração antiga recusou 205; a nova respondeu a todas, em três repetições, no máximo em 3,2 s.
- Com 100 pedidos imediatos em vez de 40, a app recusou 21 ligações nesse pico. O ensaio correu num Mac e a causa não foi confirmada; ficou o valor mais baixo.
- `nginx -t` nas versões 1.24 e 1.28.
- Com 4500 reservas pendentes do mesmo IP, a consulta da quota demorou 7 ms. Não foi preciso um índice novo.

Os tempos são de um computador partilhado e não representam o servidor final.

## Consequências
+ Compradores legítimos no mesmo IP deixam de ser recusados até ao ritmo com que o servidor foi ensaiado.
+ Um IP deixa de poder prender um lote inteiro (exceto lotes tão pequenos que uma só compra os esgota).
− Quatro IPs, a mudar de sessão e de email, ainda prendem um lote durante 15 minutos. Travar isso exige outra coisa: fila de espera, verificação do email ou desafio anti-robô.
− Um atacante no mesmo IP que os compradores pode gastar a quota de reservas desse IP. Os compradores dos outros IPs não são afetados.
− Quem souber o email de alguém pode ocupar as 3 reservas desse email num evento, até expirarem. O comprador pode usar outro email.
− A quota por sessão e por email é exata em cada lote. Compras simultâneas em lotes diferentes podem passá-la por pouco.
− O Nginx conta IPv6 por endereço e não por /64; os limites da app cobrem esse caso.

## Alternativas rejeitadas
- **Só subir o limite por IP.** Multiplicava na mesma proporção os lugares que um atacante prende.
- **Trocar o IP pela sessão.** Quem apaga o cookie ficava sem limite nenhum.
- **Aumentar a quota de um IP à medida que paga.** Num IP partilhado, um atacante usaria o crédito dos compradores legítimos, e seria preciso guardar a origem dos pedidos pagos.
- **Bloquear cupões em todo o evento depois de muitos erros.** Qualquer pessoa poderia desligar os cupões de um organizador.
