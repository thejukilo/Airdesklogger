import type { VercelRequest, VercelResponse } from "@vercel/node";
import type Stripe from "stripe";
import { createHash } from "node:crypto";
import { requireUser, AuthError } from "../../src/http/auth.js";
import { getUserById } from "../../src/db/authRepository.js";
import { claimStripeCustomerId } from "../../src/db/subscriptionRepository.js";
import { getStripe, getStripeConfig, StripeNotConfiguredError } from "../../src/billing/stripe.js";
import { getPublicPrices, currencyForCountry } from "../../src/billing/prices.js";

/**
 * Open a Stripe Checkout Session for the signed-in pilot. Returns the URL
 * to redirect the browser to. The session is in `subscription` mode bound
 * to the single CHF 5.99/month price; Stripe creates the Customer record
 * on demand if we don't have one yet for this pilot, and pushes the
 * customer id back in the success webhook.
 *
 * The pilot is redirected back to /billing/success or /billing/cancelled
 * on the SPA depending on the outcome; the success page polls /api/account
 * a couple of times to pick up the new subscription_state once the
 * webhook lands.
 */
export default async function handler(req: VercelRequest, res: VercelResponse): Promise<void> {
  if (req.method !== "POST") {
    res.status(405).json({ error: "Use POST." });
    return;
  }
  try {
    const claims = await requireUser(req);
    const user = await getUserById(claims.sub);
    if (!user) {
      res.status(404).json({ error: "Account not found." });
      return;
    }
    const stripe = getStripe();
    const { priceId, priceIdAnnual } = getStripeConfig();

    // Pick the billing cadence. Defaults to the monthly price; uses the
    // yearly price only when the caller asks for "annual" and one is
    // configured, so an unconfigured annual price safely falls back.
    const body = (req.body ?? {}) as { plan?: string; currency?: string };
    const isAnnual = body.plan === "annual" && Boolean(priceIdAnnual);
    const selectedPrice = isAnnual && priceIdAnnual ? priceIdAnnual : priceId;

    // Charge in the visitor's currency when Stripe has it configured for this
    // price. The currency is keyed off the same per-currency amounts the
    // marketing page reads, so the charge always matches what was shown; it
    // falls back to the price's base currency (CHF) otherwise. An explicit
    // body.currency (from the app) wins over the IP-geolocated country.
    const prices = await getPublicPrices().catch(() => null);
    let currency: string | null = null;
    if (prices) {
      const cadence = isAnnual ? prices.annual : prices.monthly;
      const requested =
        typeof body.currency === "string"
          ? body.currency.toLowerCase()
          : currencyForCountry(prices, req.headers["x-vercel-ip-country"] as string | undefined);
      if (requested !== prices.monthly.baseCurrency && cadence && cadence.amounts[requested]) {
        currency = requested;
      }
    }

    // Re-use the existing Customer record when we have one, so renewals,
    // updates and the Customer Portal all attach to the same Stripe entity.
    //
    // Two concurrent checkouts (double click, two tabs) must not create two
    // customers: the create call carries an idempotency key derived from the
    // pilot id (and the params, which Stripe requires to match for a reused
    // key), so racing requests get the SAME customer back from Stripe; the id
    // is then stored only if none is stored yet, and a loser re-reads the
    // winner's id. If a different customer was created anyway (e.g. after the
    // 24 h key window), the orphan is deleted best-effort.
    let customerId = user.stripeCustomerId ?? null;
    if (!customerId) {
      const createParams: Stripe.CustomerCreateParams = {
        ...(user.email ? { email: user.email } : {}),
        name: user.name,
        metadata: { pilotId: user.id },
      };
      const paramsHash = createHash("sha256")
        .update(JSON.stringify([user.email ?? null, user.name]))
        .digest("hex")
        .slice(0, 16);
      const customer = await stripe.customers.create(createParams, {
        idempotencyKey: `airdesk-customer-${user.id}-${paramsHash}`,
      });
      customerId = await claimStripeCustomerId(user.id, customer.id);
      if (customerId !== customer.id) {
        await stripe.customers.del(customer.id).catch(() => {});
      }
    }

    const origin = (req.headers.origin as string | undefined) ?? `https://${req.headers.host ?? "log.airdeck.ch"}`;
    const params: Stripe.Checkout.SessionCreateParams = {
      mode: "subscription",
      customer: customerId,
      line_items: [{ price: selectedPrice, quantity: 1 }],
      success_url: `${origin}/billing/success?session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${origin}/billing/cancelled`,
      allow_promotion_codes: true,
      // payment_method_types is intentionally omitted so Stripe shows every
      // method enabled on the account (cards, TWINT if available, PayPal, ...).
      billing_address_collection: "auto",
      // Stripe Tax computes VAT from the customer's location: Swiss VAT, and EU
      // VAT via the Non-Union OSS registration. customer_update lets Checkout
      // persist the collected address on the Customer so tax is also calculated
      // correctly on automatic renewals. Prices must carry a tax_behavior
      // (inclusive) for this to succeed.
      automatic_tax: { enabled: true },
      customer_update: { address: "auto" },
      metadata: { pilotId: user.id },
      ...(currency ? { currency } : {}),
    };

    let session;
    try {
      session = await stripe.checkout.sessions.create(params);
    } catch (e) {
      // A returning customer can be locked to the currency of an earlier
      // invoice; rather than fail checkout, retry in the price's base currency.
      if (currency) {
        delete params.currency;
        session = await stripe.checkout.sessions.create(params);
      } else {
        throw e;
      }
    }

    res.status(200).json({ url: session.url });
  } catch (err) {
    if (err instanceof StripeNotConfiguredError) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    if (err instanceof AuthError) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    console.error("checkout failed", err);
    res.status(500).json({ error: "Could not open checkout." });
  }
}
