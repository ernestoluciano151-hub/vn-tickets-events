import { KeyRound, MonitorSmartphone } from "lucide-react";
import { listOfflineDevices } from "@/modules/checkin/application/offline-devices";
import { listPinEligibleOperators, listPinEvents, listShiftPins } from "@/modules/checkin/application/shift-pins";
import { requireAuth } from "@/modules/identity/infrastructure/next-session";
import { db } from "@/shared/infrastructure/db";
import { ButtonLink, Card, CardHeader, EmptyState, PageHeader, StatusPill } from "@/shared/ui/primitives";
import { IssueShiftPinForm, RevokeShiftPinButton } from "./forms";

export const metadata = { title: "PINs de turno" };

const dateTime = new Intl.DateTimeFormat("pt-PT", { dateStyle: "short", timeStyle: "short" });

const STATE_PILL = {
  active: { tone: "success", label: "Ativo" },
  locked: { tone: "danger", label: "Bloqueado" },
  expired: { tone: "neutral", label: "Expirado" },
  revoked: { tone: "neutral", label: "Revogado" },
} as const;

export default async function ShiftPinsPage() {
  const ctx = await requireAuth("gate.manage");
  const [events, operators, pins, devices] = await Promise.all([
    listPinEvents(db, ctx),
    listPinEligibleOperators(db, ctx),
    listShiftPins(db, ctx),
    listOfflineDevices(db, ctx),
  ]);
  const shared = devices.filter((d) => d.state === "active");

  return (
    <>
      <PageHeader
        eyebrow="Portaria"
        title="PINs de turno"
        description="Troca rápida de operador num terminal partilhado. Cada operador recebe um PIN pessoal de 6 dígitos para um evento; o PIN só é mostrado uma vez e bloqueia ao fim de 5 tentativas erradas."
        actions={
          <ButtonLink href="/app/checkin" variant="secondary">
            Validação & Check-in
          </ButtonLink>
        }
      />

      <div className="grid gap-6 xl:grid-cols-[1fr_420px]">
        <div className="space-y-6">
          <Card>
            <CardHeader eyebrow="Emitidos" title="PINs da equipa" />
            {pins.length === 0 ? (
              <EmptyState
                icon={<KeyRound className="h-8 w-8" />}
                title="Ainda sem PINs"
                description="Gere um PIN para cada operador que vá usar um terminal partilhado."
              />
            ) : (
              <ul className="divide-y divide-divider">
                {pins.map((p) => {
                  const pill = STATE_PILL[p.state];
                  return (
                    <li key={p.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
                      <div className="min-w-0">
                        <p className="flex flex-wrap items-center gap-2 font-medium">
                          {p.operatorName} <StatusPill tone={pill.tone}>{pill.label}</StatusPill>
                        </p>
                        <p className="text-xs text-on-surface-variant">
                          {p.eventTitle} · emitido por {p.issuedByName} a {dateTime.format(p.createdAt)}
                        </p>
                        <p className="text-xs text-muted">
                          {p.lastUsedAt ? `Último turno aberto ${dateTime.format(p.lastUsedAt)}` : "Ainda não usado"}
                          {p.state === "active" && p.failedAttempts > 0 ? ` · ${p.failedAttempts} tentativa(s) errada(s)` : ""}
                          {p.state === "active" ? ` · válido até ${dateTime.format(p.expiresAt)}` : ""}
                        </p>
                      </div>
                      {(p.state === "active" || p.state === "locked") && <RevokeShiftPinButton pinId={p.id} operatorName={p.operatorName} />}
                    </li>
                  );
                })}
              </ul>
            )}
          </Card>

          <Card>
            <CardHeader eyebrow="Agora" title="Terminais e operador de turno" />
            {shared.length === 0 ? (
              <p className="text-sm text-on-surface-variant">
                Nenhum terminal ativo. Prepare o modo offline em Validação &amp; Check-in e escolha “Usar como terminal partilhado”.
              </p>
            ) : (
              <ul className="divide-y divide-divider">
                {shared.map((d) => (
                  <li key={d.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
                    <div className="flex min-w-0 items-center gap-3">
                      <MonitorSmartphone className="h-5 w-5 shrink-0 text-brand" aria-hidden />
                      <div className="min-w-0">
                        <p className="font-medium">{d.name}</p>
                        <p className="text-xs text-muted">
                          {d.eventTitle} · {d.gateName ?? "Sem portaria"}
                        </p>
                      </div>
                    </div>
                    {d.shiftOperatorName ? (
                      <StatusPill tone="success">Em turno: {d.shiftOperatorName}</StatusPill>
                    ) : (
                      <StatusPill tone="neutral">Bloqueado</StatusPill>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>

        <Card className="h-fit">
          <CardHeader eyebrow="Novo PIN" title="Gerar PIN de turno" />
          {events.length === 0 ? (
            <p className="text-sm text-on-surface-variant">Não há eventos publicados a decorrer ou futuros.</p>
          ) : operators.length === 0 ? (
            <p className="text-sm text-on-surface-variant">Não há membros ativos que possam validar bilhetes.</p>
          ) : (
            <IssueShiftPinForm events={events} operators={operators} />
          )}
          <p className="mt-4 text-xs text-muted">
            Gerar outro PIN para a mesma pessoa e evento invalida o anterior. Revogar um PIN termina o turno dessa pessoa em
            qualquer terminal do evento.
          </p>
        </Card>
      </div>
    </>
  );
}
