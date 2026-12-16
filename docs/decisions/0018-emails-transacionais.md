# ADR-0018 — Emails transacionais e recuperação de password (modo simulado)

**Estado:** aceite · **Data:** 2026-12-16 · Completa o ADR-0002 (autenticação), o ADR-0004 (pedidos), o ADR-0014 (reembolsos), o ADR-0016 (levantamentos) e o ADR-0017 (subscrições).

## Contexto
A recuperação de password e o envio dos bilhetes estavam bloqueados por falta de um fornecedor de email aprovado. Os avisos dos ADR-0016 e 0017 (fim do experimental, renovação recusada, levantamento pago ou recusado) só eram visíveis dentro da aplicação. O prompt mestre proíbe inventar credenciais ou contactar serviços externos sem autorização; os pagamentos já seguem o padrão de porta com adaptador simulado.

## Decisão

### Fila na base de dados, envio pelo worker
- `email_messages` é a própria fila. A linha é criada **na transação do facto de negócio** (pagamento confirmado, reembolso concluído, levantamento pago…): o email existe se e só se o facto existe.
- `dedupe_key` única (ex.: `order-tickets:<orderId>`) e inserção com `ON CONFLICT DO NOTHING`. Um webhook repetido ou um varrimento repetido do worker não duplica emails e não aborta a transação.
- O worker envia a cada 5 segundos:
  - reserva as mensagens com `FOR UPDATE SKIP LOCKED` e uma reserva de 5 minutos, por isso dois processos nunca entregam a mesma mensagem;
  - envia **fora de qualquer transação**, com o id da mensagem como chave de idempotência para o fornecedor;
  - falha temporária: nova tentativa após 1 min, 5 min, 15 min, 1 h, 3 h, 6 h e 12 h; à 8.ª falha fica `FAILED`;
  - recusa definitiva do fornecedor (endereço inválido): `FAILED` de imediato;
  - sem fornecedor (`EMAIL_MODE=live` sem adaptador): não toca na fila; as mensagens ficam `PENDING` e o alerta dispara.
- Entrega pelo menos uma vez: se o processo morrer entre o envio e a gravação, a mensagem volta a ser enviada com a mesma chave.

### A fila não guarda corpos nem segredos
- A linha guarda o modelo, o destinatário, o assunto e identificadores (`params`, ex.: `{ orderId }`). **O conteúdo é gerado no momento do envio**, a partir do estado atual.
- Os links com token não são guardados:
  - bilhetes: o link do pedido já é `HMAC(ORDER_ACCESS_SECRET, orderId)` (ADR-0004);
  - recuperação de password: o token é `<id>.<HMAC(ORDER_ACCESS_SECRET, "password-reset:" + id)>`. O prefixo separa-o dos links de pedidos; a BD guarda só o pedido (`password_resets`), sem hash nem token. Quem lê a BD não consegue montar um link.
- Rodar `ORDER_ACCESS_SECRET` invalida os links de pedidos e de recuperação pendentes. Isto é aceitável: as recuperações duram 60 minutos e os compradores podem pedir o link ao organizador.
- Todo o texto vindo de utilizadores (nomes, títulos, motivos) é escapado no HTML. Cada email tem também versão de texto simples.

### Recuperação de password
- `/recuperar`:
  - a resposta é sempre a mesma, exista ou não a conta;
  - limites por IP (10 em 15 min) e por email (3 por hora, chave com hash);
  - um pedido novo invalida os anteriores.
- O link funciona **uma vez** e expira em **60 minutos**. O consumo é um `UPDATE … WHERE used_at IS NULL AND expires_at > now()`, por isso dois envios simultâneos não mudam a password duas vezes.
- Definir a password:
  - termina todas as sessões e desafios de login;
  - invalida outros links;
  - envia o aviso "A sua password foi alterada";
  - fica na auditoria (`auth.password_reset`, com o número de sessões terminadas).
- **A verificação em dois passos mantém-se.** O próximo login continua a pedir o código; a recuperação da 2FA continua a ser feita pelos códigos de recuperação (ADR-0011).
- Se o link expirar ou for substituído antes de o worker o enviar, a mensagem fica `FAILED` ("O link expirou…") em vez de entregar um link morto.
- A página do link usa `referrer: no-referrer`. O token aparece no caminho do URL, por isso fica nos logs de acesso do Nginx, como já acontece com os links dos pedidos (`?k=`). É uma limitação aceite: o token é de uso único e curto.

### Emails enviados
| Modelo | Quando | Para |
|---|---|---|
| Bilhetes do pedido | pagamento confirmado | comprador |
| Reembolso concluído / recusado (com motivo) | reembolso confirmado pelo provider / recusa da equipa | comprador |
| Recuperação de password, Password alterada | pedido / nova password | utilizador |
| Fim do experimental | 7 dias e 1 dia antes, sem plano subscrito | organizadores |
| Renovação recusada, Subscrição terminada | worker das subscrições | organizadores e responsáveis financeiros |
| Levantamento pago / recusado | decisão da plataforma | organizadores e responsáveis financeiros |

