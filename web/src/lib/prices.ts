/**
 * Shared access to the public subscription prices in the visitor's currency.
 *
 * The amounts and currency come from the API (which reads Stripe and picks the
 * currency from the visitor's country), so every in-app price label matches what
 * checkout will actually charge. The result is cached for the page's lifetime and
 * de-duplicated across components, with a Swiss-franc fallback so labels render
 * immediately and never break if the fetch fails.
 */
import { useEffect, useState } from "react";
import * as api from "../api";

const FALLBACK: api.PublicPrices = {
  currency: "chf",
  symbol: "CHF",
  monthly: 5.99,
  annual: 59,
  currencies: ["chf"],
};

let cached: api.PublicPrices | null = null;
let inflight: Promise<api.PublicPrices> | null = null;

function load(): Promise<api.PublicPrices> {
  if (cached) return Promise.resolve(cached);
  if (!inflight) {
    inflight = api
      .getPrices()
      .then((p) => {
        cached = p;
        return p;
      })
      // Keep the fallback but don't cache it, so a later mount retries.
      .catch(() => FALLBACK)
      .finally(() => {
        inflight = null;
      });
  }
  return inflight;
}

/** Live prices for the current visitor, falling back to CHF until loaded. */
export function usePrices(): api.PublicPrices {
  const [prices, setPrices] = useState<api.PublicPrices>(cached ?? FALLBACK);
  useEffect(() => {
    let alive = true;
    void load().then((p) => {
      if (alive) setPrices(p);
    });
    return () => {
      alive = false;
    };
  }, []);
  return prices;
}

/**
 * Format an amount with its currency symbol. Glyph symbols hug the number
 * ("€5.99"); word-like codes take a space ("CHF 5.99"). Whole numbers show no
 * decimals ("CHF 59"), others two ("CHF 5.99"). Returns "" for a null amount.
 */
export function formatPrice(symbol: string, amount: number | null): string {
  if (amount == null) return "";
  const n = Number.isInteger(amount) ? String(amount) : amount.toFixed(2);
  const isGlyph = /^[^A-Za-z]/.test(symbol); // €, $, £ … vs CHF, USD …
  return isGlyph ? `${symbol}${n}` : `${symbol} ${n}`;
}
