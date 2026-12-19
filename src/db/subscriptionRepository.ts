/**
 * Subscription / trial state.
 *
 * Single plan: CHF 5.99/month. New accounts start in `trialing` for 14 days,
 * after which a daily cron flips them to `read_only` unless they have
 * subscribed. Payment integration (Stripe / Datatrans) lands later; for now
 * the state machine only covers the free-trial side, which is enough to gate
 * writes and surface the countdown banner.
 *
 * States that allow writes (logging flights, signing off, accepting imports):
 * trialing (until trial end), active, cancelled (until period end), and
 * past_due only within a grace of PAST_DUE_GRACE_DAYS after the paid period
 * ended. Stripe's unpaid / incomplete / incomplete_expired map to read_only.
 * Read-only blocks every write but never blocks reads or voiding existing
 * entries; the holder can always clean up and view their own data.
 */

import { getPool } from "./pool.js";

export type SubscriptionState =
  | "trialing"
  | "active"
  | "past_due"
  | "cancelled"
  | "read_only";

export interface SubscriptionSnapshot {
  state: SubscriptionState;
  trialStartedAt: string | null;
  trialEndsAt: string | null;
  subscriptionStartedAt: string | null;
  subscriptionPeriodEnd: string | null;
  /** Convenience: minutes from now until the trial ends. Negative means past. Null when not trialing. */
  trialMinutesRemaining: number | null;
}

function snapshotFromRow(r: {
  subscription_state: string;
  trial_started_at: string | null;
  trial_ends_at: string | null;
  subscription_started_at: string | null;
  subscription_period_end: string | null;
}): SubscriptionSnapshot {
  const state = r.subscription_state as SubscriptionState;
  const trialEndsAt = r.trial_ends_at ? new Date(r.trial_ends_at).toISOString() : null;
  const minutes = trialEndsAt && state === "trialing"
    ? Math.round((new Date(trialEndsAt).getTime() - Date.now()) / 60000)
    : null;
  return {
    state,
    trialStartedAt: r.trial_started_at ? new Date(r.trial_started_at).toISOString() : null,
    trialEndsAt,
    subscriptionStartedAt: r.subscription_started_at ? new Date(r.subscription_started_at).toISOString() : null,
    subscriptionPeriodEnd: r.subscription_period_end ? new Date(r.subscription_period_end).toISOString() : null,
    trialMinutesRemaining: minutes,
  };
}

const COLS =
  "subscription_state, trial_started_at, trial_ends_at, subscription_started_at, subscription_period_end";

export async function getSubscription(userId: string): Promise<SubscriptionSnapshot | null> {
  const { rows } = await getPool().query(
    `SELECT ${COLS} FROM pilots WHERE id = $1`,
    [userId],
  );
  return rows[0] ? snapshotFromRow(rows[0]) : null;
}

/** Days of write access a past_due account keeps after its paid period ended. */
export const PAST_DUE_GRACE_DAYS = 14;
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * State-only capability check: whether a state can EVER allow writes. Kept for
 * callers that only have the state; the time-aware decision is
 * {@link canWriteAt}, which is what {@link userCanWrite} (and therefore
 * requireWriteCapability) uses.
 */
export function canWrite(state: SubscriptionState): boolean {
  return state === "trialing" || state === "active" || state === "past_due" || state === "cancelled";
}

/**
 * Time-aware write decision, the single place the rules live:
 *  - active: yes.
 *  - trialing: until trial_ends_at (no end date = grandfathered/legacy: yes);
 *    the daily cron flips an ended trial to read_only, this closes the gap.
 *  - cancelled (cancel at period end): until subscription_period_end; the
 *    reconcile cron flips it afterwards.
 *  - past_due: only until subscription_period_end + PAST_DUE_GRACE_DAYS. With
 *    no recorded period end there is no basis for a grace, so no.
 *  - read_only (incl. Stripe unpaid/incomplete/incomplete_expired/canceled): no.
 */
export function canWriteAt(
  s: Pick<SubscriptionSnapshot, "state" | "trialEndsAt" | "subscriptionPeriodEnd">,
  now: Date = new Date(),
): boolean {
  const t = now.getTime();
  const ts = (iso: string | null) => (iso ? new Date(iso).getTime() : null);
  switch (s.state) {
    case "active":
      return true;
    case "trialing": {
      const end = ts(s.trialEndsAt);
      return end === null || t < end;
    }
    case "cancelled": {
      const end = ts(s.subscriptionPeriodEnd);
      return end === null || t < end;
    }
    case "past_due": {
      const end = ts(s.subscriptionPeriodEnd);
      return end !== null && t < end + PAST_DUE_GRACE_DAYS * DAY_MS;
    }
    default:
      return false;
  }
}

