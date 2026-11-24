import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { validateTicket } from "@/modules/checkin/application/validate-ticket";
import { getEventMetrics, listAttendees } from "@/modules/checkin/application/event-metrics";
import { createBatch, createGate, getEventForOrg, setBatchStatus } from "@/modules/events/application/events";
import {
  addMember,
  createOrgWithUser,
  createPublishedEvent,
  db,
  purchase,
  qrKeys,
  resetDb,
  tokenFor,
} from "../support/factories";

beforeEach(resetDb);
afterAll(() => db.$disconnect());

describe("check-in", () => {
  it("aceita bilhete válido uma vez e recusa duplicado com informação do 1.º acesso", async () => {
    const ctx = await createOrgWithUser();
    const { event, batch } = await createPublishedEvent(ctx);
    const gate = await createGate(db, ctx, event.id, "Portaria 01");
    const { tickets } = await purchase(event.slug, batch.id, 1);
    const token = tokenFor(tickets[0]);

    const first = await validateTicket(db, ctx, { eventId: event.id, gateId: gate.id, input: token }, qrKeys);
    expect(first.result).toBe("ACCEPTED");
    expect(first.ticket?.batchName).toBe("Geral");

    const second = await validateTicket(db, ctx, { eventId: event.id, input: token }, qrKeys);
    expect(second.result).toBe("DUPLICATE");
    expect(second.previousCheckin?.gateName).toBe("Portaria 01");
  });

  it("validação manual por código público", async () => {
    const ctx = await createOrgWithUser();
    const { event, batch } = await createPublishedEvent(ctx);
    const { tickets } = await purchase(event.slug, batch.id, 1);
    const res = await validateTicket(db, ctx, { eventId: event.id, input: tickets[0].publicCode.toLowerCase() }, qrKeys);
    expect(res.result).toBe("ACCEPTED");
  });

  it("50 leituras simultâneas do mesmo bilhete em várias portarias: exatamente 1 aceite", async () => {
    const ctx = await createOrgWithUser();
    const { event, batch } = await createPublishedEvent(ctx);
    const gates = await Promise.all(["A", "B", "C"].map((n) => createGate(db, ctx, event.id, `Portaria ${n}`)));
    const { tickets } = await purchase(event.slug, batch.id, 1);
    const token = tokenFor(tickets[0]);
    const results = await Promise.all(
      Array.from({ length: 50 }, (_, i) =>
        validateTicket(db, ctx, { eventId: event.id, gateId: gates[i % 3].id, input: token }, qrKeys),
      ),
    );
    expect(results.filter((r) => r.result === "ACCEPTED")).toHaveLength(1);
    expect(results.filter((r) => r.result === "DUPLICATE")).toHaveLength(49);
    expect(await db.checkinLog.count({ where: { ticketId: tickets[0].id, result: "ACCEPTED" } })).toBe(1);
    expect(await db.outboxEvent.count({ where: { topic: "checkin.accepted" } })).toBe(1);
  });

  it("muitos bilhetes distintos em paralelo são todos aceites", async () => {
    const ctx = await createOrgWithUser();
    const { event, batch } = await createPublishedEvent(ctx, { quantity: 200 });
    const all = [];
    for (let i = 0; i < 10; i++) all.push(...(await purchase(event.slug, batch.id, 20)).tickets);
    const results = await Promise.all(all.map((t) => validateTicket(db, ctx, { eventId: event.id, input: tokenFor(t) }, qrKeys)));
    expect(results.every((r) => r.result === "ACCEPTED")).toBe(true);
    const latencies = results.map((r) => r.latencyMs).sort((a, b) => a - b);
    const p95 = latencies[Math.floor(latencies.length * 0.95) - 1];
    console.info(`[medição] check-in sob concorrência (200 pedidos simultâneos, BD local): p95=${p95}ms`);
  });

  it("recusa QR forjado, de outro evento, revogado (versão) e reembolsado", async () => {
    const ctx = await createOrgWithUser();
    const a = await createPublishedEvent(ctx);
    const b = await createPublishedEvent(ctx);
    const { tickets } = await purchase(a.event.slug, a.batch.id, 3);

    const forged = tokenFor(tickets[0]).slice(0, -4) + "AAAA";
    expect((await validateTicket(db, ctx, { eventId: a.event.id, input: forged }, qrKeys)).result).toBe("INVALID");
    expect((await validateTicket(db, ctx, { eventId: a.event.id, input: "dados-arbitrarios" }, qrKeys)).result).toBe("INVALID");
    expect((await validateTicket(db, ctx, { eventId: b.event.id, input: tokenFor(tickets[0]) }, qrKeys)).result).toBe("WRONG_EVENT");

    // Rotação de QR: versão antiga deixa de ser aceite.
    const oldToken = tokenFor(tickets[1]);
    const { sha256Hex } = await import("@/shared/infrastructure/crypto");
    const newToken = tokenFor({ ...tickets[1], qrVersion: 2 });
    await db.ticket.update({ where: { id: tickets[1].id }, data: { qrVersion: 2, qrTokenHash: sha256Hex(newToken) } });
    expect((await validateTicket(db, ctx, { eventId: a.event.id, input: oldToken }, qrKeys)).result).toBe("INVALID");
    expect((await validateTicket(db, ctx, { eventId: a.event.id, input: newToken }, qrKeys)).result).toBe("ACCEPTED");

    await db.ticket.update({ where: { id: tickets[2].id }, data: { status: "REFUNDED" } });
    expect((await validateTicket(db, ctx, { eventId: a.event.id, input: tokenFor(tickets[2]) }, qrKeys)).result).toBe("REFUNDED");
  });

  it("portaria de outro evento é recusada", async () => {
    const ctx = await createOrgWithUser();
    const a = await createPublishedEvent(ctx);
    const b = await createPublishedEvent(ctx);
    const gateB = await createGate(db, ctx, b.event.id, "Portaria B");
    const { tickets } = await purchase(a.event.slug, a.batch.id, 1);
    const res = await validateTicket(db, ctx, { eventId: a.event.id, gateId: gateB.id, input: tokenFor(tickets[0]) }, qrKeys);
    expect(res.result).toBe("GATE_NOT_AUTHORIZED");
    expect((await db.ticket.findUniqueOrThrow({ where: { id: tickets[0].id } })).status).toBe("VALID");
  });

  it("operador sem permissão de check-in (financeiro) é bloqueado", async () => {
    const ctx = await createOrgWithUser();
    const finance = await addMember(ctx, "FINANCE_OFFICER");
    const { event, batch } = await createPublishedEvent(ctx);
    const { tickets } = await purchase(event.slug, batch.id, 1);
    await expect(validateTicket(db, finance, { eventId: event.id, input: tokenFor(tickets[0]) }, qrKeys)).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
  });

  it("métricas refletem vendas e entradas", async () => {
    const ctx = await createOrgWithUser();
    const { event, batch } = await createPublishedEvent(ctx);
    const { tickets } = await purchase(event.slug, batch.id, 4);
    await validateTicket(db, ctx, { eventId: event.id, input: tokenFor(tickets[0]) }, qrKeys);
    await validateTicket(db, ctx, { eventId: event.id, input: tokenFor(tickets[0]) }, qrKeys);
    const m = await getEventMetrics(db, ctx, event.id);
    expect(m.issued).toBe(4);
    expect(m.checkedIn).toBe(1);
    expect(m.revenueMinor).toBe(38000n);
    expect(m.rejected).toBe(1);
  });
});

