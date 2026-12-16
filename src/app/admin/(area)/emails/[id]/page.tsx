import { ArrowLeft } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getEmailForPlatform } from "@/modules/notifications/application/emails";
import { emailRenderDeps } from "@/modules/notifications/infrastructure/app-deps";
import { isEmailSimulated } from "@/modules/notifications/infrastructure/registry";
import { isAppError } from "@/shared/domain/errors";
import { db } from "@/shared/infrastructure/db";
import { Alert, Card, CardHeader, PageHeader, StatusPill } from "@/shared/ui/primitives";
import { requirePlatform } from "../../../platform-session";
import { RetryEmailButton } from "../forms";
import { EMAIL_STATUS_LABEL, EMAIL_TEMPLATE_LABEL } from "../labels";

export const metadata = { title: "Email · Plataforma", referrer: "no-referrer" };

const dateTime = new Intl.DateTimeFormat("pt-PT", { dateStyle: "short", timeStyle: "medium", timeZone: "Europe/Lisbon" });

/** Texto simples com os links da própria aplicação clicáveis (só esses). */
function LinkedText({ text, appUrl }: { text: string; appUrl: string }) {
  const parts = text.split(/(https?:\/\/\S+)/g);
  return (
    <pre className="whitespace-pre-wrap break-words font-sans text-sm leading-relaxed">
      {parts.map((part, i) =>
        part.startsWith(appUrl) ? (
          <a key={i} href={part} className="break-all font-semibold text-brand hover:underline">
            {part}
          </a>
        ) : (
          <span key={i}>{part}</span>
        ),
      )}
    </pre>
  );
}

export default async function PlatformEmailPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ feito?: string }> }) {
  const { id } = await params;
  const { feito } = await searchParams;
  const { actor } = await requirePlatform(`/admin/emails/${id}`);
  const deps = emailRenderDeps();
  let data: Awaited<ReturnType<typeof getEmailForPlatform>>;
  try {
    data = await getEmailForPlatform(db, actor, id, { ...deps, simulated: isEmailSimulated() });
  } catch (error) {
    if (isAppError(error) && error.code === "NOT_FOUND") notFound();
    throw error;
  }
  const { message: m, content, note } = data;
  const st = EMAIL_STATUS_LABEL[m.status];
  const rows: Array<[string, string]> = [
    ["Para", m.toEmail],
    ["Modelo", EMAIL_TEMPLATE_LABEL[m.template]],
    ["Organização", m.organization?.name ?? "—"],
    ["Criado", dateTime.format(m.createdAt)],
    ["Enviado", m.sentAt ? dateTime.format(m.sentAt) : "—"],
    ["Tentativas", String(m.attempts)],
    ["Referência do fornecedor", m.providerMessageId ?? "—"],
  ];

  return (
    <div className="space-y-6">
      <Link href="/admin/emails" className="inline-flex items-center gap-1.5 text-sm font-semibold text-brand hover:underline">
        <ArrowLeft className="h-4 w-4" aria-hidden /> Emails
      </Link>
      <PageHeader eyebrow={m.isSimulated ? "Email simulado" : "Email"} title={content?.subject ?? m.subject} />

      {feito === "reenviado" && (
        <div role="status">
          <Alert tone="success">A mensagem voltou para a fila. O worker tenta enviá-la nos próximos segundos.</Alert>
        </div>
      )}

      <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_22rem] [&>*]:min-w-0">
        <Card>
          <CardHeader eyebrow="Conteúdo" title={content ? "Como o destinatário o recebe" : "Conteúdo indisponível"} />
          {content ? (
            <div className="space-y-6">
              <div className="rounded-xl border border-divider bg-surface-lowest p-4">
                <LinkedText text={content.text} appUrl={deps.appUrl} />
              </div>
              <details className="rounded-xl border border-divider bg-surface-lowest px-4 py-3">
                <summary className="cursor-pointer text-sm font-semibold">Ver a versão HTML</summary>
                {/* Sem scripts nem acesso à página (sandbox vazio). */}
                <iframe title="Versão HTML do email" sandbox="" srcDoc={content.html} className="mt-3 h-[480px] w-full rounded-lg border border-divider bg-white" />
              </details>
            </div>
          ) : (
            <p className="text-sm text-on-surface-variant">{note}</p>
          )}
        </Card>

        <Card>
          <CardHeader eyebrow="Entrega" title="Estado" actions={<StatusPill tone={st.tone}>{st.label}</StatusPill>} />
          <dl className="space-y-2 text-sm">
            {rows.map(([k, v]) => (
              <div key={k} className="flex justify-between gap-3">
                <dt className="text-on-surface-variant">{k}</dt>
                <dd className="break-all text-right font-medium">{v}</dd>
              </div>
            ))}
          </dl>
          {m.lastError && (
            <div className="mt-4">
              <Alert tone={m.status === "FAILED" ? "danger" : "warning"} title={m.status === "FAILED" ? "Motivo da falha" : "Última falha"}>
                {m.lastError}
              </Alert>
            </div>
          )}
          {m.status === "FAILED" && (
            <div className="mt-4">
              <RetryEmailButton emailId={m.id} />
            </div>
          )}
        </Card>
      </div>
    </div>
  );
}
