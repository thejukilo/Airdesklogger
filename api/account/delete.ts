import type { VercelRequest, VercelResponse } from "@vercel/node";
import { z } from "zod";
import { getUserById, deleteAccount } from "../../src/db/authRepository.js";
import { verifyPassword } from "../../src/auth/passwords.js";
import { requireUser, clientIp, sendAuthFailure } from "../../src/http/auth.js";
import { assertNotRateLimited, clearFailures, recordFailure, rlKey } from "../../src/auth/rateLimit.js";
import { getStripe, StripeNotConfiguredError } from "../../src/billing/stripe.js";

/**
 * Permanently close the signed-in account (App Store Guideline 5.1.1(v);
 * GDPR/Swiss-FADP erasure). The account is anonymised in place rather than
 * row-deleted - see deleteAccount() for why the append-only logbook ledger has
 * to survive. The password is required again as a confirmation even though the
 * session is already valid, because the action is destructive and irreversible.
 *
 * Billing is stopped before the Stripe ids are scrubbed, so a live subscription
 * can never outlive the account. A genuine Stripe error aborts the deletion
 * (nothing is changed yet) so the user can retry rather than be left with a
 * subscription that keeps charging a closed account.
 */
const Body = z.object({ password: z.string().min(1) });

/** A Stripe error that means the customer/subscription is already gone. */
function alreadyGone(err: unknown): boolean {
  const e = err as { code?: string; statusCode?: number } | null;
  return e?.code === "resource_missing" || e?.statusCode === 404;
}

export default async function handler(req: VercelRequest, res: VercelResponse): Promise<void> {
  if (req.method !== "POST") {
    res.status(405).json({ error: "Use POST." });
    return;
  }
  try {
    const claims = await requireUser(req);
    const user = await getUserById(claims.sub);
    if (!user || user.deletedAt) {
      res.status(404).json({ error: "Account not found." });
      return;
    }

    const parsed = Body.safeParse(typeof req.body === "string" ? JSON.parse(req.body) : req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "Your password is required to delete your account." });
      return;
    }

    // Re-authenticate (rate limited). 403 (not 401) on a wrong password so the
    // client's global "session expired" handler doesn't sign the user out mid-form.
    const ip = clientIp(req);
    const reauthKeys = [rlKey.account(user.id), rlKey.ip(ip)];
    await assertNotRateLimited("reauth", reauthKeys);
    if (!user.passwordHash || !(await verifyPassword(parsed.data.password, user.passwordHash))) {
      await recordFailure("reauth", reauthKeys);
      res.status(403).json({ error: "That password is incorrect." });
      return;
    }
    await clearFailures("reauth", [rlKey.account(user.id)]);

    // Stop billing first. Deleting the Stripe customer cancels its
    // subscriptions and removes the stored card; fall back to cancelling the
    // subscription when only its id is known. If billing is not configured on
    // this deployment there is nothing to cancel.
    try {
      const stripe = getStripe();
      if (user.stripeCustomerId) {
        await stripe.customers.del(user.stripeCustomerId);
      } else if (user.stripeSubscriptionId) {
        await stripe.subscriptions.cancel(user.stripeSubscriptionId);
      }
    } catch (err) {
      if (err instanceof StripeNotConfiguredError || alreadyGone(err)) {
        // Nothing to cancel (billing off here, or already removed on a retry).
      } else {
        console.error("account deletion: Stripe cancellation failed:", err);
        res.status(502).json({ error: "Could not cancel billing. Please try again in a moment." });
        return;
      }
    }

    // Anonymises the account and bumps token_version: every session and
    // biometric device token stops working immediately.
    await deleteAccount(user.id, ip !== undefined ? { ip } : {});
    res.status(200).json({ deleted: true });
  } catch (err) {
    if (sendAuthFailure(res, err)) return;
    console.error("account deletion failed:", err);
    if (!res.headersSent) res.status(500).json({ error: "Could not delete the account. Please try again." });
  }
}