describe("isolamento multi-tenant", () => {
  it("Organização A não consegue ler nem alterar dados da Organização B", async () => {
    const orgA = await createOrgWithUser("ORGANIZER", "Org A");
    const orgB = await createOrgWithUser("ORGANIZER", "Org B");
    const { event: eventB, batch: batchB } = await createPublishedEvent(orgB);
    const { tickets } = await purchase(eventB.slug, batchB.id, 1);

    await expect(getEventForOrg(db, orgA, eventB.id)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(getEventMetrics(db, orgA, eventB.id)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(listAttendees(db, orgA, eventB.id)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(createBatch(db, orgA, eventB.id, { name: "Intruso", price: "1", quantityTotal: "1" })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    await expect(setBatchStatus(db, orgA, batchB.id, "PAUSED")).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(createGate(db, orgA, eventB.id, "Intrusa")).rejects.toMatchObject({ code: "NOT_FOUND" });

    // Check-in com bilhete válido de B a partir de A: evento de B não pertence a A.
    await expect(
      validateTicket(db, orgA, { eventId: eventB.id, input: tokenFor(tickets[0]) }, qrKeys),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });

    // Mesmo apontando para um evento de A, o bilhete de B não é encontrado/aceite.
    const { event: eventA } = await createPublishedEvent(orgA);
    const res = await validateTicket(db, orgA, { eventId: eventA.id, input: tickets[0].publicCode }, qrKeys);
    expect(res.result).toBe("INVALID");
    expect((await db.ticket.findUniqueOrThrow({ where: { id: tickets[0].id } })).status).toBe("VALID");
    expect((await db.ticketBatch.findUniqueOrThrow({ where: { id: batchB.id } })).status).toBe("ON_SALE");
  });

  it("IDs malformados devolvem NOT_FOUND sem erro interno", async () => {
    const ctx = await createOrgWithUser();
    await expect(getEventForOrg(db, ctx, "1 OR 1=1")).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(setBatchStatus(db, ctx, "../../etc", "PAUSED")).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});
