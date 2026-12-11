import type { VercelRequest, VercelResponse } from "@vercel/node";
import {
  getPublicPrices,
  offeredCurrencies,
  resolveCurrency,
  currencyForCountry,
} from "../../src/billing/prices.js";
import { StripeNotConfiguredError } from "../../src/billing/stripe.js";

/**
 * Public subscription prices, in the requested currency.
 *
 * GET /api/billing/prices?currency=eur
 *   -> { currency, symbol, monthly, annual, currencies }
 *
 * Amounts are in major units (e.g. 5.99). The currency falls back to the price's
 * base currency (CHF) whenever the requested one is not configured in Stripe, so
 * callers can ask for "eur" freely and simply receive CHF until a euro price
 * exists. No authentication: these are the public shelf prices. The marketing
 * site reads this server-side; CORS is allowed for the airdeck.ch origins in
 * case it is ever read from the browser too.
 */
const SYMBOLS: Record<string, string> = { chf: "CHF", eur: "€", usd: "$", gbp: "£" };

const ALLOWED_ORIGINS = new Set([
  "https://airdeck.ch",
  "https://www.airdeck.ch",
  "https://airdeck.aero",
  "https://www.airdeck.aero",
]);

function major(minor: number): number {
  return Math.round(minor) / 100;
}

export default async function handler(req: VercelRequest, res: VercelResponse): Promise<void> {
  const origin = req.headers.origin as string | undefined;
  if (origin && ALLOWED_ORIGINS.has(origin)) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Vary", "Origin");
  }
  if (req.method === "OPTIONS") {
    res.status(204).end();
    return;
  }
  if (req.method !== "GET") {
    res.status(405).json({ error: "Use GET." });
    return;
  }

  try {
    const prices = await getPublicPrices();
    const requested = Array.isArray(req.query.currency) ? req.query.currency[0] : req.query.currency;
    // An explicit ?currency= is the same for every caller and cacheable per URL
    // on the CDN (the marketing site uses this). With no currency we pick one
    // from the visitor's country, so the response varies per visitor and must
    // not be shared by a public cache — the in-app SPA uses this path.
    const geoDetected = requested == null;
    const currency = geoDetected
      ? currencyForCountry(prices, req.headers["x-vercel-ip-country"] as string | undefined)
      : resolveCurrency(prices, requested);
    const monthly = prices.monthly.amounts[currency];
    const annual = prices.annual ? prices.annual.amounts[currency] ?? null : null;

    // Prices change rarely. The explicit-currency response is identical for
    // everyone, so let the CDN hold it and refresh in the background; the
    // geo-detected one differs per visitor, so keep it to the browser only.
    res.setHeader(
      "Cache-Control",
      geoDetected
        ? "private, max-age=300"
        : "public, max-age=300, s-maxage=900, stale-while-revalidate=86400",
    );
    res.status(200).json({
      currency,
      symbol: SYMBOLS[currency] ?? currency.toUpperCase(),
      monthly: typeof monthly === "number" ? major(monthly) : null,
      annual: typeof annual === "number" ? major(annual) : null,
      currencies: offeredCurrencies(prices),
    });
  } catch (err) {
    if (err instanceof StripeNotConfiguredError) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    res.status(500).json({ error: err instanceof Error ? err.message : "Could not load prices." });
  }
}
