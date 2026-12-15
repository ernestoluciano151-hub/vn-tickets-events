# ADR-0011 — Verificação em dois passos (TOTP) e área de plataforma (super-admin)

**Estado:** aceite · **Data:** 2026-12-03 · Completa o ADR-0002. A área de plataforma ganhou a decisão dos levantamentos no ADR-0016.

## Decisão

### 2FA por TOTP
- **Norma.** TOTP (RFC 6238) com HMAC-SHA1, passos de 30 s e 6 dígitos. É o perfil que todas as apps autenticadoras suportam.
  - A implementação é própria e pequena (`identity/domain/totp.ts`), sem dependências novas.
  - Foi validada com os vetores de teste do RFC.
  - Aceita ±1 passo de desvio de relógio.
- **Segredo cifrado em repouso.**
  - Cifra AES-256-GCM, com a chave `MFA_ENCRYPTION_KEY` vinda do ambiente e nunca guardada na BD.
  - Usa uma subchave HKDF por finalidade.
  - Usa AAD = `totp:<userId>`, por isso um valor copiado para outra linha não decifra.
  - Formato versionado (`v1.`), para permitir rodar a chave no futuro.
- **Sem reutilização de códigos.** `user_mfa.last_used_step` só avança com um `UPDATE … WHERE last_used_step < passo` atómico. O mesmo código não serve duas vezes, nem com pedidos em simultâneo.
- **Códigos de recuperação.**
  - 10 códigos de 50 bits (`XXXXX-XXXXX`, Crockford), de uso único.
  - Só se guarda um HMAC com subchave própria: uma fuga da BD não permite testar códigos offline.
  - São mostrados uma única vez e podem ser regenerados.
- **Ativação.**
  - O segredo fica pendente durante 10 minutos.
  - A confirmação exige a password atual e um código válido.
  - Ao ativar, as outras sessões terminam e a sessão atual fica marcada como verificada.
- **Desativar e regenerar** exigem a password e um código (da app ou de recuperação).
- **Login em dois passos.**
  - Com password correta e 2FA ativa, cria-se um **desafio** (`login_challenges`) e **ainda não há sessão**.
  - O desafio é de uso único e só guarda o hash. Dura 5 min e admite 5 tentativas, contadas de forma atómica antes de verificar. O cookie é `__Host-vn_mfa` (HttpOnly).
  - Tem rate limit por IP e por desafio.
  - A sessão criada no fim regista `mfa_verified_at`.
- **Convites.** Aceitar um convite com uma conta existente que tenha 2FA passa pelo mesmo desafio. O link mais a password não chegam.
- **Política.** A 2FA é opcional para os utilizadores das organizações e **obrigatória para super-admins**: não a podem desativar e, sem ela, a área de plataforma não abre.

### Área de plataforma (`/admin`)
- **Separação de papéis.** A flag `users.is_super_admin` é separada dos papéis de organização (ADR-0002).
  - Só se atribui por linha de comando no servidor: `npm run admin:super -- grant|revoke <email>`. Fica auditado e termina as sessões da conta.
  - Não há forma de a atribuir pela interface.
- **Controlos reforçados.** Todos são relidos da BD em cada página e em **cada ação**, não apenas no layout:
  1. a conta é super-admin; caso contrário recebe **404**, porque a área não se anuncia;
  2. a 2FA está ativa; caso contrário é enviada para configurar;
  3. o segundo fator foi verificado **nesta sessão há menos de 60 min**; caso contrário passa por `/admin/confirmar` (step-up) e volta à página pedida.
- **Sem acesso a dados pessoais dos tenants.**
  - A plataforma vê organizações, contagens agregadas, contactos dos organizadores (para suporte) e auditoria.
  - Não vê participantes, pedidos individuais, bilhetes nem pagamentos.
  - Não há "entrar como" (impersonation).
