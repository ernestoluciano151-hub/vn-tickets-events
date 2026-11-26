import { ShieldCheck } from "lucide-react";
import Link from "next/link";
import { getInvitationPreview } from "@/modules/identity/application/team";
import { ROLE_DESCRIPTIONS, ROLE_LABELS } from "@/modules/identity/domain/permissions";
import { db } from "@/shared/infrastructure/db";
import { Alert, BrandMark, ButtonLink, StatusPill } from "@/shared/ui/primitives";
import { AcceptInvitationForm } from "./accept-form";

export const metadata = { title: "Convite para a equipa", robots: { index: false, follow: false } };

export default async function InvitationPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const invitation = await getInvitationPreview(db, token);

  return (
    <div className="relative grid min-h-dvh place-items-center overflow-hidden bg-surface px-4 py-10">
      <div className="pointer-events-none absolute -left-40 -top-40 h-[30rem] w-[30rem] rounded-full bg-brand/15 blur-3xl" aria-hidden />
      <div className="pointer-events-none absolute -bottom-40 -right-20 h-96 w-96 rounded-full bg-cyan/20 blur-3xl" aria-hidden />
      <main id="conteudo" className="relative w-full max-w-md">
        <Link href="/" className="mb-6 inline-block" aria-label="VN TICKETS — página inicial">
          <BrandMark />
        </Link>
        <div className="glass space-y-5 p-6">
          {!invitation ? (
            <>
              <h1 className="text-2xl font-bold">Convite indisponível</h1>
              <Alert tone="warning">
                Este convite expirou, foi revogado ou já foi utilizado. Peça ao organizador um novo link.
              </Alert>
              <ButtonLink href="/entrar" variant="secondary" className="w-full">
                Já tenho conta — entrar
              </ButtonLink>
            </>
          ) : (
            <>
              <div>
                <p className="label-caps text-brand">Convite para a equipa</p>
                <h1 className="mt-1 text-2xl font-bold">{invitation.organizationName}</h1>
                <p className="mt-1 text-sm text-on-surface-variant">
                  Olá {invitation.name}, foi convidado(a) para colaborar nesta organização.
                </p>
              </div>
              <div className="rounded-xl bg-surface-low/80 p-4 text-sm">
                <div className="flex flex-wrap items-center gap-2">
                  <StatusPill tone="brand" dot={false}>
                    {ROLE_LABELS[invitation.role]}
                  </StatusPill>
                  {invitation.gateName && <StatusPill tone="neutral">{invitation.gateName}</StatusPill>}
                </div>
                <p className="mt-2 text-on-surface-variant">{ROLE_DESCRIPTIONS[invitation.role]}</p>
                <p className="mt-2 text-xs text-muted">
                  Válido até{" "}
                  {new Intl.DateTimeFormat("pt-PT", { dateStyle: "short", timeStyle: "short" }).format(invitation.expiresAt)}
                </p>
              </div>
              <AcceptInvitationForm
                token={token}
                email={invitation.email}
                defaultName={invitation.name}
                hasAccount={invitation.hasAccount}
              />
              <p className="flex items-start gap-2 text-xs text-on-surface-variant">
                <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-success" aria-hidden />
                A sua password é pessoal: nem o organizador nem a VN TICKETS a conseguem ver.
              </p>
            </>
          )}
        </div>
      </main>
    </div>
  );
}
