import type { VercelRequest, VercelResponse } from "@vercel/node";
import {
  findEndedCancellations,
  expireEndedCancellations,
  listSubscriptionsToReconcile,
  type SubscriptionState,
} from "../../src/db/subscriptionRepository.js";
import { reconcileSubscriptionFromStripe } from "../../src/billing/reconcile.js";
import { getStripe, StripeNotConfiguredError } from "../../src/billing/stripe.js";

/**
 * Daily safety-net reconcile. The webhook (api/billing/webhook.ts) is still the
 * canonical path for subscription lifecycle events, but a missed, delayed or
 * not-yet-configured webhook leaves a lapsed paid account writable until the
 * holder happens to press "Refresh status". The trial cron only expires trials.
 * This sweep catches everything else, in two independent passes:
 *
 *  1. DB backstop (no Stripe): any account stored as `cancelled` whose
 *     subscription_period_end has passed flips to read_only. Runs even when
 *     Stripe is unreachable or unconfigured (e.g. staging), so a scheduled
 *     cancellation's end date is always honoured.
 *
 *  2. Stripe reconcile: for every non-trial paid account with a Stripe
 *     customer, re-read the governing subscription from Stripe (the source of
 *     truth) and apply it, using the exact logic "Refresh status" uses. Catches
 *     lapsed, cancelled or failed subscriptions whose webhook never landed.
 *
 * Pass ?dryRun=1 to compute and report what each pass WOULD change without
 * writing anything. Safe to run by hand against live Stripe to verify the
 * sweep before letting it mutate, and the per-account summary shows the Stripe
 * status and resolved state for every current subscriber.
 *
 * Auth: CRON_SECRET bearer, same as expire-trials. Never touches trialing or
 * read_only rows.
 */
export default async function handler(req: VercelRequest, res: VercelResponse): Promise<void> {
  if (req.method !== "POST" && req.method !== "GET") {
    res.status(405).json({ error: "Use POST or GET." });
    return;
  }
  const secret = process.env.CRON_SECRET;
  // Vercel attaches Authorization: Bearer <CRON_SECRET> automatically for a
  // crons[] entry; a manual hit must carry the same header.
  if (secret) {
    const auth = req.headers.authorization;
    if (auth !== `Bearer ${secret}`) {
      res.status(401).json({ error: "Bad cron secret." });
      return;
    }
  }

  const dryRun = req.query.dryRun === "1" || req.query.dryRun === "true";

  try {
    // Pass 1: DB backstop. In live mode this commits before pass 2 runs, so the
    // rows it flips to read_only drop out of the reconcile candidates below.
    const backstop = dryRun ? await findEndedCancellations() : await expireEndedCancellations();

    // Pass 2: Stripe reconcile. Skip gracefully when Stripe is not configured
    // on this deployment so the backstop result is still returned.
    let stripeConfigured = true;
    try {
      getStripe();
    } catch (err) {
      if (err instanceof StripeNotConfiguredError) stripeConfigured = false;
      else throw err;
    }

    const reconciled: Array<{
      id: string;
      email: string | null;
      from: SubscriptionState;
      stripeStatus: string | null;
      to: SubscriptionState | null;
      changed: boolean;
      applied: boolean;
      error?: string;
    }> = [];

    if (stripeConfigured) {
      const candidates = await listSubscriptionsToReconcile();
      for (const c of candidates) {
        try {
          const r = await reconcileSubscriptionFromStripe(c.id, c.stripeCustomerId, { dryRun });
          reconciled.push({
            id: c.id,
            email: c.email,
            from: c.state,
            stripeStatus: r.stripeStatus,
            to: r.newState,
            changed: r.newState != null && r.newState !== c.state,
            applied: r.applied,
          });
        } catch (err) {
          // One customer's Stripe error must not abort the whole sweep.
          reconciled.push({
            id: c.id,
            email: c.email,
            from: c.state,
            stripeStatus: null,
            to: null,
            changed: false,
            applied: false,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }
    }

    res.status(200).json({
      ok: true,
      dryRun,
      ranAt: new Date().toISOString(),
      stripeConfigured,
      backstop: {
        count: backstop.length,
        accounts: backstop,
      },
      reconcile: {
        checked: reconciled.length,
        changed: reconciled.filter((r) => r.changed).length,
        errors: reconciled.filter((r) => r.error).length,
        accounts: reconciled,
      },
    });
  } catch (err) {
    res.status(500).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
  }
}
