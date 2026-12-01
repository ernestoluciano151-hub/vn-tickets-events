import { randomUUID } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import {
  authenticateDevice,
  listOfflineDevices,
  listOfflineTickets,
  registerOfflineDevice,
  revokeDevice,
  syncOfflineScans,
} from "@/modules/checkin/application/offline-devices";
import { validateTicket } from "@/modules/checkin/application/validate-ticket";
import { getEventMetrics } from "@/modules/checkin/application/event-metrics";
import { createGate } from "@/modules/events/application/events";
import type { AuthContext } from "@/modules/identity/domain/auth-context";
import { sha256Hex } from "@/shared/infrastructure/crypto";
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

async function setup(quantity = 2) {
  const ctx = await createOrgWithUser();
  const { event, batch } = await createPublishedEvent(ctx);
  const gate = await createGate(db, ctx, event.id, "Portaria Norte");
  const { tickets } = await purchase(event.slug, batch.id, quantity);
  return { ctx, event, gate, tickets };
}

async function prepare(ctx: AuthContext, eventId: string, gateId: string, name = "Terminal norte") {
  const reg = await registerOfflineDevice(db, ctx, { eventId, gateId, name });
  const dev = await authenticateDevice(db, reg.credential, "sync");
  return { reg, dev };
}

const scan = (ticketId: string | null, localResult: "ACCEPTED" | "INVALID" | "DUPLICATE" = "ACCEPTED", scannedAt = new Date()) => ({
  scanId: randomUUID(),
  ticketId,
  localResult,
  scannedAt: scannedAt.toISOString(),
});

