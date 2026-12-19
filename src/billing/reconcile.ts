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
 * Precedence of Stripe statuses when a customer has several subscriptions
 * (e.g. an old active one plus a fresh, still-incomplete checkout attempt).
 * Lower rank wins. Anything not listed (canceled, incomplete_expired, paused)
 * only wins when nothing better exists.
 */
const STATUS_RANK: Record<string, number> = {
  active: 0,
  trialing: 0,
  past_due: 1,
  unpaid: 2,
  incomplete: 3,
};

/**
 * Pick the subscription that currently governs access for a customer: the one
 * with the best status by STATUS_RANK; ties (and the all-ended case) go to the
 * most recent (Stripe lists newest first). Independent of list order otherwise,
 * so an incomplete retry can never shadow a live paid subscription. Pure, so it
 * can be unit-tested without Stripe or a DB.
 */
export function pickGoverningSubscription<T extends { status: string }>(subs: T[]): T | null {
  let best: T | null = null;
  let bestRank = Infinity;
  for (const s of subs) {
    const rank = STATUS_RANK[s.status] ?? 100;
    if (best === null || rank < bestRank) {
      best = s;
      bestRank = rank;
    }
  }
  return best;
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
