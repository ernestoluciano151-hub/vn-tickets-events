import { CloudOff, DoorOpen, Fingerprint, History, ScanLine, ShieldCheck, Users } from "lucide-react";
import { listOfflineDevices } from "@/modules/checkin/application/offline-devices";
import { listAssignableGates, listGateOverview, listTeam } from "@/modules/identity/application/team";
import { ROLE_LABELS } from "@/modules/identity/domain/permissions";
import { requireAuth } from "@/modules/identity/infrastructure/next-session";
import { db } from "@/shared/infrastructure/db";
import { fmtInt } from "@/shared/ui/format";
import { CardHeader, EmptyState, PageHeader, StatusPill } from "@/shared/ui/primitives";
import { type GateOption, InviteMember, MemberActions, ResendInvitationButton, RevokeDeviceButton, RevokeInvitationButton } from "./forms";

export const metadata = { title: "Equipa & Permissões" };

const dateTime = new Intl.DateTimeFormat("pt-PT", { dateStyle: "short", timeStyle: "short" });

function initials(name: string): string {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase())
    .join("");
}

const INVITE_EMAIL = {
  PENDING: { label: "Email por enviar", tone: "warning" },
  SENT: { label: "Email enviado", tone: "success" },
  FAILED: { label: "Email falhou", tone: "danger" },
} as const;

