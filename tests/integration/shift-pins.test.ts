import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import {
  authenticateDevice,
  registerOfflineDevice,
  revokeDevice,
  syncOfflineScans,
} from "@/modules/checkin/application/offline-devices";
import {
  endShift,
  generateShiftPin,
  issueShiftPin,
  listPinEligibleOperators,
  listShiftOperators,
  listShiftPins,
  requireShiftOperator,
  revokeShiftPin,
  startShift,
} from "@/modules/checkin/application/shift-pins";
import { validateTicket } from "@/modules/checkin/application/validate-ticket";
import { createGate } from "@/modules/events/application/events";
import type { AuthContext } from "@/modules/identity/domain/auth-context";
import { keyedHash } from "@/shared/infrastructure/secret-box";
import { addMember, createOrgWithUser, createPublishedEvent, db, purchase, qrKeys, resetDb, tokenFor } from "../support/factories";

beforeEach(resetDb);
afterAll(() => db.$disconnect());

const KEY = randomBytes(32).toString("base64url");

async function setup() {
  const chief = await createOrgWithUser();
  const { event, batch } = await createPublishedEvent(chief);
  const gate = await createGate(db, chief, event.id, "Portaria Norte");
  const reg = await registerOfflineDevice(db, chief, { eventId: event.id, gateId: gate.id, name: "Terminal partilhado" });
  const operator = await addMember(chief, "GATE_OPERATOR");
  return { chief, event, batch, gate, reg, operator };
}

const device = (credential: string) => authenticateDevice(db, credential, "manifest");

/** Um PIN diferente do verdadeiro. */
const wrong = (pin: string) => String((Number(pin) + 1) % 1_000_000).padStart(6, "0");