describe("emparelhamento de terminais", () => {
  it("devolve a credencial uma vez e guarda só o hash", async () => {
    const { ctx, event, gate } = await setup();
    const { reg } = await prepare(ctx, event.id, gate.id);
    const stored = await db.device.findUniqueOrThrow({ where: { id: reg.device.id } });
    expect(stored.credentialHash).toBe(sha256Hex(reg.credential));
    expect(JSON.stringify(stored)).not.toContain(reg.credential);
    expect(stored.expiresAt.getTime()).toBeGreaterThan(event.endsAt.getTime());
    expect(await db.auditLog.count({ where: { action: "device.registered", entityId: reg.device.id } })).toBe(1);
  });

  it("exige portaria quando o evento tem portarias e impõe a portaria atribuída", async () => {
    const { ctx, event, gate } = await setup();
    const other = await createGate(db, ctx, event.id, "Portaria Sul");
    await expect(registerOfflineDevice(db, ctx, { eventId: event.id, name: "Sem portaria" })).rejects.toMatchObject({ code: "VALIDATION" });

    const op = { ...(await addMember(ctx, "GATE_OPERATOR")), assignedGateId: gate.id };
    await expect(registerOfflineDevice(db, op, { eventId: event.id, gateId: other.id, name: "Outro" })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    const ok = await registerOfflineDevice(db, op, { eventId: event.id, name: "Atribuída" });
    expect(ok.device.gateId).toBe(gate.id);
  });

  it("recusa papéis sem check-in e eventos de outra organização", async () => {
    const { ctx, event, gate } = await setup();
    const partner = await addMember(ctx, "PARTNER");
    await expect(registerOfflineDevice(db, partner, { eventId: event.id, gateId: gate.id, name: "X1" })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    const intruder = await createOrgWithUser();
    await expect(registerOfflineDevice(db, intruder, { eventId: event.id, gateId: gate.id, name: "X2" })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
  });

  it("credencial deixa de funcionar ao revogar, ao suspender o operador ou após a validade", async () => {
    const { ctx, event, gate } = await setup();
    const op = await addMember(ctx, "GATE_OPERATOR");
    const a = await registerOfflineDevice(db, op, { eventId: event.id, gateId: gate.id, name: "A1" });
    const b = await registerOfflineDevice(db, op, { eventId: event.id, gateId: gate.id, name: "B1" });
    const c = await registerOfflineDevice(db, ctx, { eventId: event.id, gateId: gate.id, name: "C1" });

    await expect(authenticateDevice(db, "credencial-inventada-0000000000", "sync")).rejects.toMatchObject({ code: "UNAUTHENTICATED" });

    await revokeDevice(db, ctx, a.device.id);
    await expect(authenticateDevice(db, a.credential, "sync")).rejects.toMatchObject({ code: "UNAUTHENTICATED" });

    await db.membership.updateMany({ where: { userId: op.userId }, data: { suspendedAt: new Date() } });
    await expect(authenticateDevice(db, b.credential, "manifest")).rejects.toMatchObject({ code: "UNAUTHENTICATED" });

    // Lista expirada: já não descarrega, mas ainda sincroniza dentro da margem de 72 h.
    await db.device.update({ where: { id: c.device.id }, data: { expiresAt: new Date(Date.now() - 3600_000) } });
    await expect(authenticateDevice(db, c.credential, "manifest")).rejects.toMatchObject({ code: "UNAUTHENTICATED" });
    await expect(authenticateDevice(db, c.credential, "sync")).resolves.toMatchObject({ deviceId: c.device.id });
    await db.device.update({ where: { id: c.device.id }, data: { expiresAt: new Date(Date.now() - 73 * 3600_000) } });
    await expect(authenticateDevice(db, c.credential, "sync")).rejects.toMatchObject({ code: "UNAUTHENTICATED" });
  });

  it("outra organização não vê nem revoga os terminais", async () => {
    const { ctx, event, gate } = await setup();
    const { reg } = await prepare(ctx, event.id, gate.id);
    const intruder = await createOrgWithUser();
    await expect(revokeDevice(db, intruder, reg.device.id)).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(await listOfflineDevices(db, intruder)).toHaveLength(0);
    expect(await listOfflineDevices(db, ctx)).toHaveLength(1);
  });
});

describe("lista offline", () => {
  it("contém só bilhetes do evento, com hashes e sem email nem token", async () => {
    const { ctx, event, gate, tickets } = await setup(2);
    const other = await createPublishedEvent(ctx);
    await purchase(other.event.slug, other.batch.id, 1);
    const { dev } = await prepare(ctx, event.id, gate.id);

    const page = await listOfflineTickets(db, dev, {});
    expect(page.items.map((i) => i.id).sort()).toEqual(tickets.map((t) => t.id).sort());
    const t = tickets[0];
    const item = page.items.find((i) => i.id === t.id)!;
    expect(item).toEqual({ id: t.id, q: sha256Hex(tokenFor(t)), c: sha256Hex(t.publicCode), n: t.holderName, b: "Geral", s: "VALID" });
    const json = JSON.stringify(page);
    expect(json).not.toContain(t.holderEmail);
    expect(json).not.toContain(tokenFor(t));
    expect(page.nextCursor).toBeNull();
  });

  it("atualização incremental devolve só bilhetes alterados desde a marca d'água", async () => {
    const { ctx, event, gate, tickets } = await setup(3);
    const { dev } = await prepare(ctx, event.id, gate.id);
    const first = await listOfflineTickets(db, dev, {});
    // Fora da janela de sobreposição de 30 s.
    await db.ticket.updateMany({ where: { eventId: event.id }, data: { updatedAt: new Date(Date.now() - 120_000) } });

    await validateTicket(db, ctx, { eventId: event.id, input: tickets[1].publicCode }, qrKeys);
    const delta = await listOfflineTickets(db, dev, { since: first.watermark });
    expect(delta.items.map((i) => [i.id, i.s])).toEqual([[tickets[1].id, "CHECKED_IN"]]);
  });
});

describe("sincronização", () => {
  it("aceite offline → CHECKED_IN no servidor, com hora da leitura, origem offline e evento para o dashboard", async () => {
    const { ctx, event, gate, tickets } = await setup(1);
    const { dev } = await prepare(ctx, event.id, gate.id);
    await new Promise((r) => setTimeout(r, 50));
    // Entre a criação do dispositivo e agora (fora deste intervalo a hora é limitada).
    const at = new Date(dev.createdAt.getTime() + 20);
    const s = scan(tickets[0].id, "ACCEPTED", at);

    const { results } = await syncOfflineScans(db, dev, { scans: [s] });
    expect(results).toEqual([{ scanId: s.scanId, result: "ACCEPTED", conflict: false, replay: false }]);

    const ticket = await db.ticket.findUniqueOrThrow({ where: { id: tickets[0].id } });
    expect(ticket.status).toBe("CHECKED_IN");
    expect(ticket.checkedInAt?.getTime()).toBe(at.getTime());
    const log = await db.checkinLog.findFirstOrThrow({ where: { clientScanId: s.scanId } });
    expect(log).toMatchObject({ source: "OFFLINE_PROVISIONAL", result: "ACCEPTED", localResult: "ACCEPTED", gateId: gate.id, deviceId: dev.deviceId, latencyMs: null });
    expect(await db.outboxEvent.count({ where: { topic: "checkin.accepted" } })).toBe(1);
  });

  it("reenvio do mesmo scanId é idempotente (sequencial e em simultâneo)", async () => {
    const { ctx, event, gate, tickets } = await setup(1);
    const { dev } = await prepare(ctx, event.id, gate.id);
    const s = scan(tickets[0].id);
    const runs = await Promise.all(Array.from({ length: 5 }, () => syncOfflineScans(db, dev, { scans: [s] })));
    const again = await syncOfflineScans(db, dev, { scans: [s] });
    const all = [...runs, again].map((r) => r.results[0]);
    expect(all.every((r) => r.result === "ACCEPTED" && !r.conflict)).toBe(true);
    expect(all.filter((r) => !r.replay)).toHaveLength(1);
    expect(await db.checkinLog.count({ where: { clientScanId: s.scanId } })).toBe(1);
  });

  it("dupla entrada entre dois terminais offline: um aceite, o outro marcado como conflito", async () => {
    const { ctx, event, gate, tickets } = await setup(1);
    const south = await createGate(db, ctx, event.id, "Portaria Sul");
    const a = await prepare(ctx, event.id, gate.id, "Norte");
    const b = await prepare(ctx, event.id, south.id, "Sul");
    const [ra, rb] = await Promise.all([
      syncOfflineScans(db, a.dev, { scans: [scan(tickets[0].id)] }),
      syncOfflineScans(db, b.dev, { scans: [scan(tickets[0].id)] }),
    ]);
    const results = [ra.results[0], rb.results[0]];
    expect(results.filter((r) => r.result === "ACCEPTED")).toHaveLength(1);
    expect(results.filter((r) => r.result === "DUPLICATE" && r.conflict)).toHaveLength(1);
    expect(await db.checkinLog.count({ where: { ticketId: tickets[0].id, result: "ACCEPTED" } })).toBe(1);

    const metrics = await getEventMetrics(db, ctx, event.id);
    expect(metrics.offlineConflicts).toBe(1);
    expect(metrics.checkedIn).toBe(1);
  });

  it("bilhete reembolsado depois da descarga: aceite offline vira conflito REFUNDED", async () => {
    const { ctx, event, gate, tickets } = await setup(1);
    const { dev } = await prepare(ctx, event.id, gate.id);
    await db.ticket.update({ where: { id: tickets[0].id }, data: { status: "REFUNDED" } });
    const { results } = await syncOfflineScans(db, dev, { scans: [scan(tickets[0].id)] });
    expect(results[0]).toMatchObject({ result: "REFUNDED", conflict: true });
  });

  it("leitura online com timeout + mesma leitura sincronizada offline: sem falso conflito", async () => {
    const { ctx, event, gate, tickets } = await setup(1);
    const { dev } = await prepare(ctx, event.id, gate.id);
    const scanId = randomUUID();
    const online = await validateTicket(db, ctx, { eventId: event.id, gateId: gate.id, input: tokenFor(tickets[0]), scanId }, qrKeys);
    expect(online.result).toBe("ACCEPTED");
    // O terminal não recebeu a resposta, decidiu localmente com o mesmo scanId e sincronizou depois.
    const { results } = await syncOfflineScans(db, dev, { scans: [{ ...scan(tickets[0].id), scanId }] });
    expect(results[0]).toEqual({ scanId, result: "ACCEPTED", conflict: false, replay: true });
    // Reenvio online com o mesmo scanId devolve o resultado registado, sem novo registo.
    const retry = await validateTicket(db, ctx, { eventId: event.id, gateId: gate.id, input: tokenFor(tickets[0]), scanId }, qrKeys);
    expect(retry.result).toBe("ACCEPTED");
    expect(await db.checkinLog.count({ where: { ticketId: tickets[0].id } })).toBe(1);
  });

  it("bilhetes de outro evento ou organização não são marcados; recusas locais ficam registadas", async () => {
    const { ctx, event, gate } = await setup(1);
    const { dev } = await prepare(ctx, event.id, gate.id);
    const otherOrg = await createOrgWithUser();
    const foreign = await createPublishedEvent(otherOrg);
    const { tickets: foreignTickets } = await purchase(foreign.event.slug, foreign.batch.id, 1);

    const { results } = await syncOfflineScans(db, dev, { scans: [scan(foreignTickets[0].id), scan(null, "INVALID")] });
    expect(results[0]).toMatchObject({ result: "INVALID", conflict: true });
    expect(results[1]).toMatchObject({ result: "INVALID", conflict: false });
    expect((await db.ticket.findUniqueOrThrow({ where: { id: foreignTickets[0].id } })).status).toBe("VALID");
    expect(await db.checkinLog.count({ where: { organizationId: otherOrg.organizationId } })).toBe(0);
  });

  it("hora da leitura no futuro é limitada a agora", async () => {
    const { ctx, event, gate, tickets } = await setup(1);
    const { dev } = await prepare(ctx, event.id, gate.id);
    const before = Date.now();
    await syncOfflineScans(db, dev, { scans: [scan(tickets[0].id, "ACCEPTED", new Date(Date.now() + 86400_000))] });
    const log = await db.checkinLog.findFirstOrThrow({ where: { ticketId: tickets[0].id } });
    expect(log.scannedAt!.getTime()).toBeLessThanOrEqual(Date.now());
    expect(log.scannedAt!.getTime()).toBeGreaterThanOrEqual(before - 5);
  });
});
