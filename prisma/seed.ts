/**
 * Seed APENAS para desenvolvimento — dados fictícios claramente identificados.
 * Recusa correr em NODE_ENV=production. Idempotente (pode ser repetido).
 * A password dos utilizadores demo vem de SEED_DEMO_PASSWORD (.env, gerado por setup:env).
 */
import { PrismaClient } from "@prisma/client";
import { hashPassword } from "../src/modules/identity/infrastructure/password";

const db = new PrismaClient();

async function main() {
  if (process.env.NODE_ENV === "production") throw new Error("Seed de demonstração bloqueado em produção.");
  const password = process.env.SEED_DEMO_PASSWORD;
  if (!password || password.length < 12 || password.includes("CHANGE_ME")) {
    throw new Error("Defina SEED_DEMO_PASSWORD (>= 12 caracteres) no .env — use `npm run setup:env`.");
  }
  const passwordHash = await hashPassword(password);

  const org = await db.organization.upsert({
    where: { slug: "demo-vn-eventos" },
    update: {},
    create: {
      name: "Organização Demo (dados de teste)",
      slug: "demo-vn-eventos",
      country: "AO",
      baseCurrency: "AOA",
      status: "TRIAL",
      trialEndsAt: new Date(Date.now() + 30 * 86400_000),
    },
  });

  const users = [
    { email: "organizador@demo.test", name: "Organizador Demo", role: "ORGANIZER" as const },
    { email: "portaria@demo.test", name: "Operador de Portaria Demo", role: "GATE_OPERATOR" as const },
    { email: "financeiro@demo.test", name: "Financeiro Demo", role: "FINANCE_OFFICER" as const },
  ];
  for (const u of users) {
    const user = await db.user.upsert({
      where: { email: u.email },
      update: { passwordHash },
      create: { email: u.email, name: u.name, passwordHash },
    });
    await db.membership.upsert({
      where: { userId_organizationId: { userId: user.id, organizationId: org.id } },
      update: { role: u.role },
      create: { userId: user.id, organizationId: org.id, role: u.role },
    });
  }

  // Super-admin da plataforma (sem organização). A 2FA é configurada no primeiro acesso.
  await db.user.upsert({
    where: { email: "admin@demo.test" },
    update: { passwordHash, isSuperAdmin: true },
    create: { email: "admin@demo.test", name: "Super-admin Demo", passwordHash, isSuperAdmin: true },
  });

  const start = new Date(Date.now() + 21 * 86400_000);
  start.setUTCHours(8, 0, 0, 0);
  const event = await db.event.upsert({
    where: { slug: "summit-demo-luanda" },
    update: {},
    create: {
      organizationId: org.id,
      slug: "summit-demo-luanda",
      title: "Summit de Negócios Demo — Luanda (evento de teste)",
      description: "Evento fictício para desenvolvimento e demonstração. Nenhum bilhete é real.",
      venueName: "Centro de Convenções Demo",
      city: "Luanda",
      country: "AO",
      timezone: "Africa/Luanda",
      startsAt: start,
      endsAt: new Date(start.getTime() + 2 * 86400_000 + 9 * 3600_000),
      capacity: 1000,
      currency: "AOA",
      status: "PUBLISHED",
      publishedAt: new Date(),
    },
  });

  if ((await db.ticketBatch.count({ where: { eventId: event.id } })) === 0) {
    await db.ticketBatch.createMany({
      data: [
        { name: "Early Bird", description: "Acesso aos 3 dias, preço promocional.", priceMinor: 2_500_000n, quantityTotal: 200, sortOrder: 1 },
        { name: "Geral", description: "Acesso às plenárias e zona de expositores.", priceMinor: 4_500_000n, quantityTotal: 650, sortOrder: 2 },
        { name: "VIP All-Access", description: "Lounge VIP, fast-track e jantar de networking.", priceMinor: 15_000_000n, quantityTotal: 150, sortOrder: 3, maxPerOrder: 4 },
      ].map((b) => ({ ...b, organizationId: org.id, eventId: event.id, currency: "AOA" as const, status: "ON_SALE" as const })),
    });
  }
  for (const name of ["Portaria 01 — VIP Norte", "Portaria 02 — Geral Sul"]) {
    await db.gate.upsert({
      where: { eventId_name: { eventId: event.id, name } },
      update: {},
      create: { organizationId: org.id, eventId: event.id, name },
    });
  }

  // Cupões de demonstração: 10% em todos os lotes; 5 000 Kz só no lote Geral.
  const geral = await db.ticketBatch.findFirst({ where: { eventId: event.id, name: "Geral" }, select: { id: true } });
  await db.discountCoupon.upsert({
    where: { eventId_code: { eventId: event.id, code: "DEMO10" } },
    update: {},
    create: {
      organizationId: org.id,
      eventId: event.id,
      code: "DEMO10",
      description: "Demonstração — 10% em todos os lotes",
      type: "PERCENTAGE",
      value: 1_000n,
      maxRedemptions: 100,
    },
  });
  if (geral) {
    await db.discountCoupon.upsert({
      where: { eventId_code: { eventId: event.id, code: "GERAL5000" } },
      update: {},
      create: {
        organizationId: org.id,
        eventId: event.id,
        code: "GERAL5000",
        description: "Demonstração — 5 000 Kz no lote Geral",
        type: "FIXED_AMOUNT",
        value: 500_000n,
        maxRedemptions: 50,
        batches: { create: [{ batchId: geral.id }] },
      },
    });
  }

  console.log("Seed concluído: organização demo, 3 utilizadores + 1 super-admin (@demo.test), 1 evento publicado, 3 lotes, 2 portarias, 2 cupões.");
}

main()
  .catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(() => db.$disconnect());
