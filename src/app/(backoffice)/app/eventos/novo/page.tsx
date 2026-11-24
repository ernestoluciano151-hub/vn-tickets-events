import { requireAuth } from "@/modules/identity/infrastructure/next-session";
import { db } from "@/shared/infrastructure/db";
import { PageHeader } from "@/shared/ui/primitives";
import { CreateEventForm } from "../forms";

export const metadata = { title: "Criar evento" };

export default async function NewEventPage() {
  const ctx = await requireAuth("event.write");
  const org = await db.organization.findUniqueOrThrow({ where: { id: ctx.organizationId } });
  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader
        eyebrow="Criar & gerir eventos"
        title="Criar novo evento"
        description="O evento é criado em rascunho. Depois adicione lotes de bilhetes, coloque-os à venda e publique."
      />
      <CreateEventForm defaultCountry={org.country} defaultCurrency={org.baseCurrency} />
    </div>
  );
}