export default async function TeamPage() {
  const ctx = await requireAuth("member.manage");
  const [team, gateOverview, assignable, devices] = await Promise.all([
    listTeam(db, ctx),
    listGateOverview(db, ctx),
    listAssignableGates(db, ctx),
    listOfflineDevices(db, ctx),
  ]);
  const gates: GateOption[] = assignable.map((g) => ({ id: g.id, label: `${g.name} — ${g.event.title}` }));
  const activeMembers = team.members.filter((m) => !m.suspended).length;
  const online = team.members.filter((m) => m.activeSessions > 0 && !m.suspended).length;

  return (
    <>
      <PageHeader
        eyebrow="Portaria, permissões & controlo de acesso"
        title="Equipa de Portaria & Permissões"
        description="Convide pessoas com funções dedicadas, atribua portarias específicas e controle quem pode validar bilhetes. Cada membro entra com a sua própria conta — as credenciais da organização nunca são partilhadas."
      />

      {/* Portarias */}
      <section aria-labelledby="gates-title" className="mb-8">
        <h2 id="gates-title" className="sr-only">
          Portarias
        </h2>
        {gateOverview.length === 0 ? (
          <EmptyState
            icon={<DoorOpen className="h-8 w-8" />}
            title="Ainda não há portarias em eventos publicados"
            description="Crie portarias na página de cada evento para as poder atribuir à equipa."
          />
        ) : (
          <ul className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
            {gateOverview.map((g, i) => (
              <li key={g.id} className="glass flex flex-col gap-4 p-5">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <StatusPill tone={g.active ? "success" : "neutral"}>{g.active ? "Em operação" : "Inativa"}</StatusPill>
                    <h3 className="mt-2 truncate text-base font-semibold">{g.name}</h3>
                    <p className="truncate text-xs text-muted">{g.eventTitle}</p>
                  </div>
                  <span className="label-caps shrink-0 rounded-lg bg-surface-low px-2 py-1">Portão #{String(i + 1).padStart(2, "0")}</span>
                </div>
                <dl className="grid grid-cols-2 gap-3 rounded-xl bg-surface-low/80 p-3">
                  <div>
                    <dt className="label-caps">Leituras (24h)</dt>
                    <dd className="tabular font-display text-2xl font-bold text-brand">{fmtInt(g.scans24h)}</dd>
                  </div>
                  <div>
                    <dt className="label-caps">Entradas (24h)</dt>
                    <dd className="tabular font-display text-2xl font-bold">{fmtInt(g.accepted24h)}</dd>
                  </div>
                </dl>
                <p className="flex items-center gap-2 text-xs text-on-surface-variant">
                  <Users className="h-4 w-4 shrink-0" aria-hidden />
                  {g.operators.length > 0 ? (
                    <span className="truncate">
                      Atribuídos: <span className="font-semibold text-on-surface">{g.operators.join(", ")}</span>
                    </span>
                  ) : (
                    "Sem operadores fixos — supervisores podem validar aqui"
                  )}
                </p>
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* Convite */}
      <section aria-label="Convidar membro" className="mb-8">
        <InviteMember gates={gates} />
      </section>

      {/* Equipa */}
      <section className="glass mb-8 overflow-hidden p-0" aria-labelledby="team-title">
        <div className="flex flex-wrap items-end justify-between gap-3 px-5 pb-3 pt-5 sm:px-6">
          <div>
            <h2 id="team-title" className="text-lg font-semibold">
              Membros & sessões ativas
            </h2>
            <p className="text-sm text-on-surface-variant">
              {fmtInt(activeMembers)} {activeMembers === 1 ? "membro ativo" : "membros ativos"} · {fmtInt(online)} com sessão iniciada
            </p>
          </div>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[920px] text-sm">
            <thead className="bg-surface/80 text-left">
              <tr className="border-y border-divider">
                <th scope="col" className="label-caps px-5 py-3">Membro</th>
                <th scope="col" className="label-caps px-5 py-3">Função</th>
                <th scope="col" className="label-caps px-5 py-3">Portaria</th>
                <th scope="col" className="label-caps px-5 py-3">Sessões</th>
                <th scope="col" className="label-caps px-5 py-3 text-right">Leituras (24h)</th>
                <th scope="col" className="label-caps px-5 py-3">Estado</th>
                <th scope="col" className="label-caps px-5 py-3 text-right">Ações</th>
              </tr>
            </thead>
            <tbody>
              {team.members.map((m) => (
                <tr key={m.membershipId} className="border-b border-divider align-top last:border-0 hover:bg-surface/70">
                  <td className="px-5 py-3">
                    <div className="flex items-center gap-3">
                      <span
                        className={
                          m.role === "ORGANIZER"
                            ? "flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-navy text-xs font-bold text-white"
                            : "flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-brand-soft text-xs font-bold text-brand-dark"
                        }
                        aria-hidden
                      >
                        {initials(m.name)}
                      </span>
                      <div className="min-w-0">
                        <p className="font-medium">
                          {m.name} {m.isSelf && <span className="text-xs font-normal text-muted">(você)</span>}
                        </p>
                        <p className="truncate text-xs text-muted">{m.email}</p>
                      </div>
                    </div>
                  </td>
                  <td className="px-5 py-3">
                    <StatusPill tone={m.role === "ORGANIZER" ? "brand" : m.role === "GATE_CHIEF" ? "vip" : "neutral"} dot={false}>
                      {ROLE_LABELS[m.role]}
                    </StatusPill>
                  </td>
                  <td className="px-5 py-3 text-xs">
                    {m.gate ? (
                      <>
                        <p className="font-medium text-on-surface">{m.gate.name}</p>
                        <p className="text-muted">{m.gate.eventTitle}</p>
                      </>
                    ) : m.role === "GATE_CHIEF" || m.role === "GATE_OPERATOR" ? (
                      <span className="text-on-surface-variant">Todas (flutuante)</span>
                    ) : (
                      <span className="text-muted">—</span>
                    )}
                  </td>
                  <td className="px-5 py-3 text-xs">
                    <p className="tabular font-medium">{m.activeSessions}</p>
                    <p className="text-muted">{m.lastSeenAt ? `Visto ${dateTime.format(m.lastSeenAt)}` : "Sem sessão ativa"}</p>
                  </td>
                  <td className="tabular px-5 py-3 text-right">
                    <p className="font-semibold">{fmtInt(m.scans24h)}</p>
                    <p className="text-xs text-muted">{fmtInt(m.accepted24h)} aceites</p>
                  </td>
                  <td className="px-5 py-3">
                    {m.suspended ? (
                      <StatusPill tone="danger">Suspenso</StatusPill>
                    ) : m.activeSessions > 0 ? (
                      <StatusPill tone="success">Online</StatusPill>
                    ) : (
                      <StatusPill tone="neutral">Offline</StatusPill>
                    )}
                  </td>
                  <td className="px-5 py-3">
                    <MemberActions
                      membershipId={m.membershipId}
                      name={m.name}
                      role={m.role}
                      assignedGateId={m.gate?.id ?? null}
                      suspended={m.suspended}
                      isSelf={m.isSelf}
                      activeSessions={m.activeSessions}
                      gates={gates}
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* Convites pendentes */}
      {team.invitations.length > 0 && (
        <section className="glass mb-8 p-5 sm:p-6" aria-labelledby="invites-title">
          <CardHeader eyebrow="A aguardar aceitação" title="Convites pendentes" />
          <h2 id="invites-title" className="sr-only">
            Convites pendentes
          </h2>
          <ul className="divide-y divide-divider">
            {team.invitations.map((inv) => (
              <li key={inv.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
                <div className="min-w-0">
                  <p className="font-medium">
                    {inv.name} <span className="text-xs font-normal text-muted">· {inv.email}</span>
                  </p>
                  <p className="text-xs text-on-surface-variant">
                    {ROLE_LABELS[inv.role]}
                    {inv.gateName ? ` · ${inv.gateName}` : ""} ·{" "}
                    {inv.expired ? (
                      <span className="font-semibold text-danger-ink">expirado</span>
                    ) : (
                      <>expira {dateTime.format(inv.expiresAt)}</>
                    )}
                  </p>
                  {inv.delivery && (
                    <p className="mt-1">
                      <StatusPill tone={INVITE_EMAIL[inv.delivery.status].tone}>
                        {INVITE_EMAIL[inv.delivery.status].label} · {dateTime.format(inv.delivery.at)}
                      </StatusPill>
                    </p>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {!inv.expired && <ResendInvitationButton invitationId={inv.id} />}
                  <RevokeInvitationButton invitationId={inv.id} name={inv.name} />
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}

      {/* Terminais offline (ADR-0009) */}
      <section className="glass mb-8 overflow-hidden p-0" aria-labelledby="devices-title">
        <div className="px-5 pb-3 pt-5 sm:px-6">
          <h2 id="devices-title" className="flex items-center gap-2 text-lg font-semibold">
            <CloudOff className="h-5 w-5 text-brand" aria-hidden /> Terminais offline
          </h2>
          <p className="text-sm text-on-surface-variant">
            Terminais preparados para validar sem rede. Revogue de imediato um terminal perdido: deixa de descarregar a
            lista e de sincronizar. Os PINs para terminais partilhados geram-se em{" "}
            <a href="/app/checkin/turnos" className="font-semibold text-brand underline">
              PINs de turno
            </a>
            .
          </p>
        </div>
        {devices.length === 0 ? (
          <p className="px-5 pb-5 text-sm text-on-surface-variant sm:px-6">
            Nenhum terminal preparado. Os operadores preparam o modo offline no terminal de check-in.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[860px] text-sm">
              <thead className="bg-surface/80 text-left">
                <tr className="border-y border-divider">
                  <th scope="col" className="label-caps px-5 py-3">Terminal</th>
                  <th scope="col" className="label-caps px-5 py-3">Evento · portaria</th>
                  <th scope="col" className="label-caps px-5 py-3">Última sincronização</th>
                  <th scope="col" className="label-caps px-5 py-3 text-right">Leituras offline</th>
                  <th scope="col" className="label-caps px-5 py-3 text-right">Conflitos</th>
                  <th scope="col" className="label-caps px-5 py-3">Estado</th>
                  <th scope="col" className="label-caps px-5 py-3 text-right">Ações</th>
                </tr>
              </thead>
              <tbody>
                {devices.map((d) => (
                  <tr key={d.id} className="border-b border-divider last:border-0 hover:bg-surface/70">
                    <td className="px-5 py-3">
                      <p className="font-medium">{d.name}</p>
                      <p className="text-xs text-muted">Preparado por {d.operatorName}</p>
                      {d.state === "active" && (
                        <p className="text-xs text-on-surface-variant">
                          {d.shiftOperatorName ? `Em turno: ${d.shiftOperatorName}` : "Bloqueado — à espera de PIN"}
                        </p>
                      )}
                    </td>
                    <td className="px-5 py-3">
                      <p>{d.eventTitle}</p>
                      <p className="text-xs text-muted">{d.gateName ?? "Sem portaria"}</p>
                    </td>
                    <td className="tabular px-5 py-3 text-on-surface-variant">
                      {d.lastSyncAt ? dateTime.format(d.lastSyncAt) : "—"}
                    </td>
                    <td className="tabular px-5 py-3 text-right">{fmtInt(d.offlineScans)}</td>
                    <td className={d.conflicts > 0 ? "tabular px-5 py-3 text-right font-semibold text-danger-ink" : "tabular px-5 py-3 text-right"}>
                      {fmtInt(d.conflicts)}
                    </td>
                    <td className="whitespace-nowrap px-5 py-3">
                      {d.state === "active" && <StatusPill tone="success">Ativo até {dateTime.format(d.expiresAt)}</StatusPill>}
                      {d.state === "expired" && <StatusPill tone="neutral">Expirado</StatusPill>}
                      {d.state === "revoked" && <StatusPill tone="danger">Revogado</StatusPill>}
                    </td>
                    <td className="px-5 py-3 text-right">
                      {d.state !== "revoked" && <RevokeDeviceButton deviceId={d.id} name={d.name} />}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Proteções */}
      <section aria-labelledby="security-title" className="rounded-2xl bg-surface-low/70 p-5 sm:p-6">
        <p className="label-caps flex items-center gap-2">
          <ShieldCheck className="h-4 w-4" aria-hidden /> Protocolos de segurança do recinto
        </p>
        <h2 id="security-title" className="mt-1 text-lg font-semibold">
          Regras anti-fraude aplicadas pelo servidor
        </h2>
        <ul className="mt-4 grid grid-cols-1 gap-4 md:grid-cols-3">
          <li className="glass p-5">
            <ScanLine className="h-6 w-6 text-danger" aria-hidden />
            <h3 className="mt-3 font-semibold">Entrada única por bilhete</h3>
            <p className="mt-1 text-sm text-on-surface-variant">
              A validação é uma transição atómica na base de dados: o mesmo QR lido em várias portarias ao mesmo tempo só
              entra uma vez.
            </p>
          </li>
          <li className="glass p-5">
            <Fingerprint className="h-6 w-6 text-brand" aria-hidden />
            <h3 className="mt-3 font-semibold">Contas individuais e portaria fixa</h3>
            <p className="mt-1 text-sm text-on-surface-variant">
              Cada operador usa a sua conta. Com portaria atribuída, leituras noutra portaria são recusadas e registadas.
            </p>
          </li>
          <li className="glass p-5">
            <History className="h-6 w-6 text-success" aria-hidden />
            <h3 className="mt-3 font-semibold">Registo de auditoria</h3>
            <p className="mt-1 text-sm text-on-surface-variant">
              Todas as leituras (aceites e recusadas) e as alterações à equipa ficam registadas com operador, portaria e
              hora.
            </p>
          </li>
        </ul>
      </section>
    </>
  );
}
