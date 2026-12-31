export type WompiBillingCycle = 'monthly' | 'annual';

export const WOMPI_AMOUNT_IN_CENTS: Record<WompiBillingCycle, number> = {
  monthly: 4_900_000,
  annual: 21_000_000
};

interface WompiStore {
  slug: string;
  requested_plan: string | null;
  plan_status: string | null;
  subscription_payment_provider: string | null;
  payment_provider_ref: string | null;
  billing_cycle: string | null;
}

interface WompiPayment {
  reference: string;
  amountInCents: number;
  currency: string;
}

export function getWompiAmountInCents(cycle: string): number | null {
  return cycle === 'monthly' || cycle === 'annual'
    ? WOMPI_AMOUNT_IN_CENTS[cycle]
    : null;
}

export function canStartWompiCheckout(store: WompiStore, cycle: string): cycle is WompiBillingCycle {
  return (cycle === 'monthly' || cycle === 'annual')
    && store.requested_plan === 'pro'
    && store.plan_status === 'pending_payment'
    && store.billing_cycle === cycle;
}

export function matchesWompiPayment(store: WompiStore, payment: WompiPayment): boolean {
  const cycle = store.billing_cycle;
  if (cycle !== 'monthly' && cycle !== 'annual') return false;
  const amountInCents = getWompiAmountInCents(cycle);
  const referencePrefix = `NTW-${store.slug}-${cycle}-`;
  const referenceSuffix = payment.reference.startsWith(referencePrefix)
    ? payment.reference.slice(referencePrefix.length)
    : '';

  return store.requested_plan === 'pro'
    && store.subscription_payment_provider === 'wompi'
    && store.payment_provider_ref === payment.reference
    && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(referenceSuffix)
    && Number.isInteger(payment.amountInCents)
    && payment.amountInCents === amountInCents
    && payment.currency.toUpperCase() === 'COP';
}

export function matchesPendingWompiPayment(store: WompiStore, payment: WompiPayment): boolean {
  return store.plan_status === 'pending_payment' && matchesWompiPayment(store, payment);
}
