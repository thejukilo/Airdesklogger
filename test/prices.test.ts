import { describe, it, expect } from "vitest";
import {
  offeredCurrencies,
  resolveCurrency,
  currencyForCountry,
  type PublicPrices,
} from "../src/billing/prices.js";

const chfOnly: PublicPrices = {
  monthly: { baseCurrency: "chf", amounts: { chf: 599 } },
  annual: { baseCurrency: "chf", amounts: { chf: 5900 } },
};

const withEur: PublicPrices = {
  monthly: { baseCurrency: "chf", amounts: { chf: 599, eur: 599 } },
  annual: { baseCurrency: "chf", amounts: { chf: 5900, eur: 5900 } },
};

describe("offeredCurrencies", () => {
  it("is just the base currency when no options are configured", () => {
    expect(offeredCurrencies(chfOnly)).toEqual(["chf"]);
  });

  it("includes a currency only when BOTH cadences have it", () => {
    const mixed: PublicPrices = {
      monthly: { baseCurrency: "chf", amounts: { chf: 599, eur: 599 } },
      annual: { baseCurrency: "chf", amounts: { chf: 5900 } }, // no eur
    };
    expect(offeredCurrencies(mixed)).toEqual(["chf"]);
    expect(offeredCurrencies(withEur).sort()).toEqual(["chf", "eur"]);
  });

  it("uses the monthly currencies when there is no annual cadence", () => {
    const monthlyOnly: PublicPrices = { monthly: withEur.monthly, annual: null };
    expect(offeredCurrencies(monthlyOnly).sort()).toEqual(["chf", "eur"]);
  });
});

describe("resolveCurrency", () => {
  it("returns the requested currency when offered", () => {
    expect(resolveCurrency(withEur, "eur")).toBe("eur");
    expect(resolveCurrency(withEur, "EUR")).toBe("eur");
  });

  it("falls back to the base currency when the request is unavailable", () => {
    expect(resolveCurrency(chfOnly, "eur")).toBe("chf");
    expect(resolveCurrency(withEur, "usd")).toBe("chf");
    expect(resolveCurrency(withEur, null)).toBe("chf");
  });
});

describe("currencyForCountry", () => {
  it("charges euro to EU/EEA visitors once euro is configured", () => {
    expect(currencyForCountry(withEur, "DE")).toBe("eur");
    expect(currencyForCountry(withEur, "fr")).toBe("eur");
    expect(currencyForCountry(withEur, "IE")).toBe("eur");
  });

  it("keeps francs for Switzerland and Liechtenstein", () => {
    expect(currencyForCountry(withEur, "CH")).toBe("chf");
    expect(currencyForCountry(withEur, "LI")).toBe("chf");
  });

  it("keeps the base currency for the rest of the world", () => {
    expect(currencyForCountry(withEur, "US")).toBe("chf");
    expect(currencyForCountry(withEur, "GB")).toBe("chf");
    expect(currencyForCountry(withEur, null)).toBe("chf");
  });

  it("never returns euro until it is configured in Stripe", () => {
    expect(currencyForCountry(chfOnly, "DE")).toBe("chf");
  });
});
