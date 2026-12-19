/**
 * Stripe webhook event handling decision, kept apart from the HTTP handler so
 * it can be unit-tested with a stubbed reconcile.
 */

import { reconcileSubscriptionFromStripe } from "./reconcile.js";

/** Event types that trigger a reconcile of the event's customer. */
export const RECONCILE_EVENTS = new Set([
  "customer.subscription.created",
  "customer.subscription.updated",
  "customer.subscription.deleted",
  "customer.subscription.paused",
  "customer.subscription.resumed",
  "invoice.paid",
  "invoice.payment_failed",
  "invoice.payment_succeeded",
  "checkout.session.completed",
]);

/** Decide and perform the action for one event; returns the result label. */
export async function processEvent(
  type: string,
  customerId: string | null,
  userId: string | null,
  reconcile: typeof reconcileSubscriptionFromStripe = reconcileSubscriptionFromStripe,
): Promise<"applied" | "no_subscription" | "unresolved" | "ignored"> {
  if (!RECONCILE_EVENTS.has(type) || !customerId) return "ignored";
  if (!userId) return "unresolved";
  const r = await reconcile(userId, customerId);
  return r.applied ? "applied" : "no_subscription";
}

