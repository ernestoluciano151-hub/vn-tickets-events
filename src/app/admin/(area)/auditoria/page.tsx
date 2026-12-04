import { clsx } from "clsx";
import Link from "next/link";
import { AUDIT_SCOPES, type AuditScope, listAudit } from "@/modules/platform/application/admin";
import { db } from "@/shared/infrastructure/db";
import { Card, EmptyState, PageHeader } from "@/shared/ui/primitives";
import { requirePlatform } from "../../platform-session";
import { AUDIT_LABELS } from "../status";

export const metadata = { title: "Auditoria · Plataforma" };

const dateTime = new Intl.DateTimeFormat("pt-PT", { dateStyle: "short", timeStyle: "medium" });

/** Mostra só campos de metadados conhecidos e seguros (nunca o objeto inteiro). */
function metaSummary(metadata: unknown): string | null {
  if (!metadata || typeof metadata !== "object") return null;
  const m = metadata as Record<string, unknown>;
  const parts: string[] = [];
  if (typeof m.reason === "string") parts.push(`motivo: “${m.reason}”`);
  if (typeof m.method === "string") parts.push(`método: ${m.method === "recovery" ? "código de recuperação" : "app"}`);
  if (typeof m.mfa === "boolean") parts.push(m.mfa ? "com 2FA" : "sem 2FA");
  if (typeof m.days === "number") parts.push(`+${m.days} dias`);
  if (typeof m.count === "number") parts.push(`${m.count} sessões`);
  return parts.length ? parts.join(" · ") : null;
}

export default async function AuditPage({ searchParams }: { searchParams: Promise<{ ambito?: string }> }) {
  await requirePlatform("/admin/auditoria");
  const { ambito } = await searchParams;
  const scope: AuditScope = ambito && ambito in AUDIT_SCOPES ? (ambito as AuditScope) : "platform";
  const rows = await listAudit(db, scope);
  return (
    <div className="space-y-6">
      <PageHeader eyebrow="Plataforma" title="Auditoria" description="Últimos 200 registos." />
      <nav aria-label="Âmbito" className="flex flex-wrap gap-2">
        {(Object.keys(AUDIT_SCOPES) as AuditScope[]).map((key) => (
          <Link
            key={key}
            href={`/admin/auditoria?ambito=${key}`}
            aria-current={key === scope ? "page" : undefined}
            className={clsx(
              "rounded-full border px-3 py-1.5 text-sm font-semibold",
              key === scope ? "border-navy bg-navy text-white" : "border-divider bg-surface-lowest text-on-surface-variant hover:border-outline-variant",
            )}
          >
            {AUDIT_SCOPES[key].label}
          </Link>
        ))}
      </nav>
      <Card className="p-0 sm:p-0">
        {rows.length === 0 ? (
          <div className="p-6">
            <EmptyState title="Sem registos neste âmbito" />
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[760px] text-sm">
              <thead>
                <tr className="border-b border-divider text-left">
                  <th scope="col" className="label-caps px-5 py-3">Quando</th>
                  <th scope="col" className="label-caps px-3 py-3">Ação</th>
                  <th scope="col" className="label-caps px-3 py-3">Autor</th>
                  <th scope="col" className="label-caps px-3 py-3">Organização</th>
                  <th scope="col" className="label-caps px-5 py-3">Detalhe</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-divider">
                {rows.map((r) => (
                  <tr key={r.id}>
                    <td className="whitespace-nowrap px-5 py-3 tabular">{dateTime.format(r.createdAt)}</td>
                    <td className="px-3 py-3 font-semibold">{AUDIT_LABELS[r.action] ?? r.action}</td>
                    <td className="px-3 py-3">{r.actorEmail ?? "—"}</td>
                    <td className="px-3 py-3">
                      {r.organizationId && r.organizationName ? (
                        <Link href={`/admin/organizacoes/${r.organizationId}`} className="text-brand hover:underline">{r.organizationName}</Link>
                      ) : "—"}
                    </td>
                    <td className="px-5 py-3 text-on-surface-variant">{metaSummary(r.metadata) ?? "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
}