export async function userCanWrite(userId: string): Promise<boolean> {
  const s = await getSubscription(userId);
  return s ? canWriteAt(s) : false;
}

/**
 * Daily cron: any trial whose trial_ends_at has passed and which hasn't moved
 * to active flips to read_only. Returns the count flipped so the cron handler
 * can log it. Idempotent - re-running on a day with nothing to expire is a
 * no-op.
 */
export async function expireFinishedTrials(): Promise<number> {
  const { rowCount } = await getPool().query(
    `UPDATE pilots
        SET subscription_state = 'read_only'
      WHERE subscription_state = 'trialing'
        AND trial_ends_at IS NOT NULL
        AND trial_ends_at < now()`,
  );
  return rowCount ?? 0;
}

/** One account the reconcile sweep looked at, for the cron's summary. */
export interface ReconcileRow {
  id: string;
  email: string | null;
  subscriptionPeriodEnd: string | null;
}

function reconcileRowFrom(r: {
  id: string;
  email: string | null;
  subscription_period_end: string | null;
}): ReconcileRow {
  return {
    id: r.id,
    email: r.email ?? null,
    subscriptionPeriodEnd: r.subscription_period_end
      ? new Date(r.subscription_period_end).toISOString()
      : null,
  };
}

/**
 * Dry-run view of the DB backstop below: the `cancelled` accounts whose period
 * end has passed and which {@link expireEndedCancellations} would flip, without
 * mutating anything. Lets the reconcile cron report what it would do.
 */
export async function findEndedCancellations(): Promise<ReconcileRow[]> {
  const { rows } = await getPool().query(
    `SELECT id, email, subscription_period_end
       FROM pilots
      WHERE subscription_state = 'cancelled'
        AND subscription_period_end IS NOT NULL
        AND subscription_period_end < now()
      ORDER BY subscription_period_end ASC`,
  );
  return rows.map(reconcileRowFrom);
}

/**
 * Pure-DB backstop for the reconcile cron (no Stripe call). A subscription
 * Stripe reports as scheduled to cancel at period end is stored as `cancelled`
 * with the end date in subscription_period_end; the holder keeps write access
 * until that date. Once it passes the account should be read_only, but nothing
 * flips it unless a customer.subscription.updated/deleted webhook arrives (the
 * Stripe status moves to `canceled`) or the holder presses "Refresh status".
 * This sweep closes that gap even when Stripe is unreachable or unconfigured:
 * any `cancelled` row whose period end is in the past becomes read_only.
 * Returns the rows it flipped so the cron can report them. Idempotent.
 */
export async function expireEndedCancellations(): Promise<ReconcileRow[]> {
  const { rows } = await getPool().query(
    `UPDATE pilots
        SET subscription_state = 'read_only'
      WHERE subscription_state = 'cancelled'
        AND subscription_period_end IS NOT NULL
        AND subscription_period_end < now()
      RETURNING id, email, subscription_period_end`,
  );
  return rows.map(reconcileRowFrom);
}

/** A paid account the Stripe reconcile sweep should re-check against Stripe. */
export interface ReconcileCandidate {
  id: string;
  email: string | null;
  state: SubscriptionState;
  stripeCustomerId: string;
}

/**
 * Candidates for the Stripe reconcile sweep: every account that currently holds
 * write access through a paid state (active, past_due or cancelled) and has a
 * Stripe customer. Trialing accounts are handled by {@link expireFinishedTrials}
 * and read_only accounts have nothing to revoke, so both are skipped. Returns
 * the customer id so the cron can ask Stripe for each one's authoritative
 * status.
 */
export async function listSubscriptionsToReconcile(): Promise<ReconcileCandidate[]> {
  const { rows } = await getPool().query(
    `SELECT id, email, subscription_state, stripe_customer_id
       FROM pilots
      WHERE stripe_customer_id IS NOT NULL
        AND subscription_state IN ('active', 'past_due', 'cancelled')
      ORDER BY email ASC NULLS LAST`,
  );
  return rows.map((r) => ({
    id: r.id,
    email: r.email ?? null,
    state: r.subscription_state as SubscriptionState,
    stripeCustomerId: r.stripe_customer_id,
  }));
}

/**
 * Admin overview row, one per pilot, joined with a count of flights and the
 * last activity. Sorted by signup date descending so new accounts are at the
 * top of the admin list.
 */
export interface AdminUserRow {
  id: string;
  email: string;
  name: string;
  createdAt: string;
  emailVerified: boolean;
  mfaEnabled: boolean;
  roles: string[];
  subscription: SubscriptionSnapshot;
  flightCount: number;
  lastFlightAt: string | null;
  lastLoginAt: string | null;
}