describe("emissão de PINs", () => {
  it("gera 6 dígitos, mostra uma vez e guarda só o HMAC com chave fora da BD", async () => {
    const { chief, event, operator } = await setup();
    const issued = await issueShiftPin(db, chief, KEY, { eventId: event.id, userId: operator.userId });
    expect(issued.pin).toMatch(/^\d{6}$/);

    const stored = await db.shiftPin.findUniqueOrThrow({ where: { id: issued.pinId } });
    expect(stored.pinHash).toBe(keyedHash(KEY, "shift-pin", `${stored.id}:${issued.pin}`));
    expect(stored.pinHash).not.toBe(keyedHash(randomBytes(32).toString("base64url"), "shift-pin", `${stored.id}:${issued.pin}`));
    expect(JSON.stringify(stored)).not.toContain(issued.pin);
    expect(stored.expiresAt.getTime()).toBe(event.endsAt.getTime() + 12 * 3600_000);

    const audit = await db.auditLog.findFirstOrThrow({ where: { action: "shift_pin.issued", entityId: issued.pinId } });
    expect(JSON.stringify(audit.metadata)).not.toContain(issued.pin);
  });

  it("regenerar revoga o anterior: o PIN antigo deixa de abrir turno", async () => {
    const { chief, event, operator, reg } = await setup();
    const first = await issueShiftPin(db, chief, KEY, { eventId: event.id, userId: operator.userId });
    const second = await issueShiftPin(db, chief, KEY, { eventId: event.id, userId: operator.userId });
    expect(await db.shiftPin.count({ where: { userId: operator.userId, revokedAt: null } })).toBe(1);

    const dev = await device(reg.credential);
    if (first.pin !== second.pin) {
      await expect(startShift(db, dev, KEY, { userId: operator.userId, pin: first.pin })).rejects.toMatchObject({ code: "VALIDATION" });
    }
    await expect(startShift(db, dev, KEY, { userId: operator.userId, pin: second.pin })).resolves.toMatchObject({
      userId: operator.userId,
    });
  });

  it("só gate.manage emite; o alvo tem de validar bilhetes e não estar suspenso", async () => {
    const { chief, event, operator } = await setup();
    await expect(issueShiftPin(db, operator, KEY, { eventId: event.id, userId: operator.userId })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    const partner = await addMember(chief, "PARTNER");
    await expect(issueShiftPin(db, chief, KEY, { eventId: event.id, userId: partner.userId })).rejects.toMatchObject({
      code: "VALIDATION",
    });
    await db.membership.updateMany({ where: { userId: operator.userId }, data: { suspendedAt: new Date() } });
    await expect(issueShiftPin(db, chief, KEY, { eventId: event.id, userId: operator.userId })).rejects.toMatchObject({
      code: "VALIDATION",
    });
    expect((await listPinEligibleOperators(db, chief)).map((o) => o.userId)).not.toContain(operator.userId);
  });

  it("chefe com portaria atribuída só gere operadores dessa portaria", async () => {
    const { chief, event, gate, operator } = await setup();
    const other = await createGate(db, chief, event.id, "Portaria Sul");
    const gateChief = { ...(await addMember(chief, "GATE_CHIEF")), assignedGateId: gate.id };
    await db.membership.updateMany({ where: { userId: gateChief.userId }, data: { assignedGateId: gate.id } });
    await db.membership.updateMany({ where: { userId: operator.userId }, data: { assignedGateId: other.id } });
    await expect(issueShiftPin(db, gateChief, KEY, { eventId: event.id, userId: operator.userId })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });

    const mine = await addMember(chief, "GATE_OPERATOR");
    await db.membership.updateMany({ where: { userId: mine.userId }, data: { assignedGateId: gate.id } });
    const issued = await issueShiftPin(db, gateChief, KEY, { eventId: event.id, userId: mine.userId });
    const foreign = await issueShiftPin(db, chief, KEY, { eventId: event.id, userId: operator.userId });
    const visible = (await listShiftPins(db, gateChief)).map((p) => p.id);
    expect(visible).toContain(issued.pinId);
    expect(visible).not.toContain(foreign.pinId);
    await expect(revokeShiftPin(db, gateChief, foreign.pinId)).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("isolamento entre organizações: evento, operador e PIN de outra organização não existem", async () => {
    const { chief, event, operator } = await setup();
    const intruder = await createOrgWithUser();
    await expect(issueShiftPin(db, intruder, KEY, { eventId: event.id, userId: intruder.userId })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    const own = await createPublishedEvent(intruder);
    await expect(issueShiftPin(db, intruder, KEY, { eventId: own.event.id, userId: operator.userId })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    const issued = await issueShiftPin(db, chief, KEY, { eventId: event.id, userId: operator.userId });
    await expect(revokeShiftPin(db, intruder, issued.pinId)).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(await listShiftPins(db, intruder)).toHaveLength(0);
  });

  it("gerador usa toda a gama de 6 dígitos", () => {
    const pins = Array.from({ length: 2000 }, generateShiftPin);
    expect(pins.every((p) => /^\d{6}$/.test(p))).toBe(true);
    expect(new Set(pins).size).toBeGreaterThan(1990);
  });
});

describe("turnos no terminal partilhado", () => {
  it("quem prepara fica em turno; o PIN troca o operador e fecha o turno anterior", async () => {
    const { chief, event, operator, reg } = await setup();
    const prepared = await db.device.findUniqueOrThrow({ where: { id: reg.device.id } });
    expect(prepared.activeUserId).toBe(chief.userId);

    const issued = await issueShiftPin(db, chief, KEY, { eventId: event.id, userId: operator.userId });
    const dev = await device(reg.credential);
    expect((await listShiftOperators(db, dev)).map((o) => o.userId)).toEqual([operator.userId]);
    await startShift(db, dev, KEY, { userId: operator.userId, pin: issued.pin.slice(0, 3) + "-" + issued.pin.slice(3) });

    const shifts = await db.deviceShift.findMany({ where: { deviceId: reg.device.id }, orderBy: { startedAt: "asc" } });
    expect(shifts.map((s) => [s.userId, s.method, s.endedAt === null])).toEqual([
      [chief.userId, "PAIRING", false],
      [operator.userId, "PIN", true],
    ]);
    const after = await device(reg.credential);
    expect(after.activeUserId).toBe(operator.userId);
    expect((await requireShiftOperator(db, after)).userId).toBe(operator.userId);
    expect(await db.auditLog.count({ where: { action: "device.shift_started", entityId: reg.device.id } })).toBe(1);
    const pin = await db.shiftPin.findUniqueOrThrow({ where: { id: issued.pinId } });
    expect(pin.lastUsedAt).not.toBeNull();
  });

  it("5 tentativas erradas bloqueiam o PIN, mesmo que depois venha o certo", async () => {
    const { chief, event, operator, reg } = await setup();
    const issued = await issueShiftPin(db, chief, KEY, { eventId: event.id, userId: operator.userId });
    const dev = await device(reg.credential);
    for (let i = 1; i <= 4; i++) {
      await expect(startShift(db, dev, KEY, { userId: operator.userId, pin: wrong(issued.pin) })).rejects.toMatchObject({
        code: "VALIDATION",
        message: expect.stringContaining(`Restam ${5 - i}`.replace("Restam 1", "Resta 1")),
      });
    }
    await expect(startShift(db, dev, KEY, { userId: operator.userId, pin: wrong(issued.pin) })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    await expect(startShift(db, dev, KEY, { userId: operator.userId, pin: issued.pin })).rejects.toMatchObject({ code: "FORBIDDEN" });

    const pin = await db.shiftPin.findUniqueOrThrow({ where: { id: issued.pinId } });
    expect(pin.failedAttempts).toBe(5);
    expect(pin.lockedAt).not.toBeNull();
    expect((await device(reg.credential)).activeUserId).toBe(chief.userId);
    expect(await db.auditLog.count({ where: { action: "shift_pin.failed", entityId: issued.pinId } })).toBe(4);
    expect(await db.auditLog.count({ where: { action: "shift_pin.locked", entityId: issued.pinId } })).toBe(1);
    expect((await listShiftOperators(db, dev))[0]).toMatchObject({ userId: operator.userId, locked: true });

    // Um PIN novo desbloqueia.
    const fresh = await issueShiftPin(db, chief, KEY, { eventId: event.id, userId: operator.userId });
    await expect(startShift(db, dev, KEY, { userId: operator.userId, pin: fresh.pin })).resolves.toBeTruthy();
  });

  it("tentativas erradas em simultâneo nunca passam de 5", async () => {
    const { chief, event, operator, reg } = await setup();
    const issued = await issueShiftPin(db, chief, KEY, { eventId: event.id, userId: operator.userId });
    const dev = await device(reg.credential);
    const results = await Promise.allSettled(
      Array.from({ length: 8 }, () => startShift(db, dev, KEY, { userId: operator.userId, pin: wrong(issued.pin) })),
    );
    expect(results.every((r) => r.status === "rejected")).toBe(true);
    const pin = await db.shiftPin.findUniqueOrThrow({ where: { id: issued.pinId } });
    expect(pin.failedAttempts).toBe(5);
    expect(pin.lockedAt).not.toBeNull();
  });

  it("um acerto repõe o contador de tentativas", async () => {
    const { chief, event, operator, reg } = await setup();
    const issued = await issueShiftPin(db, chief, KEY, { eventId: event.id, userId: operator.userId });
    const dev = await device(reg.credential);
    await expect(startShift(db, dev, KEY, { userId: operator.userId, pin: wrong(issued.pin) })).rejects.toBeTruthy();
    await startShift(db, dev, KEY, { userId: operator.userId, pin: issued.pin });
    expect((await db.shiftPin.findUniqueOrThrow({ where: { id: issued.pinId } })).failedAttempts).toBe(0);
  });

  it("recusa PIN expirado, de outro evento, de outra portaria ou de operador suspenso", async () => {
    const { chief, event, gate, operator, reg } = await setup();
    const dev = await device(reg.credential);

    const issued = await issueShiftPin(db, chief, KEY, { eventId: event.id, userId: operator.userId });
    await db.shiftPin.update({ where: { id: issued.pinId }, data: { expiresAt: new Date(Date.now() - 1000) } });
    await expect(startShift(db, dev, KEY, { userId: operator.userId, pin: issued.pin })).rejects.toMatchObject({ code: "VALIDATION" });
    expect(await listShiftOperators(db, dev)).toHaveLength(0);

    const other = await createPublishedEvent(chief);
    const elsewhere = await issueShiftPin(db, chief, KEY, { eventId: other.event.id, userId: operator.userId });
    await expect(startShift(db, dev, KEY, { userId: operator.userId, pin: elsewhere.pin })).rejects.toMatchObject({
      code: "VALIDATION",
    });

    const south = await createGate(db, chief, event.id, "Portaria Sul");
    const southOp = await addMember(chief, "GATE_OPERATOR");
    await db.membership.updateMany({ where: { userId: southOp.userId }, data: { assignedGateId: south.id } });
    const southPin = await issueShiftPin(db, chief, KEY, { eventId: event.id, userId: southOp.userId });
    expect((await listShiftOperators(db, dev)).map((o) => o.userId)).not.toContain(southOp.userId);
    await expect(startShift(db, dev, KEY, { userId: southOp.userId, pin: southPin.pin })).rejects.toMatchObject({
      code: "VALIDATION",
    });
    expect(gate.id).not.toBe(south.id);

    const suspended = await addMember(chief, "GATE_OPERATOR");
    const sPin = await issueShiftPin(db, chief, KEY, { eventId: event.id, userId: suspended.userId });
    await db.membership.updateMany({ where: { userId: suspended.userId }, data: { suspendedAt: new Date() } });
    await expect(startShift(db, dev, KEY, { userId: suspended.userId, pin: sPin.pin })).rejects.toMatchObject({ code: "VALIDATION" });
  });

  it("terminal de outra organização não abre turno com PIN alheio", async () => {
    const { chief, event, operator } = await setup();
    const issued = await issueShiftPin(db, chief, KEY, { eventId: event.id, userId: operator.userId });
    const intruder = await createOrgWithUser();
    const own = await createPublishedEvent(intruder);
    const theirs = await registerOfflineDevice(db, intruder, { eventId: own.event.id, name: "Terminal intruso" });
    const dev = await device(theirs.credential);
    expect(await listShiftOperators(db, dev)).toHaveLength(0);
    await expect(startShift(db, dev, KEY, { userId: operator.userId, pin: issued.pin })).rejects.toMatchObject({ code: "VALIDATION" });
  });

  it("terminar turno bloqueia o terminal; revogar o PIN termina o turno", async () => {
    const { chief, event, operator, reg } = await setup();
    const issued = await issueShiftPin(db, chief, KEY, { eventId: event.id, userId: operator.userId });
    await startShift(db, await device(reg.credential), KEY, { userId: operator.userId, pin: issued.pin });

    await endShift(db, await device(reg.credential));
    const locked = await device(reg.credential);
    expect(locked.activeUserId).toBeNull();
    await expect(requireShiftOperator(db, locked)).rejects.toMatchObject({ code: "FORBIDDEN", details: { shift: "required" } });
    expect(await db.deviceShift.count({ where: { deviceId: reg.device.id, endedAt: null } })).toBe(0);

    await startShift(db, locked, KEY, { userId: operator.userId, pin: issued.pin });
    await revokeShiftPin(db, chief, issued.pinId);
    const afterRevoke = await device(reg.credential);
    expect(afterRevoke.activeUserId).toBeNull();
    await expect(startShift(db, afterRevoke, KEY, { userId: operator.userId, pin: issued.pin })).rejects.toMatchObject({
      code: "VALIDATION",
    });
  });

  it("operador suspenso a meio do turno deixa de validar", async () => {
    const { chief, event, operator, reg } = await setup();
    const issued = await issueShiftPin(db, chief, KEY, { eventId: event.id, userId: operator.userId });
    await startShift(db, await device(reg.credential), KEY, { userId: operator.userId, pin: issued.pin });
    await db.membership.updateMany({ where: { userId: operator.userId }, data: { suspendedAt: new Date() } });
    await expect(requireShiftOperator(db, await device(reg.credential))).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("revogar o terminal fecha o turno aberto", async () => {
    const { chief, reg } = await setup();
    await revokeDevice(db, chief, reg.device.id);
    expect(await db.deviceShift.count({ where: { deviceId: reg.device.id, endedAt: null } })).toBe(0);
  });
});

describe("validação e sincronização com operador de turno", () => {
  async function onShift() {
    const base = await setup();
    const issued = await issueShiftPin(db, base.chief, KEY, { eventId: base.event.id, userId: base.operator.userId });
    await startShift(db, await device(base.reg.credential), KEY, { userId: base.operator.userId, pin: issued.pin });
    const dev = await device(base.reg.credential);
    return { ...base, dev };
  }

  it("validação online regista o operador de turno, o terminal e a portaria do terminal", async () => {
    const { event, batch, gate, dev, operator } = await onShift();
    const { tickets } = await purchase(event.slug, batch.id, 1);
    const ctx: AuthContext = await requireShiftOperator(db, dev);
    const res = await validateTicket(
      db,
      ctx,
      { eventId: dev.eventId, gateId: dev.gateId ?? undefined, input: tokenFor(tickets[0]), scanId: randomUUID() },
      qrKeys,
      { deviceId: dev.deviceId },
    );
    expect(res.result).toBe("ACCEPTED");
    const log = await db.checkinLog.findFirstOrThrow({ where: { ticketId: tickets[0].id } });
    expect(log).toMatchObject({ operatorUserId: operator.userId, deviceId: dev.deviceId, gateId: gate.id, source: "ONLINE" });
  });

  it("sincronização atribui cada leitura ao operador do turno, não a quem preparou", async () => {
    const { chief, event, batch, dev, operator } = await onShift();
    const { tickets } = await purchase(event.slug, batch.id, 3);
    const stranger = await addMember(chief, "GATE_OPERATOR");
    const scans = [
      { scanId: randomUUID(), ticketId: tickets[0].id, localResult: "ACCEPTED" as const, scannedAt: new Date().toISOString(), operatorId: operator.userId },
      // Operador que nunca teve turno neste terminal: vale o turno registado no servidor.
      { scanId: randomUUID(), ticketId: tickets[1].id, localResult: "ACCEPTED" as const, scannedAt: new Date().toISOString(), operatorId: stranger.userId },
      // Terminal antigo sem operador na leitura.
      { scanId: randomUUID(), ticketId: tickets[2].id, localResult: "ACCEPTED" as const, scannedAt: new Date().toISOString() },
    ];
    const { results } = await syncOfflineScans(db, dev, { scans });
    expect(results.every((r) => r.result === "ACCEPTED")).toBe(true);
    const logs = await db.checkinLog.findMany({ where: { deviceId: dev.deviceId }, select: { ticketId: true, operatorUserId: true } });
    const byTicket = Object.fromEntries(logs.map((l) => [l.ticketId, l.operatorUserId]));
    expect(byTicket[tickets[0].id]).toBe(operator.userId);
    expect(byTicket[tickets[1].id]).toBe(operator.userId);
    expect(byTicket[tickets[2].id]).toBe(operator.userId);
    expect(Object.values(byTicket)).not.toContain(chief.userId);
  });
});

describe("barreiras na base de dados", () => {
  it("CHECKs de tentativas e bloqueio; um PIN ativo por operador e evento; um turno aberto por terminal", async () => {
    const { chief, event, operator, reg } = await setup();
    const issued = await issueShiftPin(db, chief, KEY, { eventId: event.id, userId: operator.userId });
    await expect(db.shiftPin.update({ where: { id: issued.pinId }, data: { failedAttempts: 6 } })).rejects.toThrow();
    await expect(db.shiftPin.update({ where: { id: issued.pinId }, data: { failedAttempts: 2, lockedAt: new Date() } })).rejects.toThrow();
    await expect(
      db.shiftPin.create({
        data: {
          id: randomUUID(),
          organizationId: chief.organizationId,
          eventId: event.id,
          userId: operator.userId,
          pinHash: "x",
          issuedByUserId: chief.userId,
          expiresAt: new Date(Date.now() + 3600_000),
        },
      }),
    ).rejects.toThrow();
    await expect(
      db.deviceShift.create({ data: { organizationId: chief.organizationId, deviceId: reg.device.id, userId: operator.userId, method: "PIN" } }),
    ).rejects.toThrow();
    await expect(
      db.deviceShift.create({
        data: { organizationId: chief.organizationId, deviceId: reg.device.id, userId: operator.userId, method: "OUTRO", endedAt: new Date() },
      }),
    ).rejects.toThrow();
  });
});
