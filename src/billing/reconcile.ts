/**
 * Shared Stripe reconcile logic.
 *
 * One function, {@link reconcileSubscriptionFromStripe}, reads a customer's
 * subscriptions straight from Stripe and resolves the state we should store.
 * Both the Account page's "Refresh status" sync endpoint (api/billing/sync.ts)
 * and the daily safety-net cron (api/cron/reconcile-subscriptions.ts) call it,
 * so they can never drift on which subscription wins or how a status maps to a
 * state. A dry-run mode computes the resolved state without writing it, so the
 * cron can report what it would change before mutating anything.
 */

import { getStripe } from "./stripe.js";
import {
  applyStripeSubscription,
  stripeStatusToState,
  type SubscriptionState,
} from "../db/subscriptionRepository.js";

/**
 * Stripe statuses that still govern access. Anything else (canceled,
 * incomplete_expired) only wins when there is no live subscription at all.
 */
const LIVE_STATUSES = ["active", "trialing", "past_due", "unpaid", "incomplete"];

/**
 * Pick the subscription that currently governs access for a customer: prefer a
 * live one over a cancelled or expired one; otherwise the most recent (Stripe
 * lists newest first). Pure, so it can be unit-tested without Stripe or a DB.
 */
export function pickGoverningSubscription<T extends { status: string }>(subs: T[]): T | null {
  return subs.find((s) => LIVE_STATUSES.includes(s.status)) ?? subs[0] ?? null;
}

export interface ReconcileResult {
  /** The governing Stripe subscription id, or null when the customer has none. */
  subscriptionId: string | null;
  /** The governing subscription's Stripe status, or null when there is none. */
  stripeStatus: string | null;
  cancelAtPeriodEnd: boolean;
  /** The state resolved from Stripe, or null when there is nothing to apply. */
  newState: SubscriptionState | null;
  /** True when newState was written; false in dry-run or when nothing to apply. */
  applied: boolean;
}

/**
 * Read a customer's subscriptions from Stripe and resolve the state to store.
 * With `dryRun` the state is computed but not written, so a caller can report
 * what would change without mutating the pilots row.
 */
export async function reconcileSubscriptionFromStripe(
  userId: string,
  stripeCustomerId: string,
  opts: { dryRun?: boolean } = {},
): Promise<ReconcileResult> {
  const stripe = getStripe();
  const subs = await stripe.subscriptions.list({
    customer: stripeCustomerId,
    status: "all",
    limit: 10,
  });

  const governing = pickGoverningSubscription(subs.data);
  if (!governing) {
    return {
      subscriptionId: null,
      stripeStatus: null,
      cancelAtPeriodEnd: false,
      newState: null,
      applied: false,
    };
  }

  const cancelAtPeriodEnd = Boolean(governing.cancel_at_period_end);
  if (opts.dryRun) {
    return {
      subscriptionId: governing.id,
      stripeStatus: governing.status,
      cancelAtPeriodEnd,
      newState: stripeStatusToState(governing.status, cancelAtPeriodEnd),
      applied: false,
    };
  }

  const newState = await applyStripeSubscription(
    userId,
    governing as unknown as Parameters<typeof applyStripeSubscription>[1],
  );
  return {
    subscriptionId: governing.id,
    stripeStatus: governing.status,
    cancelAtPeriodEnd,
    newState,
    applied: true,
  };
}
