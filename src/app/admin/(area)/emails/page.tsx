import { clsx } from "clsx";
import { AlertTriangle, Clock, MailCheck } from "lucide-react";
import Link from "next/link";
import {
  countEmailsByStatus,
  EMAIL_STATUS_FILTERS,
  type EmailStatusFilter,
  listEmails,
} from "@/modules/notifications/application/emails";
import { getEmailMode } from "@/modules/notifications/infrastructure/registry";
import { db } from "@/shared/infrastructure/db";
import { fmtInt } from "@/shared/ui/format";
import { Alert, Card, EmptyState, KpiCard, PageHeader, StatusPill } from "@/shared/ui/primitives";
import { requirePlatform } from "../../platform-session";
import { EMAIL_STATUS_LABEL, EMAIL_TEMPLATE_LABEL } from "./labels";

export const metadata = { title: "Emails · Plataforma" };

const dateTime = new Intl.DateTimeFormat("pt-PT", { dateStyle: "short", timeStyle: "short", timeZone: "Europe/Lisbon" });

const FILTER_LABEL: Record<EmailStatusFilter, string> = { todos: "Todos", PENDING: "Por enviar", SENT: "Enviados", FAILED: "Falhados" };

export default async function PlatformEmailsPage({ searchParams }: { searchParams: Promise<{ estado?: string }> }) {
  await requirePlatform("/admin/emails");
  const { estado } = await searchParams;
  const filter: EmailStatusFilter = EMAIL_STATUS_FILTERS.includes(estado as EmailStatusFilter) ? (estado as EmailStatusFilter) : "todos";
  const [rows, counts] = await Promise.all([listEmails(db, filter), countEmailsByStatus(db)]);
  const mode = getEmailMode();

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Plataforma"
        title="Emails"
        description="Bilhetes, recuperação de password e avisos às organizações. O worker envia a fila a cada 5 segundos e repete as falhas temporárias. Horas de Lisboa."
      />

      {mode === "mock" ? (
        <Alert tone="warning" title="Modo simulado">
          Nenhum email sai do servidor: esta é a caixa de correio de todas as mensagens. Abra uma para ler o conteúdo e seguir os
          links. Um fornecedor real exige domínio verificado, contrato e credenciais.
        </Alert>
      ) : (
        <Alert tone="danger" title="Sem fornecedor de email">
          EMAIL_MODE=live, mas nenhum fornecedor está ligado: as mensagens ficam por enviar.
        </Alert>
      )}

      <div className="grid gap-4 sm:grid-cols-3">
        <KpiCard label="Por enviar" value={fmtInt(counts.PENDING)} icon={<Clock className="h-4 w-4" />} hint="Na fila ou a aguardar" />
        <KpiCard label="Enviados" value={fmtInt(counts.SENT)} icon={<MailCheck className="h-4 w-4" />} hint={mode === "mock" ? "Na caixa simulada" : "Aceites pelo fornecedor"} />
        <KpiCard label="Falhados" value={fmtInt(counts.FAILED)} icon={<AlertTriangle className="h-4 w-4" />} hint="Sem novas tentativas" />
      </div>

      <nav aria-label="Estado" className="flex flex-wrap gap-2">
        {EMAIL_STATUS_FILTERS.map((key) => (
          <Link
            key={key}
            href={key === "todos" ? "/admin/emails" : `/admin/emails?estado=${key}`}
            aria-current={key === filter ? "page" : undefined}
            className={clsx(
              "rounded-full border px-3 py-1.5 text-sm font-semibold",
              key === filter ? "border-navy bg-navy text-white" : "border-divider bg-surface-lowest text-on-surface-variant hover:border-outline-variant",
            )}
          >
            {FILTER_LABEL[key]}
          </Link>
        ))}
      </nav>

      <Card className="p-0 sm:p-0">
        {rows.length === 0 ? (
          <div className="p-6">
            <EmptyState title="Sem mensagens" description="Os emails aparecem aqui quando um pedido é pago, alguém pede para recuperar a password ou há um aviso para uma organização." />
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[760px] text-sm">
              <thead>
                <tr className="border-b border-divider text-left">
                  <th scope="col" className="label-caps px-5 py-3">Criado</th>
                  <th scope="col" className="label-caps px-3 py-3">Mensagem</th>
                  <th scope="col" className="label-caps px-3 py-3">Para</th>
                  <th scope="col" className="label-caps px-3 py-3">Organização</th>
                  <th scope="col" className="label-caps px-5 py-3 text-right">Estado</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((m) => {
                  const st = EMAIL_STATUS_LABEL[m.status];
                  return (
                    <tr key={m.id} className="border-b border-divider/60 last:border-0 hover:bg-surface-low/50">
                      <td className="tabular whitespace-nowrap px-5 py-3 text-on-surface-variant">{dateTime.format(m.createdAt)}</td>
                      <td className="px-3 py-3">
                        <Link href={`/admin/emails/${m.id}`} className="font-semibold text-brand hover:underline">
                          {m.subject}
                        </Link>
                        <span className="block text-xs text-on-surface-variant">{EMAIL_TEMPLATE_LABEL[m.template]}</span>
                      </td>
                      <td className="break-all px-3 py-3">{m.toEmail}</td>
                      <td className="px-3 py-3 text-on-surface-variant">{m.organization?.name ?? "—"}</td>
                      <td className="px-5 py-3 text-right">
                        <StatusPill tone={st.tone}>{st.label}</StatusPill>
                        {m.status !== "SENT" && m.attempts > 0 && (
                          <span className="mt-1 block text-xs text-on-surface-variant">
                            {m.attempts} {m.attempts === 1 ? "tentativa" : "tentativas"}
                          </span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
}
