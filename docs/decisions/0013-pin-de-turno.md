# ADR-0013 — PIN de turno (troca rápida de operador num terminal partilhado)

**Estado:** aceite · **Data:** 2026-12-08 · Completa o ADR-0009 (check-in offline) e o ADR-0007 (equipa).

## Contexto
Num recinto, o mesmo telemóvel ou tablet passa de mão em mão ao longo do dia. Até aqui, cada terminal offline pertencia a quem o preparou: para trocar de operador era preciso terminar sessão, voltar a entrar com email e password (e 2FA) e preparar o terminal de novo. Na prática, as pessoas acabam a validar com a conta de outro, e a auditoria deixa de dizer quem deixou entrar quem.

O prompt mestre exige: "PIN de operador não pode ser armazenado em texto simples; aplica hashing, rate limiting, expiração/rotação e associação ao dispositivo/portaria quando adequado."

## Decisão

### Terminal partilhado (`/portaria`)
- Um responsável (com `checkin.perform`) prepara o terminal em **Validação & Check-in** (ADR-0009) e escolhe **Usar como terminal partilhado**. O terminal então:
  1. sincroniza;
  2. fecha no servidor o turno de quem o preparou;
  3. marca o terminal como partilhado;
  4. regista o service worker também para `/portaria`;
  5. **termina a sessão pessoal** e abre `/portaria`.
- `/portaria` não usa sessão de ninguém: autentica-se com a **credencial do dispositivo** (ADR-0009). Sem operador de turno, mostra um ecrã bloqueado com a lista de quem tem PIN válido.
- O responsável continua a ser quem preparou o terminal. A sua membership é revalidada em cada pedido, como antes; suspendê-lo inutiliza o terminal.

### PIN
- **Gerado no servidor:** 6 dígitos de um CSPRNG (`randomInt`), com distribuição uniforme. Não é escolhido pelo operador, para não haver PINs óbvios nem reutilizados de outros sítios.
- **Por operador e por evento.** Um único PIN ativo por par (índice único parcial). Gerar outro revoga o anterior (**rotação**).
- **Mostrado uma única vez** a quem o gera, em grupos (`647-674`), para entregar em mão. Não vai para logs, auditoria nem email.
- **Guardado como HMAC-SHA256** sobre `"<id do PIN>:<PIN>"`, com subchave HKDF própria (finalidade `shift-pin`) da `MFA_ENCRYPTION_KEY`, que está no ambiente e não na BD.
  - Com 10⁶ combinações, um hash sem chave seria invertido em segundos por quem tivesse uma cópia da BD; com a chave fora da BD, isso deixa de ser possível.
  - O `id` no HMAC impede copiar o hash de uma linha para outra.
  - A comparação é feita em tempo constante.
- **Expiração:** com o terminal, isto é, no fim do evento + 12 h.
- **Bloqueio:** 5 tentativas erradas seguidas bloqueiam o PIN.
  - O contador é incrementado com um `UPDATE … RETURNING` atómico (testado com 8 tentativas simultâneas: o contador fica em 5).
  - Há CHECKs na BD (`failed_attempts` entre 0 e 5; `locked_at` só com 5).
  - Um acerto repõe o contador a zero. Desbloquear exige um PIN novo.
- **Rate limiting** adicional por terminal: 20 tentativas por 10 min, e 8 por terminal e operador. Isto impede rodar tentativas entre operadores para contornar o bloqueio por PIN.
- **Associação ao dispositivo e à portaria:**
  - o PIN só funciona num terminal preparado para o mesmo evento e organização;
  - o operador tem de ter `checkin.perform`, não estar suspenso e, se tiver portaria atribuída, ela tem de ser a do terminal.
  - Isto é verificado ao abrir o turno **e em cada validação**.

### Quem gere
- Gerir PINs exige **`gate.manage`** (Organizador e Chefe de Portaria), na página **PINs de turno** (`/app/checkin/turnos`).
  - Equipa & Permissões exige `member.manage`, que o chefe não tem; por isso a gestão ficou numa página própria.
- Um chefe com portaria atribuída só gera e revoga PINs de operadores dessa portaria.
- **Revogar** um PIN termina na hora o turno desse operador em qualquer terminal do evento: o terminal bloqueia.
- **Auditoria:**
  - `shift_pin.issued` (indica se substituiu outro), `shift_pin.revoked`, `shift_pin.failed` e `shift_pin.locked`;
  - `device.shift_started` (método, operador anterior) e `device.shift_ended`.

### Turnos e atribuição das leituras
- `devices.active_user_id` e `shift_started_at` indicam o operador de turno.
- `device_shifts` guarda o histórico: quem operou, desde quando e até quando, e se foi por emparelhamento (`PAIRING`) ou por PIN (`PIN`).
  - Há no máximo um turno aberto por terminal (índice único parcial). As trocas são serializadas com `SELECT … FOR UPDATE` sobre o terminal.
- **Validação online no terminal partilhado:** `POST /api/checkin/offline/validate`, com a credencial do dispositivo e um turno aberto.
  - Evento e portaria são **sempre os do terminal**, nunca os enviados pelo browser.
  - O registo em `checkin_logs` fica com o operador de turno e o `device_id`.
