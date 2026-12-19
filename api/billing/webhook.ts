import type { VercelRequest, VercelResponse } from "@vercel/node";
import type { Stripe as StripeNs } from "stripe";
import { getStripe, getStripeConfig, StripeNotConfiguredError } from "../../src/billing/stripe.js";
import {
  claimStripeEvent,
  findUserByStripeCustomer,
  markStripeEventProcessed,
} from "../../src/db/subscriptionRepository.js";
import { processEvent } from "../../src/billing/webhookEvents.js";

/**
 * Stripe webhook endpoint.
 *
 * Body parsing is disabled so we can hand the exact bytes to
 * Stripe.webhooks.constructEvent for signature verification - a parsed body
 * would have its key order and whitespace altered, breaking the signature.
 *
 * Stripe does not guarantee delivery order, so an event's payload is never
 * applied directly (an older "subscription.updated" arriving late, or an event
 * about a superseded subscription, would otherwise win). Instead, any event
 * about a customer's subscription or invoices is a trigger to RECONCILE that
 * customer from live Stripe state (reconcileSubscriptionFromStripe), the same
 * path the "Refresh status" button and the daily cron use.
 *
 * Every delivery is recorded in stripe_events. Results:
 *   applied         reconciled from Stripe
 *   no_subscription the customer has no subscriptions at all; nothing changed
 *   unresolved      the customer is not linked to any pilot (kept for
 *                   inspection / later retry; NOT silently "applied")
 *   ignored         an event type we don't act on, or no customer on it
 *   error           processing failed; 500 so Stripe retries
 * A redelivery of an event that ended as error/unresolved is processed again;
 * one that ended applied/ignored short-circuits to 200.
 */
export const config = {
  api: { bodyParser: false },
};

async function readRawBody(req: VercelRequest): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
  }
  return Buffer.concat(chunks);
}

export default async function handler(req: VercelRequest, res: VercelResponse): Promise<void> {
  if (req.method !== "POST") {
    res.status(405).json({ error: "Use POST." });
    return;
  }
  let cfg;
  try {
    cfg = getStripeConfig();
  } catch (err) {
    if (err instanceof StripeNotConfiguredError) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    throw err;
  }
  if (!cfg.webhookSecret) {
    res.status(503).json({ error: "STRIPE_WEBHOOK_SECRET is not configured." });
    return;
  }
  const sigHeader = req.headers["stripe-signature"];
  const signature = Array.isArray(sigHeader) ? sigHeader[0] : sigHeader;
  if (!signature) {
    res.status(400).json({ error: "Missing Stripe-Signature header." });
    return;
  }

  const raw = await readRawBody(req);
  const stripe = getStripe();
  let event: StripeNs.Event;
  try {
    event = stripe.webhooks.constructEvent(raw, signature, cfg.webhookSecret);
  } catch {
    res.status(400).json({ error: "Webhook signature verification failed." });
    return;
  }

  const customerId = customerIdOf(event);
  const userId = customerId ? await findUserByStripeCustomer(customerId) : null;
  // Idempotency: a redelivery of an event that already reached a final result
  // short-circuits; one that errored or was unresolved is processed again.
  const claim = await claimStripeEvent(event.id, event.type, userId, event as unknown);
  if (claim === "duplicate") {
    res.status(200).json({ duplicate: true });
    return;
  }

  try {
    const result = await processEvent(event.type, customerId, userId);
    await markStripeEventProcessed(event.id, result);
    res.status(200).json({ received: true, result });
  } catch (err) {
    await markStripeEventProcessed(event.id, "error");
    // Surface 5xx so Stripe retries; the row is now marked error and ops can
    // inspect stripe_events.payload to see what happened. The error detail is
    // logged, not returned.
    console.error("stripe webhook processing failed", event.id, err);
    res.status(500).json({ error: "Webhook processing failed." });
  }
}

/** The Stripe customer id carried on the event's object, if any. */
function customerIdOf(event: StripeNs.Event): string | null {
  const obj = event.data.object as unknown as { customer?: string | { id?: string } | null };
  const c = obj?.customer;
  if (typeof c === "string") return c;
  return c?.id ?? null;
}
