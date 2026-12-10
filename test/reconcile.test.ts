/**
 * Reconcile decision logic. The pure parts (which subscription governs, and how
 * a Stripe status maps to our state) run everywhere; the DB backstop is an
 * integration test guarded on a configured database (DATABASE_URL or PGHOST),
 * matching the other *.integration-style tests in this suite.
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { pickGoverningSubscription } from "../src/billing/reconcile.js";
import {
  stripeStatusToState,
  expireEndedCancellations,
  findEndedCancellations,
} from "../src/db/subscriptionRepository.js";

describe("pickGoverningSubscription", () => {
  it("prefers a live subscription over a cancelled one regardless of list order", () => {
    const subs = [
      { id: "canceled_old", status: "canceled" },
      { id: "active_now", status: "active" },
    ];
    expect(pickGoverningSubscription(subs)?.id).toBe("active_now");
  });

  it("falls back to the most recent when none are live (Stripe lists newest first)", () => {
    const subs = [
      { id: "canceled_new", status: "canceled" },
      { id: "canceled_old", status: "canceled" },
    ];
    expect(pickGoverningSubscription(subs)?.id).toBe("canceled_new");
  });

  it("returns null for a customer with no subscriptions", () => {
    expect(pickGoverningSubscription([])).toBeNull();
  });

  it("treats past_due, unpaid and incomplete as governing over a cancelled one", () => {
    for (const status of ["past_due", "unpaid", "incomplete"]) {
      const subs = [{ id: "cx", status: "canceled" }, { id: "live", status }];
      expect(pickGoverningSubscription(subs)?.id).toBe("live");
    }
  });
});

describe("stripeStatusToState — revocation and retention cases the sweep relies on", () => {
  it("canceled resolves to read_only (access revoked)", () => {
    expect(stripeStatusToState("canceled", false)).toBe("read_only");
  });

  it("incomplete_expired resolves to read_only", () => {
    expect(stripeStatusToState("incomplete_expired", false)).toBe("read_only");
  });

  it("active with cancel_at_period_end stays cancelled (keeps access until period end)", () => {
    expect(stripeStatusToState("active", true)).toBe("cancelled");
  });

  it("active without cancel stays active", () => {
    expect(stripeStatusToState("active", false)).toBe("active");
  });

  it("past_due keeps write access via past_due", () => {
    expect(stripeStatusToState("past_due", false)).toBe("past_due");
  });
});

const hasDb = Boolean(process.env.DATABASE_URL || process.env.PGHOST);

(hasDb ? describe : describe.skip)("expireEndedCancellations (DB backstop)", () => {
  let migrate: typeof import("../src/db/migrate.js").migrate;
  let createPilot: typeof import("../src/db/repository.js").createPilot;
  let getSubscription: typeof import("../src/db/subscriptionRepository.js").getSubscription;
  let getPool: typeof import("../src/db/pool.js").getPool;
  let closePool: typeof import("../src/db/pool.js").closePool;

  beforeAll(async () => {
    ({ migrate } = await import("../src/db/migrate.js"));
    ({ createPilot } = await import("../src/db/repository.js"));
    ({ getSubscription } = await import("../src/db/subscriptionRepository.js"));
    ({ getPool, closePool } = await import("../src/db/pool.js"));
    await migrate();
  });

  afterAll(async () => {
    await closePool();
  });

  it("flips a cancelled account whose period end has passed, leaves others alone", async () => {
    const ended = await createPilot("Reconcile ended");
    const future = await createPilot("Reconcile future");
    const trialing = await createPilot("Reconcile trialing");

    // ended: cancelled, period end in the past -> should flip to read_only.
    await getPool().query(
      `UPDATE pilots
          SET subscription_state = 'cancelled',
              subscription_period_end = now() - interval '2 days'
        WHERE id = $1`,
      [ended],
    );
    // future: cancelled, period end still ahead -> should keep access.
    await getPool().query(
      `UPDATE pilots
          SET subscription_state = 'cancelled',
              subscription_period_end = now() + interval '5 days'
        WHERE id = $1`,
      [future],
    );
    // trialing: left as a brand-new trial -> the backstop must not touch it.

    const flipped = await expireEndedCancellations();
    expect(flipped.map((r) => r.id)).toContain(ended);
    expect(flipped.map((r) => r.id)).not.toContain(future);
    expect(flipped.map((r) => r.id)).not.toContain(trialing);

    expect((await getSubscription(ended))?.state).toBe("read_only");
    expect((await getSubscription(future))?.state).toBe("cancelled");
    expect((await getSubscription(trialing))?.state).toBe("trialing");

    // Idempotent: a second run finds nothing new for these rows.
    const second = await expireEndedCancellations();
    expect(second.map((r) => r.id)).not.toContain(ended);

    // Dry-run view never reports an already-flipped row either.
    const dry = await findEndedCancellations();
    expect(dry.map((r) => r.id)).not.toContain(ended);
  });
});
