import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { validateTicket } from "@/modules/checkin/application/validate-ticket";
import { createGate } from "@/modules/events/application/events";
import { createSession, resolveSession } from "@/modules/identity/application/sessions";
import {
  acceptInvitation,
  createInvitation,
  getInvitationPreview,
  listTeam,
  removeMember,
  revokeInvitation,
  revokeMemberSessions,
  setMemberSuspended,
  updateMember,
} from "@/modules/identity/application/team";
import { hashPassword } from "@/modules/identity/infrastructure/password";
import { INVITE_DEPS, addMember, createOrgWithUser, createPublishedEvent, db, purchase, qrKeys, resetDb, tokenFor } from "../support/factories";

beforeEach(resetDb);
afterAll(() => db.$disconnect());

const PASSWORD = "uma-password-de-teste-longa";

async function membershipOf(ctx: { userId: string; organizationId: string }) {
  return db.membership.findUniqueOrThrow({
    where: { userId_organizationId: { userId: ctx.userId, organizationId: ctx.organizationId } },
  });
}

describe("convites", () => {
  it("cria conta nova com função e portaria; o token é de uso único", async () => {
    const owner = await createOrgWithUser();
    const { event } = await createPublishedEvent(owner);
    const gate = await createGate(db, owner, event.id, "Portaria Norte");

    const { token } = await createInvitation(db, owner, {
      name: "Operadora Nova",
      email: "Operadora@Exemplo.test",
      role: "GATE_OPERATOR",
      assignedGateId: gate.id,
    }, INVITE_DEPS);
    const stored = await db.invitation.findFirstOrThrow({ where: { organizationId: owner.organizationId } });
    expect(stored.tokenHash).not.toBe(token); // só o hash é guardado
    expect(stored.email).toBe("operadora@exemplo.test");

    const preview = await getInvitationPreview(db, token);
    expect(preview).toMatchObject({ hasAccount: false, role: "GATE_OPERATOR", gateName: "Portaria Norte" });

    const { userId, organizationId } = await acceptInvitation(db, { token, name: "Operadora Nova", password: PASSWORD });
    expect(organizationId).toBe(owner.organizationId);
    const membership = await db.membership.findFirstOrThrow({ where: { userId } });
    expect(membership).toMatchObject({ role: "GATE_OPERATOR", assignedGateId: gate.id });

    await expect(acceptInvitation(db, { token, name: "Outra", password: PASSWORD })).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(await getInvitationPreview(db, token)).toBeNull();
  });

  it("conta existente só aceita com a password atual", async () => {
    const owner = await createOrgWithUser();
    const other = await createOrgWithUser();
    await db.user.update({ where: { id: other.userId }, data: { passwordHash: await hashPassword(PASSWORD) } });

    const { token } = await createInvitation(db, owner, { name: "Pessoa X", email: other.userEmail, role: "FINANCE_OFFICER" }, INVITE_DEPS);
    expect((await getInvitationPreview(db, token))?.hasAccount).toBe(true);

    await expect(acceptInvitation(db, { token, password: "password-errada-123" })).rejects.toMatchObject({ code: "UNAUTHENTICATED" });
    const { userId } = await acceptInvitation(db, { token, password: PASSWORD });
    expect(userId).toBe(other.userId);
    expect(await db.membership.count({ where: { userId: other.userId } })).toBe(2);
  });

  it("recusa convites expirados ou revogados, e emails que já são membros", async () => {
    const owner = await createOrgWithUser();
    const member = await addMember(owner, "GATE_OPERATOR");
    await expect(
      createInvitation(db, owner, { name: "Duplicado", email: member.userEmail, role: "GATE_OPERATOR" }, INVITE_DEPS),
    ).rejects.toMatchObject({ code: "CONFLICT" });

    const expired = await createInvitation(db, owner, { name: "Pessoa A", email: "a@exemplo.test", role: "GATE_OPERATOR" }, INVITE_DEPS);
    await db.invitation.update({ where: { id: expired.invitationId }, data: { expiresAt: new Date(Date.now() - 1000) } });
    await expect(acceptInvitation(db, { token: expired.token, name: "Pessoa A", password: PASSWORD })).rejects.toMatchObject({ code: "NOT_FOUND" });

    const revoked = await createInvitation(db, owner, { name: "Pessoa B", email: "b@exemplo.test", role: "GATE_OPERATOR" }, INVITE_DEPS);
    await revokeInvitation(db, owner, revoked.invitationId);
    await expect(acceptInvitation(db, { token: revoked.token, name: "Pessoa B", password: PASSWORD })).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("um novo convite para o mesmo email invalida o anterior", async () => {
    const owner = await createOrgWithUser();
    const first = await createInvitation(db, owner, { name: "Pessoa C", email: "c@exemplo.test", role: "GATE_OPERATOR" }, INVITE_DEPS);
    const second = await createInvitation(db, owner, { name: "Pessoa C", email: "c@exemplo.test", role: "GATE_CHIEF" }, INVITE_DEPS);
    expect(await getInvitationPreview(db, first.token)).toBeNull();
    expect((await getInvitationPreview(db, second.token))?.role).toBe("GATE_CHIEF");
  });

  it("aceitações concorrentes do mesmo convite: só uma vence", async () => {
    const owner = await createOrgWithUser();
    const { token } = await createInvitation(db, owner, { name: "Pessoa D", email: "d@exemplo.test", role: "GATE_OPERATOR" }, INVITE_DEPS);
    const results = await Promise.allSettled(
      Array.from({ length: 8 }, () => acceptInvitation(db, { token, name: "Pessoa D", password: PASSWORD })),
    );
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(await db.user.count({ where: { email: "d@exemplo.test" } })).toBe(1);
  });
});

describe("gestão de membros", () => {
  it("só quem tem member.manage gere a equipa", async () => {
    const owner = await createOrgWithUser();
    const chief = await addMember(owner, "GATE_CHIEF");
    await expect(createInvitation(db, chief, { name: "Pessoa E", email: "e@exemplo.test", role: "GATE_OPERATOR" }, INVITE_DEPS)).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    await expect(listTeam(db, chief)).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("garante sempre um organizador ativo e impede alterações à própria conta", async () => {
    const owner = await createOrgWithUser();
    const ownerMembership = await membershipOf(owner);
    await expect(updateMember(db, owner, { membershipId: ownerMembership.id, role: "GATE_OPERATOR" })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    await expect(setMemberSuspended(db, owner, ownerMembership.id, true)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(removeMember(db, owner, ownerMembership.id)).rejects.toMatchObject({ code: "FORBIDDEN" });

    // Com dois organizadores, um pode despromover o outro; o último fica protegido.
    const second = await addMember(owner, "ORGANIZER");
    const secondMembership = await membershipOf(second);
    await updateMember(db, owner, { membershipId: secondMembership.id, role: "FINANCE_OFFICER" });
    expect((await membershipOf(second)).role).toBe("FINANCE_OFFICER");
  });

  it("suspensão termina sessões e bloqueia o acesso; reativação devolve-o", async () => {
    const owner = await createOrgWithUser();
    const operator = await addMember(owner, "GATE_OPERATOR");
    const m = await membershipOf(operator);
    const { token } = await createSession(db, { userId: operator.userId, organizationId: owner.organizationId, userAgent: null });
    expect(await resolveSession(db, token)).not.toBeNull();

    await setMemberSuspended(db, owner, m.id, true);
    expect(await resolveSession(db, token)).toBeNull();

    const again = await createSession(db, { userId: operator.userId, organizationId: owner.organizationId, userAgent: null });
    expect(await resolveSession(db, again.token)).toBeNull(); // suspenso: nova sessão também não dá acesso

    await setMemberSuspended(db, owner, m.id, false);
    expect((await resolveSession(db, again.token))?.role).toBe("GATE_OPERATOR");
  });

  it("desconectar sessões remotas e remover membro", async () => {
    const owner = await createOrgWithUser();
    const operator = await addMember(owner, "GATE_OPERATOR");
    const m = await membershipOf(operator);
    await createSession(db, { userId: operator.userId, organizationId: owner.organizationId, userAgent: null });
    await createSession(db, { userId: operator.userId, organizationId: owner.organizationId, userAgent: null });
    expect(await revokeMemberSessions(db, owner, m.id)).toBe(2);

    await removeMember(db, owner, m.id);
    expect(await db.membership.count({ where: { id: m.id } })).toBe(0);
    expect(await db.auditLog.count({ where: { action: "member.removed", entityId: m.id } })).toBe(1);
  });

  it("isolamento multi-tenant: outra organização não vê nem altera a equipa", async () => {
    const orgA = await createOrgWithUser("ORGANIZER", "Org A");
    const orgB = await createOrgWithUser("ORGANIZER", "Org B");
    const memberA = await addMember(orgA, "GATE_OPERATOR");
    const mA = await membershipOf(memberA);
    const { event } = await createPublishedEvent(orgA);
    const gateA = await createGate(db, orgA, event.id, "Portaria A");
    const invA = await createInvitation(db, orgA, { name: "Pessoa F", email: "f@exemplo.test", role: "GATE_OPERATOR" }, INVITE_DEPS);

    await expect(updateMember(db, orgB, { membershipId: mA.id, role: "ORGANIZER" })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(setMemberSuspended(db, orgB, mA.id, true)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(removeMember(db, orgB, mA.id)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(revokeMemberSessions(db, orgB, mA.id)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(revokeInvitation(db, orgB, invA.invitationId)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(
      createInvitation(db, orgB, { name: "Pessoa G", email: "g@exemplo.test", role: "GATE_OPERATOR", assignedGateId: gateA.id }, INVITE_DEPS),
    ).rejects.toMatchObject({ code: "VALIDATION" });

    const teamB = await listTeam(db, orgB);
    expect(teamB.members.map((x) => x.userId)).toEqual([orgB.userId]);
    expect(teamB.invitations).toHaveLength(0);
  });
});

describe("portaria atribuída no check-in", () => {
  it("operador preso a uma portaria não valida noutra; sem portaria indicada usa a sua", async () => {
    const owner = await createOrgWithUser();
    const { event, batch } = await createPublishedEvent(owner);
    const north = await createGate(db, owner, event.id, "Norte");
    const south = await createGate(db, owner, event.id, "Sul");
    const operator = await addMember(owner, "GATE_OPERATOR");
    await updateMember(db, owner, { membershipId: (await membershipOf(operator)).id, role: "GATE_OPERATOR", assignedGateId: north.id });
    const opCtx = { ...operator, assignedGateId: north.id };
    const { tickets } = await purchase(event.slug, batch.id, 1);
    const token = tokenFor(tickets[0]);

    const wrong = await validateTicket(db, opCtx, { eventId: event.id, gateId: south.id, input: token }, qrKeys);
    expect(wrong.result).toBe("GATE_NOT_AUTHORIZED");
    expect((await db.ticket.findUniqueOrThrow({ where: { id: tickets[0].id } })).status).toBe("VALID");

    const ok = await validateTicket(db, opCtx, { eventId: event.id, input: token }, qrKeys);
    expect(ok.result).toBe("ACCEPTED");
    const log = await db.checkinLog.findFirstOrThrow({ where: { ticketId: tickets[0].id, result: "ACCEPTED" } });
    expect(log.gateId).toBe(north.id);
  });
});