- **Leituras offline:** cada leitura guarda no terminal o operador de turno. Na sincronização, o servidor:
  - só aceita esse operador se ele tiver tido turno nesse terminal;
  - caso contrário, atribui a leitura ao turno registado no servidor à hora da leitura;
  - em último caso, a quem preparou o terminal.
- **Sem rede, o turno continua.** Trocar de operador ou terminar o turno exige servidor, porque o PIN só é verificado lá.
  - Isto é intencional: verificar PINs no terminal obrigaria a guardar lá algo que permitisse testá-los offline, e 10⁶ combinações caem em segundos.
  - Quando a rede volta, o terminal adota o estado do servidor. Por exemplo, se o PIN foi revogado entretanto, o terminal bloqueia.
- Terminais preparados antes desta versão ficam com quem os preparou como operador de turno (migração com *backfill*) e continuam a funcionar como antes.

### Interface
- **`/portaria`:**
  - cabeçalho com evento, portaria, estado da rede e "Operador de turno: Nome", e os botões **Trocar operador** e **Terminar turno**;
  - ecrã bloqueado com a lista de operadores (o PIN bloqueado aparece assinalado) e o campo de PIN numérico, com as tentativas restantes;
  - sem rede, avisa que a troca exige ligação e mantém o turno atual.
- **`/app/checkin/turnos`:**
  - gerar PIN (evento e operador), com "PIN provisório atribuído" mostrado uma vez;
  - lista de PINs (ativo, bloqueado, expirado ou revogado; último uso; tentativas erradas) com revogação;
  - terminais ativos e quem está em turno.
- **Equipa & Permissões → Terminais offline:** mostra quem preparou cada terminal e quem está em turno.

## Evidência
- **18 testes de integração.**
  - Emissão:
    - só o HMAC é guardado, com chave fora da BD, e a auditoria não contém o PIN;
    - a rotação revoga o anterior;
    - permissões, alvo sem permissão ou suspenso, chefe limitado à sua portaria;
    - isolamento entre organizações;
    - o gerador usa toda a gama.
  - Turnos:
    - troca PAIRING → PIN, com o histórico certo;
    - bloqueio às 5 tentativas mesmo com o PIN certo depois, e desbloqueio por PIN novo;
    - tentativas simultâneas que nunca passam de 5;
    - um acerto repõe o contador;
    - recusa de PIN expirado, de outro evento, de outra portaria ou de operador suspenso;
    - terminal de outra organização;
    - terminar o turno, revogar o PIN, suspender o operador a meio do turno e revogar o terminal.
  - Atribuição:
    - a validação online regista o operador de turno, o terminal e a portaria do terminal;
    - a sincronização atribui ao operador de turno, mesmo quando o terminal indica um operador sem turno.
  - Os CHECKs e índices parciais da BD.
- **7 testes unitários:** normalização e formato do PIN, estados, mensagens e as regras de atribuição.
- **Browser, build de produção:**
  - PIN gerado e mostrado uma vez;
  - terminal preparado e entregue: a sessão pessoal termina e `/app` volta a pedir login;
  - PIN errado mostra "Restam 4 tentativas"; o PIN certo abre o turno;
  - validação online atribuída ao operador de turno, com `device_id` e a portaria VIP Norte;
  - com o servidor em baixo:
    - a validação é provisória;
    - a página recarregada abre a partir do service worker com o turno e a leitura pendente;
    - "Trocar operador" avisa que exige rede;
  - ao voltar o servidor, a sincronização é automática e a leitura fica atribuída ao operador de turno;
  - "Terminar turno" bloqueia o terminal;
  - a 375 px não há scroll horizontal.

## Consequências
+ A troca de operador demora segundos e cada entrada fica atribuída a quem realmente validou.
+ Ninguém precisa de partilhar a password da sua conta para trabalhar num terminal comum.
+ Revogar um PIN ou suspender um operador tem efeito imediato em qualquer terminal com rede.
− Sem rede não se troca de operador: quem está de turno continua até a rede voltar. Isto está documentado na interface.
− A lista de operadores com PIN fica visível no terminal partilhado (nomes e funções, sem emails). Quem tiver o terminal na mão vê quem pode operar nele.
− O PIN é por evento: para vários eventos em simultâneo, a mesma pessoa recebe um PIN para cada um.
− A `MFA_ENCRYPTION_KEY` passa a proteger também os PINs. Rodá-la invalida os PINs ativos, que se resolvem gerando PINs novos.

## Alternativas rejeitadas
- **PIN escolhido pelo operador.** Leva a PINs fracos (`123456`, datas) e repetidos noutros sistemas.
- **Argon2 em vez de HMAC com chave.** Com 10⁶ combinações, um hash lento continua a cair offline em minutos, enquanto o HMAC com chave fora da BD impede o ataque. O bloqueio e o rate limiting tratam do ataque online.
- **Verificar o PIN no terminal, para trocar sem rede.** Exigiria guardar no dispositivo algo que permite testar todos os PINs. Ver acima.
- **PIN global por pessoa (para todos os eventos).** Aumenta o alcance de um PIN que vaze e não expira de forma natural.
- **Manter a sessão pessoal no terminal partilhado.** As leituras ficariam em nome de quem iniciou sessão, que é precisamente o problema.
