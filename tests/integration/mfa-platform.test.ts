import { randomBytes, randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";
import {
  beginLogin,
  completeLoginChallenge,
  LOGIN_CHALLENGE_MAX_ATTEMPTS,
} from "@/modules/identity/application/auth";
import {
  confirmTotpEnrollment,
  disableMfa,
  getMfaStatus,
  type MfaDeps,
  regenerateRecoveryCodes,
  startTotpEnrollment,
  verifySecondFactor,
} from "@/modules/identity/application/mfa";
import { createSession, homePathFor, resolveAccount, resolveSession } from "@/modules/identity/application/sessions";
import { totpAt } from "@/modules/identity/domain/totp";
import { hashPassword } from "@/modules/identity/infrastructure/password";
import {
  ADMIN_STEP_UP_MS,
  checkPlatformAccess,
  extendTrial,
  listOrganizations,
  reactivateOrganization,
  suspendOrganization,
} from "@/modules/platform/application/admin";
import { createOrgWithUser, db, resetDb } from "../support/factories";

const PASSWORD = "password-de-teste-123";
let passwordHash: string;
let clock = 1_900_000_000_000;
const deps: MfaDeps = { key: randomBytes(32).toString("base64url"), now: () => clock };

/** Avança o relógio um passo TOTP inteiro (30 s) para obter um código novo. */
const tick = () => {
  clock += 30_000;
};

async function createUser(opts: { superAdmin?: boolean } = {}) {
  passwordHash ??= await hashPassword(PASSWORD);
  return db.user.create({
    data: { email: `u-${randomUUID().slice(0, 8)}@exemplo.test`, name: "Utilizador", passwordHash, isSuperAdmin: !!opts.superAdmin },
  });
}

async function session(userId: string, organizationId: string | null = null) {
  const { token } = await createSession(db, { userId, organizationId, userAgent: "vitest" });
  const row = await db.session.findFirstOrThrow({ where: { userId }, orderBy: { createdAt: "desc" } });
  return { token, sessionId: row.id };
}

/** Ativa a 2FA e devolve o segredo e os códigos de recuperação. */
async function enroll(user: { id: string; email: string }) {
  const { sessionId } = await session(user.id);
  const { secret } = await startTotpEnrollment(db, deps, user);
  const { recoveryCodes } = await confirmTotpEnrollment(db, deps, { userId: user.id, sessionId }, { password: PASSWORD, code: totpAt(secret, clock) });
  tick();
  return { secret, recoveryCodes, sessionId };
}

beforeEach(async () => {
  await resetDb();
});

describe("ativação da 2FA", () => {
  it("exige password e código corretos; gera 10 códigos; termina as outras sessões; marca a sessão atual", async () => {
    const user = await createUser();
    const other = await session(user.id);
    const { sessionId } = await session(user.id);
    const { secret } = await startTotpEnrollment(db, deps, user);

    await expect(
      confirmTotpEnrollment(db, deps, { userId: user.id, sessionId }, { password: "errada-errada-1", code: totpAt(secret, clock) }),
    ).rejects.toMatchObject({ code: "UNAUTHENTICATED" });
    await expect(
      confirmTotpEnrollment(db, deps, { userId: user.id, sessionId }, { password: PASSWORD, code: "000000" }),
    ).rejects.toMatchObject({ code: "UNAUTHENTICATED" });
    expect((await getMfaStatus(db, user.id)).enabled).toBe(false);

    const { recoveryCodes } = await confirmTotpEnrollment(db, deps, { userId: user.id, sessionId }, { password: PASSWORD, code: totpAt(secret, clock) });
    expect(recoveryCodes).toHaveLength(10);
    expect(new Set(recoveryCodes).size).toBe(10);
    expect(await getMfaStatus(db, user.id)).toMatchObject({ enabled: true, recoveryRemaining: 10 });
    expect(await db.session.findUnique({ where: { id: other.sessionId } })).toBeNull();
    expect((await db.session.findUniqueOrThrow({ where: { id: sessionId } })).mfaVerifiedAt).not.toBeNull();

    // Na BD: segredo cifrado (nunca em claro) e códigos só como HMAC.
    const row = await db.userMfa.findUniqueOrThrow({ where: { userId: user.id } });
    expect(row.totpSecretEnc).not.toContain(secret);
    expect(row.pendingSecretEnc).toBeNull();
    const stored = await db.mfaRecoveryCode.findMany({ where: { userId: user.id } });
    expect(stored.every((c) => !recoveryCodes.includes(c.codeHash) && /^[0-9a-f]{64}$/.test(c.codeHash))).toBe(true);
  });

  it("a configuração pendente expira ao fim de 10 minutos", async () => {
    const user = await createUser();
    const { sessionId } = await session(user.id);
    const { secret } = await startTotpEnrollment(db, deps, user);
    clock += 11 * 60_000;
    await expect(
      confirmTotpEnrollment(db, deps, { userId: user.id, sessionId }, { password: PASSWORD, code: totpAt(secret, clock) }),
    ).rejects.toMatchObject({ code: "VALIDATION" });
  });
});

describe("segundo fator", () => {
  it("cada código TOTP só é aceite uma vez, mesmo com pedidos concorrentes", async () => {
    const user = await createUser();
    const { secret } = await enroll(user);
    const code = totpAt(secret, clock);
    const results = await Promise.all(Array.from({ length: 5 }, () => verifySecondFactor(db, deps, user.id, code)));
    expect(results.filter((r) => r === "totp")).toHaveLength(1);
    // Um código de um passo anterior ao último aceite também é recusado.
    tick();
    expect(await verifySecondFactor(db, deps, user.id, totpAt(secret, clock - 60_000))).toBeNull();
    expect(await verifySecondFactor(db, deps, user.id, totpAt(secret, clock))).toBe("totp");
  });

  it("códigos de recuperação: uso único, tolerantes a minúsculas e espaços", async () => {
    const user = await createUser();
    const { recoveryCodes } = await enroll(user);
    const code = recoveryCodes[3];
    expect(await verifySecondFactor(db, deps, user.id, code.toLowerCase().replace("-", " "))).toBe("recovery");
    expect(await verifySecondFactor(db, deps, user.id, code)).toBeNull();
    expect((await getMfaStatus(db, user.id)).recoveryRemaining).toBe(9);
    // Códigos de outro utilizador não servem.
    const other = await createUser();
    const second = await enroll(other);
    expect(await verifySecondFactor(db, deps, user.id, second.recoveryCodes[0])).toBeNull();
  });

  it("regenerar invalida os códigos antigos", async () => {
    const user = await createUser();
    const { secret, recoveryCodes } = await enroll(user);
    const { recoveryCodes: fresh } = await regenerateRecoveryCodes(db, deps, { userId: user.id }, { password: PASSWORD, code: totpAt(secret, clock) });
    tick();
    expect(await verifySecondFactor(db, deps, user.id, recoveryCodes[0])).toBeNull();
    expect(await verifySecondFactor(db, deps, user.id, fresh[0])).toBe("recovery");
  });
});

describe("login em dois passos", () => {
  it("sem 2FA abre sessão direto; com 2FA exige desafio de uso único", async () => {
    const plain = await createUser();
    expect(await beginLogin(db, { userId: plain.id, organizationId: null }, clock)).toEqual({ mfaRequired: false });

    const user = await createUser();
    const { secret } = await enroll(user);
    const step = await beginLogin(db, { userId: user.id, organizationId: null }, clock);
    if (!step.mfaRequired) throw new Error("esperado desafio");

    await expect(completeLoginChallenge(db, deps, step.challengeToken, "000000")).rejects.toMatchObject({ code: "UNAUTHENTICATED" });
    const done = await completeLoginChallenge(db, deps, step.challengeToken, totpAt(secret, clock));
    expect(done).toMatchObject({ userId: user.id, method: "totp" });
    // O desafio foi consumido: não pode ser reutilizado.
    tick();
    await expect(completeLoginChallenge(db, deps, step.challengeToken, totpAt(secret, clock))).rejects.toThrow(/Inicie sessão novamente/);
  });

  it(`o desafio é destruído após ${LOGIN_CHALLENGE_MAX_ATTEMPTS} tentativas erradas`, async () => {
    const user = await createUser();
    const { secret } = await enroll(user);
    const step = await beginLogin(db, { userId: user.id, organizationId: null }, clock);
    if (!step.mfaRequired) throw new Error("esperado desafio");
    for (let i = 0; i < LOGIN_CHALLENGE_MAX_ATTEMPTS; i++) {
      await expect(completeLoginChallenge(db, deps, step.challengeToken, "111111")).rejects.toMatchObject({ code: "UNAUTHENTICATED" });
    }
    expect(await db.loginChallenge.count({ where: { userId: user.id } })).toBe(0);
    await expect(completeLoginChallenge(db, deps, step.challengeToken, totpAt(secret, clock))).rejects.toThrow(/Inicie sessão novamente/);
  });

  it("o desafio expira ao fim de 5 minutos", async () => {
    const user = await createUser();
    const { secret } = await enroll(user);
    const step = await beginLogin(db, { userId: user.id, organizationId: null }, Date.now() - 6 * 60_000);
    if (!step.mfaRequired) throw new Error("esperado desafio");
    await expect(
      completeLoginChallenge(db, { ...deps, now: () => Date.now() }, step.challengeToken, totpAt(secret, clock)),
    ).rejects.toThrow(/expirou/);
  });
});

describe("desativação", () => {
  it("utilizador comum desativa com password + código; super-admin não pode", async () => {
    const user = await createUser();
    const { secret, sessionId } = await enroll(user);
    await disableMfa(db, deps, { userId: user.id }, { password: PASSWORD, code: totpAt(secret, clock) });
    expect((await getMfaStatus(db, user.id)).enabled).toBe(false);
    expect(await db.mfaRecoveryCode.count({ where: { userId: user.id } })).toBe(0);
    expect((await db.session.findUniqueOrThrow({ where: { id: sessionId } })).mfaVerifiedAt).toBeNull();

    const admin = await createUser({ superAdmin: true });
    const a = await enroll(admin);
    await expect(disableMfa(db, deps, { userId: admin.id }, { password: PASSWORD, code: totpAt(a.secret, clock) })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
  });
});

describe("área de plataforma", () => {
  it("acesso: não admin → sem 2FA → sem verificação recente → ok", async () => {
    const regular = await createUser();
    const r = await session(regular.id);
    expect(await checkPlatformAccess(db, { userId: regular.id, sessionId: r.sessionId })).toBe("not_admin");

    const admin = await createUser({ superAdmin: true });
    const s = await session(admin.id);
    expect(await checkPlatformAccess(db, { userId: admin.id, sessionId: s.sessionId })).toBe("mfa_setup_required");

    const { sessionId } = await enroll(admin);
    // A sessão onde ativou fica verificada; uma sessão nova só com password não.
    expect(await checkPlatformAccess(db, { userId: admin.id, sessionId })).toBe("ok");
    const fresh = await session(admin.id);
    expect(await checkPlatformAccess(db, { userId: admin.id, sessionId: fresh.sessionId })).toBe("step_up_required");
    // Verificação com mais de 60 minutos volta a exigir o código.
    await db.session.update({ where: { id: sessionId }, data: { mfaVerifiedAt: new Date(Date.now() - ADMIN_STEP_UP_MS - 1000) } });
    expect(await checkPlatformAccess(db, { userId: admin.id, sessionId })).toBe("step_up_required");
    // A sessão de outro utilizador não serve.
    expect(await checkPlatformAccess(db, { userId: admin.id, sessionId: r.sessionId })).toBe("not_admin");
  });

  it("super-admin sem organização: tem conta mas não backoffice; página inicial é /admin", async () => {
    const admin = await createUser({ superAdmin: true });
    const { token } = await session(admin.id);
    expect(await resolveSession(db, token)).toBeNull();
    const account = await resolveAccount(db, token);
    expect(account).toMatchObject({ isSuperAdmin: true, hasOrganization: false, mfaEnabled: false });
    expect(homePathFor(account!)).toBe("/admin");
  });

  it("suspender corta o acesso dos membros; reativar repõe o estado anterior; tudo auditado", async () => {
    const org = await createOrgWithUser("ORGANIZER");
    await db.organization.update({ where: { id: org.organizationId }, data: { status: "ACTIVE" } });
    const member = await session(org.userId, org.organizationId);
    expect(await resolveSession(db, member.token)).not.toBeNull();

    const admin = await createUser({ superAdmin: true });
    const { sessionId } = await enroll(admin);
    const actor = { userId: admin.id, sessionId };

    // Utilizador comum não pode, mesmo chamando o caso de uso diretamente.
    const regular = await createUser();
    const rs = await session(regular.id);
    await expect(
      suspendOrganization(db, { userId: regular.id, sessionId: rs.sessionId }, { organizationId: org.organizationId, reason: "teste de acesso" }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });

    await expect(suspendOrganization(db, actor, { organizationId: org.organizationId, reason: "x" })).rejects.toMatchObject({ code: "VALIDATION" });
    await suspendOrganization(db, actor, { organizationId: org.organizationId, reason: "Fraude reportada pelo banco" });
    expect(await resolveSession(db, member.token)).toBeNull();
    await expect(suspendOrganization(db, actor, { organizationId: org.organizationId, reason: "outra vez" })).rejects.toMatchObject({ code: "CONFLICT" });
    expect((await listOrganizations(db, { status: "SUSPENDED" })).map((o) => o.id)).toEqual([org.organizationId]);

    expect(await reactivateOrganization(db, actor, { organizationId: org.organizationId, reason: "Situação resolvida" })).toBe("ACTIVE");
    expect(await resolveSession(db, member.token)).not.toBeNull();

    const audit = await db.auditLog.findMany({ where: { organizationId: org.organizationId, action: { startsWith: "platform." } }, orderBy: { createdAt: "asc" } });
    expect(audit.map((a) => a.action)).toEqual(["platform.organization_suspended", "platform.organization_reactivated"]);
    expect(audit.every((a) => a.actorUserId === admin.id)).toBe(true);
    expect(audit[0].metadata).toMatchObject({ reason: "Fraude reportada pelo banco", previousStatus: "ACTIVE" });
  });

  it("prolongar período experimental: só organizações em TRIAL, 1–90 dias, a contar do fim atual", async () => {
    const org = await createOrgWithUser("ORGANIZER");
    const end = new Date(Date.now() + 5 * 86400_000);
    await db.organization.update({ where: { id: org.organizationId }, data: { status: "TRIAL", trialEndsAt: end } });
    const admin = await createUser({ superAdmin: true });
    const { sessionId } = await enroll(admin);
    const actor = { userId: admin.id, sessionId };

    await expect(extendTrial(db, actor, { organizationId: org.organizationId, days: 91, reason: "pedido do cliente" })).rejects.toMatchObject({ code: "VALIDATION" });
    const until = await extendTrial(db, actor, { organizationId: org.organizationId, days: "10", reason: "pedido do cliente" });
    expect(until.getTime()).toBe(end.getTime() + 10 * 86400_000);

    await db.organization.update({ where: { id: org.organizationId }, data: { status: "ACTIVE" } });
    await expect(extendTrial(db, actor, { organizationId: org.organizationId, days: 5, reason: "pedido do cliente" })).rejects.toMatchObject({ code: "CONFLICT" });
  });
});