- Os avisos às organizações vão a cada membro ativo com o papel certo (membros suspensos não recebem), uma mensagem por pessoa.
- O conteúdo é verificado no envio: um aviso de fim do experimental de uma organização que entretanto subscreveu já não sai.
- **Fora desta versão:** convites para a equipa (o token do convite só existe uma vez e é partilhado à mão, ADR-0007), confirmação do email no registo, preferências de notificação e anexos (PDF ou carteira digital).

### Modo simulado e caixa de correio da plataforma
- `EMAIL_MODE=mock` (por omissão): o adaptador simulado aceita no momento (`mock_email_<id>`); endereços `.invalid` simulam uma recusa.
- `EMAIL_MODE=live` ainda não tem fornecedor: recusa com `INTEGRATION_DISABLED` e nada é enviado.
- **Emails** (`/admin/emails`, só para super-admin com 2FA):
  - lista com estado, tentativas e motivo da falha, mais "Voltar a enviar" para mensagens falhadas;
  - no modo simulado, mostra o conteúdo tal como o destinatário o recebe (texto com links e HTML numa moldura sem scripts). É a "entrega" do modo simulado;
  - ver o conteúdo de um email com acesso (recuperação, bilhetes, reembolsos) fica na auditoria (`platform.email_viewed`);
  - com um fornecedor real, a plataforma vê só o estado.
- A página de recuperação avisa que o envio é simulado. Em produção com `EMAIL_MODE=mock`, quem recupera a password precisa de um super-admin. Isto é intencional até haver fornecedor.

### Monitorização (ADR-0015)
- Contadores do worker: `vn_worker_emails_sent_total`, `vn_worker_email_send_failures_total` e `vn_worker_emails_failed_total`.
- Medidas de estado: `vn_emails_pending_overdue` (por enviar há mais de 15 minutos) e `vn_emails_failed`.
- Alertas `VNEmailsOverdue` e `VNEmailsFailed`, com o primeiro passo no `DEPLOYMENT.md`.

## Verificação
- **Testes unitários (6):** token de recuperação (adulterado, outro segredo, outro id, formatos inválidos, separado dos links de pedidos); escape de HTML; esperas das tentativas.
- **Testes de integração (13, mais as asserções acrescentadas ao teste de renovação das subscrições):**
  - pagamento → um email mesmo com o webhook repetido; envio simulado com o link do pedido válido; nome do comprador escapado;
  - falha temporária com espera e a mesma chave, até `FAILED`; recusa definitiva; sem fornecedor; dois envios simultâneos entregam uma vez;
  - a plataforma vê o conteúdo (auditado) e reenvia; um utilizador sem acesso à plataforma é recusado;
  - recuperação de password:
    - email desconhecido;
    - nova password, sessões terminadas, uso único e aviso;
    - um pedido novo invalida o anterior;
    - links adulterados ou expirados recusados;
    - dois envios simultâneos mudam a password uma vez;
    - um link já usado não é entregue;
  - reembolso recusado com motivo; fim do experimental a 7 dias e a 1 dia, só para organizadores ativos e uma vez por janela;
  - renovação recusada e subscrição terminada avisam o organizador.
- **No browser (build de produção, com o worker a correr):**
  - "Esqueceu-se da password?" leva a `/recuperar` e mostra a resposta genérica com o aviso de modo simulado;
  - o link da mensagem: confirmação diferente recusada, nova password guardada, aviso no login, link recusado à segunda vez;
  - a 2FA continua a ser pedida;
  - compra simulada → email "Os seus bilhetes" com o nome `<teste>` como texto e o link a abrir o pedido com o QR;
  - versão HTML na moldura; auditoria com as etiquetas novas; 375 px sem transbordo; sem erros na consola, no servidor ou no worker.
- O teste de integração do aviso "password alterada" encontrou um erro real: `Intl` não aceita `timeZoneName` com `dateStyle`. A zona passou a ir por extenso.

## Consequências
+ Recuperação de password e bilhetes por email funcionam de ponta a ponta. Ligar um fornecedor é implementar uma porta.
+ Nenhum email se perde nem se duplica por causa de falhas do worker ou de webhooks repetidos, e nenhum segredo fica guardado na fila.
− Em modo simulado nada chega ao destinatário: em produção, sem fornecedor, os compradores só têm o link na página de confirmação.
− Um fornecedor real exige domínio verificado (SPF, DKIM e DMARC), contrato e credenciais, e tratamento de devoluções e queixas (webhooks). Fica por desenhar com a documentação oficial.
− A fila cresce sem limite: a política de retenção (ex.: apagar enviados com mais de 90 dias) fica por decidir.

## Alternativas rejeitadas
- **Guardar o corpo renderizado na fila.** Simples, mas deixaria links de recuperação e de bilhetes na BD.
- **Consumir a outbox do Redis.** Os eventos da outbox são marcados como publicados quando chegam ao Redis; o email precisaria de um segundo cursor. Uma tabela própria na mesma transação é mais simples e auditável.
- **Enviar o email no pedido HTTP.** Uma falha do fornecedor atrasaria ou faria falhar o pagamento, e não haveria novas tentativas.
- **Desativar a 2FA ao recuperar a password.** Transformaria o acesso ao email num caminho para contornar a 2FA.
