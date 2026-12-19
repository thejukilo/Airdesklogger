import type { VercelRequest, VercelResponse } from "@vercel/node";
import { cronAuthorized } from "../../src/config.js";
import {
  findEndedCancellations,
  expireEndedCancellations,
  listSubscriptionsToReconcile,
  type SubscriptionState,
} from "../../src/db/subscriptionRepository.js";
import { reconcileSubscriptionFromStripe } from "../../src/billing/reconcile.js";
import { getStripe, StripeNotConfiguredError } from "../../src/billing/stripe.js";
import { verifyAndCheckpoint } from "../../src/db/audit.js";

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
  // Vercel attaches Authorization: Bearer <CRON_SECRET> for a crons[] entry.
  // Fails closed: with CRON_SECRET unset every call is refused (except under
  // the test runner). Compared in constant time.
  if (!cronAuthorized(req)) {
    res.status(401).json({ error: "Unauthorized." });
    return;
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
            from: c.state,
            stripeStatus: null,
            to: null,
            changed: false,
            applied: false,
            error: "Stripe reconcile failed (see server log).",
          });
          console.error(`reconcile ${c.id} failed:`, err);
        }
      }
    }

    // Pass 3: daily integrity check of the whole audit trail. When intact, a
    // signed checkpoint of the chain head is recorded, so later truncation or
    // rewriting of the ledger is detectable. Failures are logged loudly and
    // reported, but never block the billing passes above.
    let audit: { valid: boolean; checkpointSeq: number | null; problems: number } | { error: string };
    try {
      const v = dryRun ? null : await verifyAndCheckpoint("cron");
      audit = v
        ? { valid: v.valid, checkpointSeq: v.checkpoint?.seq ?? null, problems: v.errors.length }
        : { valid: true, checkpointSeq: null, problems: 0 };
      if (v && !v.valid) console.error("AUDIT TRAIL INTEGRITY CHECK FAILED", JSON.stringify(v).slice(0, 4000));
    } catch (err) {
      console.error("audit verification failed:", err);
      audit = { error: "Audit verification failed (see server log)." };
    }

    res.status(200).json({
      ok: true,
      dryRun,
      audit,
      ranAt: new Date().toISOString(),
      stripeConfigured,
      backstop: {
        count: backstop.length,
        // Account ids only: the response never carries personal data.
        accounts: backstop.map((b) => ({ id: b.id, subscriptionPeriodEnd: b.subscriptionPeriodEnd })),
      },
      reconcile: {
        checked: reconciled.length,
        changed: reconciled.filter((r) => r.changed).length,
        errors: reconciled.filter((r) => r.error).length,
        accounts: reconciled,
      },
    });
  } catch (err) {
    console.error("cron failed:", err);
    res.status(500).json({ ok: false, error: "Cron run failed." });
  }
}
