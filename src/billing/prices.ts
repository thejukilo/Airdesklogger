/**
 * Public subscription prices, read straight from Stripe.
 *
 * The marketing site (airdeck.ch/log) and the checkout endpoint both need the
 * price in the visitor's currency, and both must agree with what Stripe actually
 * charges. So Stripe is the single source of truth: we read the monthly and
 * annual Price objects together with their per-currency `currency_options` and
 * expose the amounts. A currency only appears here once it has been added to the
 * Price in the Stripe dashboard — which is exactly when checkout is able to
 * charge it — so the displayed price can never drift from the charged price.
 */
import { getStripe, getStripeConfig } from "./stripe.js";

export interface CadencePrice {
  /** The price's own (base) currency, lower-case ISO 4217, e.g. "chf". */
  baseCurrency: string;
  /** Minor-unit amount per currency, including the base, e.g. { chf: 599, eur: 599 }. */
  amounts: Record<string, number>;
}

export interface PublicPrices {
  monthly: CadencePrice;
  annual: CadencePrice | null;
}

/**
 * Countries whose visitors are shown and charged in euro. The eurozone plus the
 * rest of the EU/EEA (euro is the familiar default there even where it is not
 * the local currency). Switzerland and Liechtenstein use the Swiss franc, so
 * they are deliberately absent and fall back to the base currency (CHF).
 *
 * Mirrored in the marketing site (src/app/log/page.tsx) so what the page shows
 * matches what checkout charges; keep the two lists in step.
 */
export const EUR_COUNTRIES: ReadonlySet<string> = new Set([
  "AT", "BE", "BG", "HR", "CY", "CZ", "DK", "EE", "FI", "FR", "DE", "GR", "HU",
  "IE", "IT", "LV", "LT", "LU", "MT", "NL", "PL", "PT", "RO", "SK", "SI", "ES",
  "SE", "IS", "NO",
]);

/** Pick the currency for a visitor's country, limited to what Stripe offers. */
export function currencyForCountry(
  prices: PublicPrices,
  country: string | null | undefined,
): string {
  const cc = (country ?? "").toUpperCase();
  if (cc && EUR_COUNTRIES.has(cc) && offeredCurrencies(prices).includes("eur")) return "eur";
  return prices.monthly.baseCurrency;
}

let cache: { at: number; value: PublicPrices } | null = null;
const TTL_MS = 10 * 60 * 1000;

async function readCadence(priceId: string): Promise<CadencePrice> {
  const stripe = getStripe();
  const price = await stripe.prices.retrieve(priceId, { expand: ["currency_options"] });
  const baseCurrency = price.currency;
  const amounts: Record<string, number> = {};
  if (typeof price.unit_amount === "number") amounts[baseCurrency] = price.unit_amount;
  for (const [cur, opt] of Object.entries(price.currency_options ?? {})) {
    if (opt && typeof opt.unit_amount === "number") amounts[cur.toLowerCase()] = opt.unit_amount;
  }
  return { baseCurrency, amounts };
}

/** Read both cadences from Stripe, cached briefly so the marketing page and
 *  checkout don't hit Stripe on every request. */
export async function getPublicPrices(force = false): Promise<PublicPrices> {
  if (!force && cache && Date.now() - cache.at < TTL_MS) return cache.value;
  const { priceId, priceIdAnnual } = getStripeConfig();
  const monthly = await readCadence(priceId);
  const annual = priceIdAnnual ? await readCadence(priceIdAnnual) : null;
  const value: PublicPrices = { monthly, annual };
  cache = { at: Date.now(), value };
  return value;
}

/**
 * Currencies offered for every configured cadence, so the page never shows (say)
 * a euro monthly price beside a franc yearly one. Always includes the base
 * currency.
 */
export function offeredCurrencies(p: PublicPrices): string[] {
  const monthly = Object.keys(p.monthly.amounts);
  if (!p.annual) return monthly;
  const annual = new Set(Object.keys(p.annual.amounts));
  return monthly.filter((c) => annual.has(c));
}

/** Resolve a requested currency to one actually offered, else the base currency. */
export function resolveCurrency(p: PublicPrices, requested: string | null | undefined): string {
  const want = (requested ?? "").toLowerCase();
  if (want && offeredCurrencies(p).includes(want)) return want;
  return p.monthly.baseCurrency;
}
