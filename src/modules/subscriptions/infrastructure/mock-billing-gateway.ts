import type { SubscriptionBillingGateway, SubscriptionChargeInput, SubscriptionChargeResult } from "../domain/billing-gateway";

/** Cobrança simulada e determinística: aceita no momento, nenhum dinheiro se move. */
export class MockSubscriptionBillingGateway implements SubscriptionBillingGateway {
  readonly name = "mock";

  async charge(input: SubscriptionChargeInput): Promise<SubscriptionChargeResult> {
    return { status: "SUCCEEDED", providerReference: `mock_sub_${input.idempotencyKey}` };
  }
}
