import { KeyRound, MonitorSmartphone } from "lucide-react";
import { getMfaStatus } from "@/modules/identity/application/mfa";
import { listUserSessions } from "@/modules/identity/application/sessions";
import { requireAccount } from "@/modules/identity/infrastructure/next-session";
import { db } from "@/shared/infrastructure/db";
import { Alert, Card, CardHeader, PageHeader, StatusPill } from "@/shared/ui/primitives";
import { DisableMfa, EnrollMfa, RegenerateCodes, RevokeOtherSessions } from "./forms";

export const metadata = { title: "Segurança da conta" };

const fmt = new Intl.DateTimeFormat("pt-PT", { dateStyle: "short", timeStyle: "short" });

/** Descrição curta do browser/sistema a partir do User-Agent (sem guardar nada novo). */
function deviceLabel(ua: string | null): string {
  if (!ua) return "Dispositivo desconhecido";
  const browser = /Edg\//.test(ua) ? "Edge" : /Firefox\//.test(ua) ? "Firefox" : /Chrome\//.test(ua) ? "Chrome" : /Safari\//.test(ua) ? "Safari" : "Browser";
  const os = /iPhone|iPad/.test(ua) ? "iOS" : /Android/.test(ua) ? "Android" : /Mac OS X/.test(ua) ? "macOS" : /Windows/.test(ua) ? "Windows" : /Linux/.test(ua) ? "Linux" : "";
  return os ? `${browser} · ${os}` : browser;
}

export default async function SecurityPage({ searchParams }: { searchParams: Promise<{ motivo?: string }> }) {
  const account = await requireAccount();
  const [{ motivo }, status, sessions] = await Promise.all([
    searchParams,
    getMfaStatus(db, account.userId),
    listUserSessions(db, account.userId),
  ]);
  const adminNeedsMfa = account.isSuperAdmin && !status.enabled;

  return (
    <div className="space-y-6">
      <PageHeader eyebrow="Conta" title="Segurança" description={`${account.userName} · ${account.userEmail}`} />

      {(adminNeedsMfa || motivo === "admin") && !status.enabled && (
        <Alert tone="warning" title="A área de plataforma exige verificação em dois passos">
          Ative-a abaixo para continuar.
        </Alert>
      )}
      {!account.hasOrganization && !account.isSuperAdmin && (
        <Alert tone="neutral" title="Sem organização ativa">
          A sua conta não tem acesso a nenhuma organização ativa. Contacte o organizador que o convidou.
        </Alert>
      )}

      <Card>
        <CardHeader
          eyebrow="Proteção da conta"
          title="Verificação em dois passos"
          actions={status.enabled ? <StatusPill tone="success">Ativa</StatusPill> : <StatusPill tone="neutral">Inativa</StatusPill>}
        />
        {status.enabled ? (
          <div className="space-y-5">
            <div className="flex flex-wrap gap-x-8 gap-y-2 text-sm">
              <p>
                <span className="text-on-surface-variant">Ativa desde </span>
                <span className="font-semibold">{status.enabledAt ? fmt.format(status.enabledAt) : "—"}</span>
              </p>
              <p className="flex items-center gap-1.5">
                <KeyRound className="h-4 w-4 text-on-surface-variant" aria-hidden />
                <span className="text-on-surface-variant">Códigos de recuperação por usar: </span>
                <span className="font-semibold">{status.recoveryRemaining}</span>
              </p>
            </div>
            {status.recoveryRemaining <= 3 && (
              <Alert tone="warning">Restam poucos códigos de recuperação. Gere novos códigos e guarde-os num local seguro.</Alert>
            )}
            <RegenerateCodes />
            <div className="border-t border-divider pt-5">
              {account.isSuperAdmin ? (
                <p className="text-sm text-on-surface-variant">Contas de super-admin têm de manter a verificação em dois passos.</p>
              ) : (
                <DisableMfa />
              )}
            </div>
          </div>
        ) : (
          <EnrollMfa />
        )}
      </Card>

      <Card>
        <CardHeader eyebrow="Acessos" title="Sessões ativas" actions={<RevokeOtherSessions disabled={sessions.length <= 1} />} />
        <ul className="divide-y divide-divider">
          {sessions.map((s) => (
            <li key={s.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
              <div className="flex items-center gap-3">
                <span className="grid h-9 w-9 place-items-center rounded-xl bg-surface-low text-on-surface-variant">
                  <MonitorSmartphone className="h-4 w-4" aria-hidden />
                </span>
                <div>
                  <p className="text-sm font-semibold">{deviceLabel(s.userAgent)}</p>
                  <p className="text-xs text-muted">
                    Início {fmt.format(s.createdAt)} · última atividade {fmt.format(s.lastSeenAt)}
                  </p>
                </div>
              </div>
              <div className="flex gap-2">
                {s.mfaVerifiedAt && <StatusPill tone="brand" dot={false}>2FA</StatusPill>}
                {s.id === account.sessionId && <StatusPill tone="success">Esta sessão</StatusPill>}
              </div>
            </li>
          ))}
        </ul>
      </Card>
    </div>
  );
}
