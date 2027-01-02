import assert from 'node:assert/strict';
import test from 'node:test';
import {
  canStartWompiCheckout,
  getWompiAmountInCents,
  matchesPendingWompiPayment,
  matchesWompiPayment
} from '../functions/_shared/wompi-validation.ts';

const reference = 'NTW-demo-store-monthly-550e8400-e29b-41d4-a716-446655440000';
const pendingStore = {
  slug: 'demo-store',
  requested_plan: 'pro',
  plan_status: 'pending_payment',
  subscription_payment_provider: 'wompi',
  payment_provider_ref: reference,
  billing_cycle: 'monthly'
};
const payment = {
  reference,
  amountInCents: 4_900_000,
  currency: 'COP'
};

test('checkout only starts for a pending Pro request with the selected billing cycle', () => {
  assert.equal(canStartWompiCheckout(pendingStore, 'monthly'), true);
  assert.equal(canStartWompiCheckout(pendingStore, 'annual'), false);
  assert.equal(canStartWompiCheckout({ ...pendingStore, plan_status: 'active' }, 'monthly'), false);
  assert.equal(canStartWompiCheckout({ ...pendingStore, billing_cycle: 'annual' }, 'monthly'), false);
});

test('Wompi price schedule preserves exact COP cent values', () => {
  assert.equal(getWompiAmountInCents('monthly'), 4_900_000);
  assert.equal(getWompiAmountInCents('annual'), 21_000_000);
  assert.equal(getWompiAmountInCents('invalid'), null);
});

test('payment must match the persisted reference, store, cycle, status, amount and COP currency', () => {
  assert.equal(matchesPendingWompiPayment(pendingStore, payment), true);
  assert.equal(matchesPendingWompiPayment({ ...pendingStore, payment_provider_ref: 'other' }, payment), false);
  assert.equal(matchesPendingWompiPayment({ ...pendingStore, slug: 'other-store' }, payment), false);
  assert.equal(matchesPendingWompiPayment({ ...pendingStore, plan_status: 'pending_approval' }, payment), false);
  assert.equal(matchesPendingWompiPayment(pendingStore, { ...payment, amountInCents: 4_899_999 }), false);
  assert.equal(matchesPendingWompiPayment(pendingStore, { ...payment, currency: 'USD' }), false);
  assert.equal(matchesPendingWompiPayment(pendingStore, {
    ...payment,
    reference: 'NTW-demo-store-annual-550e8400-e29b-41d4-a716-446655440000'
  }), false);
  assert.equal(matchesPendingWompiPayment(pendingStore, {
    ...payment,
    reference: 'NTW-demo-store-monthly-not-a-uuid'
  }), false);
});

test('a matching payment reference can be recognized as stale without permitting reconciliation', () => {
  const alreadyReconciled = { ...pendingStore, plan_status: 'pending_approval' };
  assert.equal(matchesWompiPayment(alreadyReconciled, payment), true);
  assert.equal(matchesPendingWompiPayment(alreadyReconciled, payment), false);
});
