/**
 * Pure billing decision logic (fix/data B6/B7): Stripe status mapping, the
 * time-aware write gate, governing-subscription precedence and the webhook
 * event decision (reconcile from live Stripe state, unresolved customers).
 */

import { describe, it, expect, vi } from "vitest";
import {
  canWriteAt,
  stripeStatusToState,
  PAST_DUE_GRACE_DAYS,
} from "../src/db/subscriptionRepository.js";
import { pickGoverningSubscription } from "../src/billing/reconcile.js";
import { processEvent } from "../src/billing/webhookEvents.js";

const DAY = 86_400_000;
const now = new Date("2026-12-19T12:00:00Z");
const iso = (ms: number) => new Date(ms).toISOString();

describe("stripeStatusToState (B7)", () => {
  it("maps unpaid, incomplete and incomplete_expired to read_only", () => {
    for (const s of ["unpaid", "incomplete", "incomplete_expired", "canceled", "paused", "weird"]) {
      expect(stripeStatusToState(s, false)).toBe("read_only");
    }
  });
  it("keeps past_due as past_due and active as active/cancelled", () => {
    expect(stripeStatusToState("past_due", false)).toBe("past_due");
    expect(stripeStatusToState("active", false)).toBe("active");
    expect(stripeStatusToState("active", true)).toBe("cancelled");
  });
});

describe("canWriteAt (B7)", () => {
  const base = { trialEndsAt: null, subscriptionPeriodEnd: null };
  it("past_due may write only until period end + grace", () => {
    const end = now.getTime() - 3 * DAY;
    expect(canWriteAt({ ...base, state: "past_due", subscriptionPeriodEnd: iso(end) }, now)).toBe(true);
    const old = now.getTime() - (PAST_DUE_GRACE_DAYS + 1) * DAY;
    expect(canWriteAt({ ...base, state: "past_due", subscriptionPeriodEnd: iso(old) }, now)).toBe(false);
    expect(canWriteAt({ ...base, state: "past_due" }, now)).toBe(false);
  });
  it("read_only never writes; active always", () => {
    expect(canWriteAt({ ...base, state: "read_only" }, now)).toBe(false);
    expect(canWriteAt({ ...base, state: "active" }, now)).toBe(true);
  });
  it("trialing and cancelled stop at their end dates", () => {
    expect(canWriteAt({ ...base, state: "trialing", trialEndsAt: iso(now.getTime() + DAY) }, now)).toBe(true);
    expect(canWriteAt({ ...base, state: "trialing", trialEndsAt: iso(now.getTime() - DAY) }, now)).toBe(false);
    expect(canWriteAt({ ...base, state: "trialing" }, now)).toBe(true);
    expect(canWriteAt({ ...base, state: "cancelled", subscriptionPeriodEnd: iso(now.getTime() + DAY) }, now)).toBe(true);
    expect(canWriteAt({ ...base, state: "cancelled", subscriptionPeriodEnd: iso(now.getTime() - DAY) }, now)).toBe(false);
  });
});

describe("pickGoverningSubscription precedence (B6)", () => {
  it("a live active subscription beats a newer incomplete checkout attempt", () => {
    const subs = [
      { id: "new_incomplete", status: "incomplete" },
      { id: "old_active", status: "active" },
    ];
    expect(pickGoverningSubscription(subs)?.id).toBe("old_active");
  });
  it("past_due beats unpaid/incomplete; newest wins ties", () => {
    expect(pickGoverningSubscription([{ id: "u", status: "unpaid" }, { id: "p", status: "past_due" }])?.id).toBe("p");
    expect(pickGoverningSubscription([{ id: "a1", status: "active" }, { id: "a2", status: "active" }])?.id).toBe("a1");
  });
});

describe("webhook processEvent (B6)", () => {
  const applied = { subscriptionId: "sub", stripeStatus: "active", cancelAtPeriodEnd: false, newState: "active" as const, applied: true };

  it("reconciles from live Stripe state instead of applying the payload", async () => {
    const reconcile = vi.fn().mockResolvedValue(applied);
    expect(await processEvent("customer.subscription.updated", "cus_1", "user_1", reconcile)).toBe("applied");
    expect(reconcile).toHaveBeenCalledWith("user_1", "cus_1");
    expect(await processEvent("invoice.payment_failed", "cus_1", "user_1", reconcile)).toBe("applied");
  });

  it("marks an unknown customer unresolved, not applied", async () => {
    const reconcile = vi.fn();
    expect(await processEvent("customer.subscription.created", "cus_x", null, reconcile)).toBe("unresolved");
    expect(reconcile).not.toHaveBeenCalled();
  });

  it("ignores unrelated events and events without a customer", async () => {
    const reconcile = vi.fn();
    expect(await processEvent("charge.refunded", "cus_1", "user_1", reconcile)).toBe("ignored");
    expect(await processEvent("customer.subscription.updated", null, null, reconcile)).toBe("ignored");
  });

  it("reports no_subscription when Stripe has nothing to apply", async () => {
    const reconcile = vi.fn().mockResolvedValue({ ...applied, applied: false, newState: null, subscriptionId: null });
    expect(await processEvent("customer.subscription.deleted", "cus_1", "user_1", reconcile)).toBe("no_subscription");
  });
});