/**
 * Persist the Stripe customer/subscription identifiers on the holder row.
 * Called at the start of every checkout (customer id) and on the first
 * subscription.created webhook (subscription id + price id). Idempotent:
 * re-running with the same ids is a no-op.
 */
export async function setStripeIds(
  userId: string,
  ids: { customerId?: string | null; subscriptionId?: string | null; priceId?: string | null },
): Promise<void> {
  const sets: string[] = [];
  const args: unknown[] = [];
  if (ids.customerId !== undefined)     { args.push(ids.customerId);     sets.push(`stripe_customer_id = $${args.length}`); }
  if (ids.subscriptionId !== undefined) { args.push(ids.subscriptionId); sets.push(`stripe_subscription_id = $${args.length}`); }
  if (ids.priceId !== undefined)        { args.push(ids.priceId);        sets.push(`stripe_price_id = $${args.length}`); }
  if (sets.length === 0) return;
  args.push(userId);
  await getPool().query(
    `UPDATE pilots SET ${sets.join(", ")} WHERE id = $${args.length}`,
    args,
  );
}

/**
 * Store a newly created Stripe customer id on the holder row only if none is
 * stored yet (`WHERE stripe_customer_id IS NULL`), and return the id that is
 * stored afterwards. When two checkouts race, the first write wins and the
 * loser gets the winner's id back (re-read), so every caller attaches to the
 * same Stripe customer.
 */
export async function claimStripeCustomerId(userId: string, customerId: string): Promise<string> {
  const { rows } = await getPool().query(
    `UPDATE pilots SET stripe_customer_id = $2
      WHERE id = $1 AND stripe_customer_id IS NULL
      RETURNING stripe_customer_id`,
    [userId, customerId],
  );
  if (rows[0]) return rows[0].stripe_customer_id as string;
  const { rows: cur } = await getPool().query(
    `SELECT stripe_customer_id FROM pilots WHERE id = $1`,
    [userId],
  );
  const stored = cur[0]?.stripe_customer_id as string | null | undefined;
  if (!stored) throw new Error("Account not found while storing the Stripe customer.");
  return stored;
}

export async function findUserByStripeCustomer(customerId: string): Promise<string | null> {
  const { rows } = await getPool().query(
    `SELECT id FROM pilots WHERE stripe_customer_id = $1`,
    [customerId],
  );
  return rows[0]?.id ?? null;
}

/**
 * Translate a Stripe subscription's status into our subscription_state. The
 * Stripe lifecycle is richer than what we use; this picks the closest match.
 *
 * Only `past_due` (a renewal payment failed and Stripe is still retrying)
 * keeps a bounded write grace (see canWriteAt). `unpaid` (retries exhausted),
 * `incomplete` (the first payment never succeeded), `incomplete_expired`,
 * `canceled`, `paused` and anything unknown are read_only.
 */
export function stripeStatusToState(
  stripeStatus: string,
  cancelAtPeriodEnd: boolean,
): SubscriptionState {
  // 'trialing' on Stripe means "in their trial"; we keep our own 14-day trial
  // separate from Stripe's, so a Stripe 'trialing' coming back should never
  // happen in our flow. Treat it as 'active' just in case.
  if (stripeStatus === "active" || stripeStatus === "trialing") {
    return cancelAtPeriodEnd ? "cancelled" : "active";
  }
  if (stripeStatus === "past_due") return "past_due";
  return "read_only";
}

/**
 * Apply the consequences of a Stripe subscription event to the pilots row.
 * Stores period end so the SPA can render "access until <date>" on the
 * banner and the Account page; updates subscription_state via the helper
 * above. Returns the new state for the webhook handler to log.
 */
export async function applyStripeSubscription(
  userId: string,
  sub: {
    id: string;
    status: string;
    cancel_at_period_end: boolean;
    current_period_start: number | null;
    current_period_end: number | null;
    items: {
      data: Array<{
        price: { id: string };
        current_period_start?: number | null;
        current_period_end?: number | null;
      }>;
    };
  },
): Promise<SubscriptionState> {
  const state = stripeStatusToState(sub.status, Boolean(sub.cancel_at_period_end));
  // Stripe moved current_period_start/end off the subscription and onto each
  // subscription item in the 2025-03 "Basil" API version. Read the top-level
  // fields when they are present (2025-02 "acacia" and earlier) and fall back
  // to the first item, so the period end is captured whichever API version the
  // webhook endpoint is pinned to.
  const item = sub.items.data[0];
  const startEpoch = sub.current_period_start ?? item?.current_period_start ?? null;
  const endEpoch = sub.current_period_end ?? item?.current_period_end ?? null;
  const start = startEpoch ? new Date(startEpoch * 1000).toISOString() : null;
  const end = endEpoch ? new Date(endEpoch * 1000).toISOString() : null;
  const priceId = item?.price.id ?? null;
  await getPool().query(
    `UPDATE pilots
        SET subscription_state = $2,
            stripe_subscription_id = $3,
            stripe_price_id = COALESCE($4, stripe_price_id),
            subscription_started_at = COALESCE(subscription_started_at, $5::timestamptz),
            subscription_period_end = $6::timestamptz
      WHERE id = $1`,
    [userId, state, sub.id, priceId, start, end],
  );
  return state;
}

