import { ScanLine } from "lucide-react";
import { requireAuth } from "@/modules/identity/infrastructure/next-session";
import { db } from "@/shared/infrastructure/db";
import { EmptyState, PageHeader } from "@/shared/ui/primitives";
import { CheckinTerminal } from "./terminal";

export const metadata = { title: "Validação & Check-in" };

export default async function CheckinPage({ searchParams }: { searchParams: Promise<{ evento?: string }> }) {
  const ctx = await requireAuth("checkin.perform");
  const { evento } = await searchParams;
  // Membros com portaria atribuída só veem o evento e a portaria dessa atribuição
  // (a restrição é imposta também no servidor, em validateTicket).
  const gateFilter = ctx.assignedGateId ? { id: ctx.assignedGateId } : {};
  const events = await db.event.findMany({
    where: {
      organizationId: ctx.organizationId,
      status: "PUBLISHED",
      ...(ctx.assignedGateId ? { gates: { some: { id: ctx.assignedGateId, active: true } } } : {}),
    },
    orderBy: { startsAt: "asc" },
    select: {
      id: true,
      title: true,
      gates: { where: { active: true, ...gateFilter }, select: { id: true, name: true }, orderBy: { createdAt: "asc" } },
    },
    take: 50,
  });

  if (events.length === 0) {
    return (
      <>
        <PageHeader eyebrow="Portaria" title="Validação & Check-in" />
        <EmptyState
          icon={<ScanLine className="h-8 w-8" />}
          title="Nenhum evento publicado"
          description="O terminal de check-in fica disponível para eventos publicados da sua organização."
        />
      </>
    );
  }
  const selected = events.find((e) => e.id === evento) ?? events[0];

  return (
    <>
      <PageHeader
        eyebrow="Portaria ativa"
        title="Validação & Check-in"
        description={`Operador: ${ctx.userName}. Cada bilhete só pode entrar uma vez, em qualquer portaria.`}
      />
      <CheckinTerminal events={events} initialEventId={selected.id} userId={ctx.userId} />
    </>
  );
}
