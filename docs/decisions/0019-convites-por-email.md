# ADR-0019 — Convites da equipa por email

**Estado:** aceite · **Data:** 2026-12-17 · Completa o ADR-0007 (convites sem email) com a fila de emails do ADR-0018.

## Contexto
No ADR-0007 o convite era um link de uso único que o organizador copiava ou mostrava por QR Code e enviava à pessoa por outro meio. O token era aleatório e só o seu SHA-256 ficava guardado, por isso o link só existia na resposta da criação: não podia ser enviado mais tarde por email. O ADR-0018 criou a fila de emails, que gera o conteúdo e os links no momento do envio.

## Decisão
- **Token derivado:** o token do convite passa a ser `<id>.<HMAC(ORDER_ACCESS_SECRET, "invitation:" + id)>`, com o mesmo formato dos links de recuperação de password e uma finalidade própria. A BD continua a guardar só o SHA-256 do token. A aceitação não muda: procura pelo hash, verifica uso, revogação e validade. Os convites antigos (token aleatório) continuam a funcionar até expirarem.
- **Email na mesma transação do convite:** `createInvitation` põe a mensagem `TEAM_INVITATION` na fila (chave `team-invitation:<id>`). O worker gera o link ao enviar. Se o convite tiver sido aceite, revogado ou substituído, se tiver expirado ou se a organização estiver suspensa, o email não sai (fica `FAILED` com o motivo).
- **O link e o QR Code continuam a aparecer na criação**, para quando a pessoa está ao lado (portaria). Em modo simulado o ecrã avisa que o email não chega à pessoa.
- **Reenviar email** em cada convite pendente:
  - só para quem tem `member.manage` e só na própria organização;
  - envia o mesmo link (o token deriva do id, por isso não se cria um novo convite);
  - se já houver um envio por fazer, não acrescenta outro;
  - convite expirado: recusa ("revogue-o e crie um novo");
  - limite de 5 por convite por hora; fica na auditoria (`member.invitation_resent`).
- A lista de convites pendentes mostra o estado do último email (por enviar, enviado, falhou).
- Na caixa de correio da plataforma, ver o conteúdo de um convite fica na auditoria (`platform.email_viewed`), como os outros emails com links de acesso.

## Segurança
- Quem tem `ORDER_ACCESS_SECRET` e acesso à BD consegue montar links de convites pendentes. É o mesmo risco que já existe para os links de pedidos e de recuperação de password (ADR-0018), e o segredo já dá esse poder. Rodar o segredo invalida os links pendentes; o organizador cria convites novos.
- A finalidade no HMAC impede usar um token de recuperação como convite e vice-versa (testado).
- Revogar ou substituir o convite invalida o link de imediato, incluindo o que está no email.

## Verificação
- **Testes de integração (5 novos e os testes da equipa e das subscrições ajustados):**
  - o email leva exatamente o link devolvido na criação; a fila não guarda o token; o nome é escapado no HTML; o link aceita o convite uma vez e, depois, o email já não é entregue;
  - tokens com outro segredo, outra finalidade ou adulterados são recusados;
  - convite revogado antes do envio: o email não sai;
  - reenvio: não duplica um envio por fazer, é auditado, respeita a organização e as permissões, recusa convites expirados; o estado aparece na lista;
  - um convite novo para o mesmo email invalida o link anterior.
- **No browser (build de produção, com o worker):**
  - convite criado com o aviso de modo simulado, o QR Code e o link;
  - o worker enviou o email; a lista mostra "Email enviado";
  - "Reenviar email" envia de novo, e um segundo clique imediato responde "O email já está a ser enviado";
  - o link do email abre a página do convite;
  - depois de revogar, o mesmo link mostra "Convite indisponível";
  - 375 px sem transbordo (corrigida também a grelha das portarias, que transbordava); sem erros.

## Consequências
+ O organizador deixa de ter de copiar e enviar links à mão quando houver fornecedor de email.
− Em modo simulado nada chega à pessoa: continua a ser preciso partilhar o link ou o QR Code.
