import { CheckCircle2, FlaskConical, XCircle } from "lucide-react";
import { notFound } from "next/navigation";
import { z } from "zod";
import { getPaymentsMode } from "@/modules/payments/infrastructure/registry";
import { db } from "@/shared/infrastructure/db";
import { fmtMoney } from "@/shared/ui/format";
import { Alert, Button, ButtonLink } from "@/shared/ui/primitives";
import { simulatePaymentAction } from "./actions";

export const metadata = { title: "Pagamento simulado", robots: { index: false } };

export default async function MockPaymentPage({ params }: { params: Promise<{ paymentId: string }> }) {
  if (getPaymentsMode() !== "mock") notFound();
  const { paymentId } = await params;
  if (!z.uuid().safeParse(paymentId).success) notFound();
  const payment = await db.payment.findFirst({
    where: { id: paymentId, provider: "MOCK" },
    include: { order: { select: { publicCode: true, status: true, reservationExpiresAt: true, event: { select: { title: true } } } } },
  });
  if (!payment) notFound();

  const open = payment.status === "PENDING" && payment.order.status === "PENDING_PAYMENT";

  return (
    <div className="mx-auto max-w-lg px-4 py-12">
      <div className="glass space-y-6 p-6">
        <div className="flex items-start gap-3 rounded-xl border border-warning-line bg-warning-bg p-4 text-warning-ink">
          <FlaskConical className="mt-0.5 h-5 w-5 shrink-0" aria-hidden />
          <div className="text-sm">
            <p className="font-semibold">Gateway de pagamento SIMULADO</p>
            <p>Ambiente de desenvolvimento. Nenhum valor real é cobrado e nenhum dado de pagamento é recolhido.</p>
          </div>
        </div>
        <div>
          <p className="label-caps">Pedido {payment.order.publicCode}</p>
          <h1 className="mt-1 text-xl font-bold">{payment.order.event.title}</h1>
          <p className="tabular mt-3 font-display text-3xl font-bold">{fmtMoney(payment.amountMinor, payment.currency)}</p>
        </div>
        {open ? (
          <form action={simulatePaymentAction} className="grid gap-3 sm:grid-cols-2">
            <input type="hidden" name="paymentId" value={payment.id} />
            <Button type="submit" name="outcome" value="approve" variant="accent">
              <CheckCircle2 className="h-4 w-4" aria-hidden /> Aprovar pagamento
            </Button>
            <Button type="submit" name="outcome" value="decline" variant="danger">
              <XCircle className="h-4 w-4" aria-hidden /> Recusar pagamento
            </Button>
          </form>
        ) : (
          <Alert tone="neutral" title="Este pagamento já não está pendente.">
            <ButtonLink href={`/pedido/${payment.order.publicCode}`} variant="secondary" className="mt-3">
              Ver estado do pedido
            </ButtonLink>
          </Alert>
        )}
      </div>
    </div>
  );
}
