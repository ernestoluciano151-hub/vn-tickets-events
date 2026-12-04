/**
 * Atribui ou retira o papel de super-admin da plataforma (ADR-0011).
 * Não existe forma de o fazer pela interface: exige acesso ao servidor e à BD.
 *
 * Uso:
 *   npm run admin:super -- grant  email@exemplo.com
 *   npm run admin:super -- revoke email@exemplo.com
 *   npm run admin:super -- list
 *
 * Ao atribuir: a conta tem de existir e as sessões abertas são terminadas (o próximo
 * início de sessão passa pelas regras da plataforma, incluindo a 2FA obrigatória).
 */
import { PrismaClient } from "@prisma/client";

const db = new PrismaClient();

async function main() {
  const [command, rawEmail] = process.argv.slice(2);
  if (command === "list") {
    const admins = await db.user.findMany({
      where: { isSuperAdmin: true },
      select: { email: true, mfa: { select: { enabledAt: true } } },
      orderBy: { email: "asc" },
    });
    if (admins.length === 0) console.log("Nenhum super-admin.");
    for (const a of admins) console.log(`${a.email}  ${a.mfa?.enabledAt ? "2FA ativa" : "2FA por configurar"}`);
    return;
  }
  if ((command !== "grant" && command !== "revoke") || !rawEmail) {
    console.error("Uso: admin:super -- grant|revoke <email> | list");
    process.exitCode = 1;
    return;
  }
  const email = rawEmail.trim().toLowerCase();
  const user = await db.user.findUnique({ where: { email } });
  if (!user) {
    console.error("Conta não encontrada. Crie a conta primeiro (registo ou convite).");
    process.exitCode = 1;
    return;
  }
  const grant = command === "grant";
  if (user.isSuperAdmin === grant) {
    console.log(grant ? "A conta já é super-admin." : "A conta não é super-admin.");
    return;
  }
  await db.$transaction(async (tx) => {
    await tx.user.update({ where: { id: user.id }, data: { isSuperAdmin: grant } });
    await tx.session.deleteMany({ where: { userId: user.id } });
    await tx.auditLog.create({
      data: {
        action: grant ? "platform.super_admin_granted" : "platform.super_admin_revoked",
        entityType: "User",
        entityId: user.id,
        metadata: { via: "cli" },
      },
    });
  });
  console.log(grant ? "Super-admin atribuído. Sessões da conta terminadas." : "Super-admin retirado. Sessões da conta terminadas.");
}

main()
  .catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(() => db.$disconnect());