- **Ações.**
  - Suspender uma organização: os membros perdem o acesso de imediato, porque sessões e terminais offline já verificam o estado em cada pedido.
  - Reativar: repõe o estado anterior, lido da auditoria da suspensão.
  - Prolongar o período experimental: 1 a 90 dias, só em organizações em `TRIAL`.
  - Todas exigem um motivo (5 a 500 caracteres), gravado em `audit_logs` com o autor. Usam `SELECT … FOR UPDATE` na organização.
- **Auditoria visível** com três âmbitos: plataforma, autenticação e tudo. Mostra apenas campos de metadados conhecidos, nunca o objeto inteiro.

### Conta
- `/conta/seguranca` é independente da organização: 2FA, códigos de recuperação, sessões ativas e "terminar as outras sessões".
- Uma sessão válida sem organização ativa (super-admin ou membro suspenso) é encaminhada para `/admin` ou para esta página, em vez de voltar ao login.

## Evidência
- **Testes.** 9 unitários e 13 de integração cobrem:
  - os vetores do RFC 6238;
  - a cifra (AAD, chave errada, adulteração);
  - a ativação com password ou código errados;
  - a expiração da configuração pendente;
  - um código aceite uma única vez entre 5 pedidos simultâneos;
  - os códigos de recuperação (uso único, de outro utilizador, regenerados);
  - o desafio (uso único, 5 tentativas, expiração);
  - a impossibilidade de um super-admin desativar a 2FA;
  - a matriz de acesso à plataforma, incluindo o step-up aos 60 min;
  - a suspensão e reativação com corte e reposição do acesso, e a auditoria;
  - os limites do prolongamento do período experimental.
- **Browser, servidor de desenvolvimento.**
  - Super-admin sem 2FA: é enviado para a configuração.
  - Leitura do QR e da chave manual, ativação e códigos de recuperação.
  - Suspensão de uma organização: o membro perde o `/app` (307); um não-admin em `/admin` recebe 404; um anónimo vai para `/entrar`.
  - Reativação.
  - Login com desafio: sem sessão antes do código; um código errado é recusado e o certo entra em `/admin`.
  - Step-up com um código de recuperação em minúsculas e regresso à página pedida.
  - Convite com uma conta com 2FA: passa pelo desafio e chega ao backoffice da organização certa.
  - A auditoria mostra todos os passos.

## Consequências
+ Contas de organizadores podem proteger-se contra roubo de password; a plataforma fica protegida por 2FA obrigatória e reconfirmação.
+ Sem dependências novas; segredos nunca em claro na BD.
− **`MFA_ENCRYPTION_KEY` é crítica.** Se se perder, todos têm de reconfigurar a 2FA, através de suporte com reposição manual. Tem de entrar nas cópias de segurança dos segredos, separada dos backups da BD (`DEPLOYMENT.md`).
− Sem recuperação de password por email (bloqueado por fornecedor), quem perde a app e os códigos de recuperação precisa de suporte manual: um operador com acesso à BD apaga `user_mfa` após verificar a identidade fora de banda. Ainda não há fluxo na interface.
− A 2FA ainda não é imposta por organização: uma política do tipo "exigir 2FA a todos os membros" fica para depois.
− TOTP não resiste a phishing em tempo real. As passkeys (WebAuthn) são a evolução natural e ficam para uma fase seguinte.

## Alternativas rejeitadas
- **Biblioteca TOTP externa (otplib e outras).** O algoritmo é curto e estável, e uma dependência acrescentaria risco de cadeia de fornecimento sem ganho.
- **SMS ou email como segundo fator.** Não há fornecedor aprovado, e o SMS é vulnerável a SIM-swap.
- **Guardar o segredo TOTP em claro ou só com hash.** Em claro expõe todas as contas numa fuga; só com hash não é possível, porque o TOTP precisa do segredo.
- **Super-admin como papel de organização.** Misturaria o acesso à plataforma com o dos tenants, contra o prompt mestre e o ADR-0002.
- **"Entrar como" organizador para suporte.** Daria à plataforma acesso a dados pessoais dos tenants. Fica rejeitado até haver um processo com consentimento e auditoria próprios.