/** Final results that mean "done, a redelivery has nothing left to do". */
export const FINAL_STRIPE_EVENT_RESULTS = ["applied", "ignored"] as const;

/**
 * Record a Stripe event delivery and decide whether to process it. Returns
 * "new" on first delivery, "retry" when the event was seen before but did not
 * reach a final result (error / unresolved / never finished), and "duplicate"
 * when it was already applied or ignored. A retry refreshes the user_id in case
 * the customer has since been linked to a pilot.
 */
export async function claimStripeEvent(
  stripeEventId: string,
  type: string,
  userId: string | null,
  payload: unknown,
): Promise<"new" | "retry" | "duplicate"> {
  const { rowCount } = await getPool().query(
    `INSERT INTO stripe_events (stripe_event_id, type, user_id, payload)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (stripe_event_id) DO NOTHING`,
    [stripeEventId, type, userId, payload],
  );
  if ((rowCount ?? 0) > 0) return "new";
  const { rows } = await getPool().query(
    `UPDATE stripe_events
        SET user_id = COALESCE($2, user_id)
      WHERE stripe_event_id = $1
        AND (result IS NULL OR result <> ALL($3::text[]))
      RETURNING stripe_event_id`,
    [stripeEventId, userId, [...FINAL_STRIPE_EVENT_RESULTS]],
  );
  return rows.length > 0 ? "retry" : "duplicate";
}

/**
 * Idempotent recording of a Stripe event. Returns true on first delivery,
 * false on a duplicate (so the webhook handler can short-circuit a retry).
 */
export async function recordStripeEvent(
  stripeEventId: string,
  type: string,
  userId: string | null,
  payload: unknown,
): Promise<boolean> {
  try {
    await getPool().query(
      `INSERT INTO stripe_events (stripe_event_id, type, user_id, payload)
         VALUES ($1, $2, $3, $4)`,
      [stripeEventId, type, userId, payload],
    );
    return true;
  } catch (err) {
    // PK violation on duplicate. Anything else rethrows.
    if (err && typeof err === "object" && (err as { code?: string }).code === "23505") return false;
    throw err;
  }
}

export async function markStripeEventProcessed(stripeEventId: string, result: string): Promise<void> {
  await getPool().query(
    `UPDATE stripe_events SET processed_at = now(), result = $2 WHERE stripe_event_id = $1`,
    [stripeEventId, result],
  );
}

export async function listUsersForAdmin(): Promise<AdminUserRow[]> {
  const { rows } = await getPool().query(
    `SELECT
        p.id, p.email, p.name, p.created_at, p.email_verified, p.mfa_enabled, p.roles,
        p.subscription_state, p.trial_started_at, p.trial_ends_at,
        p.subscription_started_at, p.subscription_period_end,
        (SELECT count(*) FROM flight_entries fe WHERE fe.pilot_id = p.id AND fe.voided = false) AS flight_count,
        (SELECT max(v.content->'columns'->>'date') FROM flight_entry_versions v
           JOIN flight_entries fe ON fe.id = v.entry_id
          WHERE fe.pilot_id = p.id AND fe.voided = false) AS last_flight_at,
        (SELECT max(created_at) FROM account_events ae
          WHERE ae.user_id = p.id AND ae.event_type = 'LOGIN_SUCCESS') AS last_login_at
       FROM pilots p
      ORDER BY p.created_at DESC NULLS LAST`,
  );
  return rows.map((r) => ({
    id: r.id,
    email: r.email,
    name: r.name,
    createdAt: new Date(r.created_at).toISOString(),
    emailVerified: Boolean(r.email_verified),
    mfaEnabled: Boolean(r.mfa_enabled),
    roles: r.roles ?? [],
    subscription: snapshotFromRow(r),
    flightCount: Number(r.flight_count ?? 0),
    lastFlightAt: r.last_flight_at ?? null,
    lastLoginAt: r.last_login_at ? new Date(r.last_login_at).toISOString() : null,
  }));
}
