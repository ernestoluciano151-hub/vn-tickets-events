import type { PayoutGateway, PayoutInput, PayoutResult } from "../domain/payout-gateway";

/** Transferência simulada e determinística: confirma no momento, nenhum dinheiro se move. */
export class MockPayoutGateway implements PayoutGateway {
  readonly name = "mock";

  async send(input: PayoutInput): Promise<PayoutResult> {
    return { providerReference: `mock_po_${input.idempotencyKey}`, status: "SUCCEEDED" };
  }
}
