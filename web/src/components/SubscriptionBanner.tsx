import { useState } from "react";
import { Capacitor } from "@capacitor/core";
import * as api from "../api";
import { useAuth } from "../auth";
import { usePrices, formatPrice } from "../lib/prices";

/**
 * Inline banner that surfaces the holder's subscription state across the SPA.
 * Mounted near the top of every authenticated page (right under the header,
 * above the page content) so the trial countdown and the post-trial nudge are
 * always visible. Hidden on `active` accounts so there's no noise when nothing
 * needs attention.
 *
 * Native app (App Store): Apple forbids selling a digital subscription through
 * any channel other than in-app purchase, and (outside the US storefront)
 * forbids buttons, links, or copy that steer the user to an external purchase
 * page. Airdeck subscribes through Stripe on the web, so on the native app we
 * never render the checkout CTA, never show a link, and never reference where
 * to subscribe; the banner only states the account's current status. A user who
 * subscribed on the web presses "Refresh status" on the Account page to pull
 * the active subscription onto the phone. The web keeps the full checkout flow
 * unchanged.
 */
const isNative = Capacitor.isNativePlatform();

function useCheckout() {
  const [busy, setBusy] = useState(false);
  return {
    busy,
    async go() {
      setBusy(true);
      try {
        const { url } = await api.startCheckout();
        window.location.href = url;
      } catch (err) {
        alert(err instanceof Error ? err.message : "Could not open checkout.");
        setBusy(false);
      }
    },
  };
}

function CTA({ label, short, color }: { label: string; short?: string; color: "amber" | "brand" | "rose" }) {
  const { busy, go } = useCheckout();
  const cls = {
    // Outlined in the banner's own tone: the banner is a notice, not the
    // screen's primary action (that stays "Log a flight").
    amber: "border-amber-600 text-amber-700 hover:bg-amber-100",
    brand: "border-ink text-ink hover:bg-paper-2",
    rose: "border-red-600 text-red-700 hover:bg-red-100",
  }[color];
  return (
    <button
      type="button"
      onClick={go}
      disabled={busy}
      className={`flex-none whitespace-nowrap rounded-md border bg-transparent px-3 py-1.5 text-xs font-semibold disabled:opacity-60 ${cls}`}
    >
      {busy ? "Opening…" : short ? (
        <>
          <span className="sm:hidden">{short}</span>
          <span className="hidden sm:inline">{label}</span>
        </>
      ) : label}
    </button>
  );
}

export function SubscriptionBanner() {
  const { profile } = useAuth();
  const prices = usePrices();
  const monthlyLabel = `Subscribe — ${formatPrice(prices.symbol, prices.monthly)} / mo`;
  const sub = profile?.subscription;
  if (!sub) return null;

  if (sub.state === "trialing") {
    const minutes = sub.trialMinutesRemaining ?? 0;
    if (minutes <= 0) return null; // expired but not yet cron-swept
    const hours = Math.floor(minutes / 60);
    const label =
      hours >= 48
        ? `${Math.ceil(hours / 24)} days left in your trial`
        : hours >= 1
        ? `${hours} hour${hours === 1 ? "" : "s"} left in your trial`
        : `${minutes} minute${minutes === 1 ? "" : "s"} left in your trial`;
    return (
      <div className="border-b border-amber-200 bg-amber-100">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-3 px-4 py-2 sm:flex-wrap sm:px-6 text-sm">
          <span className="min-w-0 text-amber-900">
            <span className="font-semibold">{label}.</span>{" "}
            <span className="hidden text-amber-800 sm:inline">
              {isNative ? "You have full access while your trial is active." : "Add a card to keep your logbook live after the trial ends."}
            </span>
          </span>
          {!isNative && <CTA label={monthlyLabel} short="Subscribe" color="amber" />}
        </div>
      </div>
    );
  }

  if (sub.state === "past_due") {
    return (
      <div className="border-b border-amber-200 bg-amber-100">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-3 px-4 py-2 sm:flex-wrap sm:px-6 text-sm">
          <span className="min-w-0 text-amber-900">
            <span className="font-semibold">Payment failed.</span>{" "}
            <span className="hidden text-amber-800 sm:inline">
              {isNative ? "There's a problem with your latest payment." : "Update your card to avoid losing access."}
            </span>
          </span>
          {!isNative && <CTA label="Update payment" color="amber" />}
        </div>
      </div>
    );
  }

  if (sub.state === "cancelled") {
    return (
      <div className="border-b border-rule bg-paper-2">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-3 px-4 py-2 sm:flex-wrap sm:px-6 text-sm">
          <span className="min-w-0 text-slate-700">
            <span className="font-semibold">Subscription cancelled.</span>{" "}
            <span className="hidden text-slate-500 sm:inline">
              {sub.subscriptionPeriodEnd
                ? `Access until ${sub.subscriptionPeriodEnd.slice(0, 10)}.`
                : "Read-only after this period ends."}
            </span>
          </span>
          {!isNative && <CTA label="Resume" color="brand" />}
        </div>
      </div>
    );
  }

  if (sub.state === "read_only") {
    return (
      <div className="border-b border-red-200 bg-red-100">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-3 px-4 py-2 sm:flex-wrap sm:px-6 text-sm">
          <span className="min-w-0 text-rose-900">
            <span className="font-semibold">Read-only mode.</span>{" "}
            <span className="hidden text-rose-800 sm:inline">
              {isNative
                ? "You can view your logbook, but logging and export need an active plan."
                : "Subscribe to log new flights and to export your logbook."}
            </span>
          </span>
          {!isNative && <CTA label={monthlyLabel} short="Subscribe" color="rose" />}
        </div>
      </div>
    );
  }

  return null; // active
}
