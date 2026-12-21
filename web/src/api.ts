/**
 * Thin client over the Airdeck Log API. The SPA and the API share an origin in
 * production, so paths are relative. The session token is kept in localStorage
 * and attached as a bearer on every request.
 */

import { Capacitor } from "@capacitor/core";
import { recordServerDate } from "./lib/clockSkew";

const TOKEN_KEY = "airdesk.token";

/**
 * On the web the SPA and API share an origin, so API paths stay relative. In the
 * native app the UI loads from a local origin, so calls must target the deployed
 * backend absolutely. VITE_API_ORIGIN overrides the default (e.g. for a staging
 * build); it is ignored on the web, where relative paths are always correct.
 */
const API_ORIGIN = Capacitor.isNativePlatform()
  ? ((import.meta.env.VITE_API_ORIGIN as string | undefined) ?? "https://log.airdeck.ch")
  : "";

export function getToken(): string | null {
  return localStorage.getItem(TOKEN_KEY);
}
export function setToken(token: string | null): void {
  if (token) localStorage.setItem(TOKEN_KEY, token);
  else localStorage.removeItem(TOKEN_KEY);
}

export class ApiError extends Error {
  status: number;
  /** Machine-readable code from the server's first issue (e.g. "OVERLAP"), when present. */
  code?: string;
  /** The parsed error body, for callers that need structured detail. */
  body?: unknown;
  constructor(status: number, message: string, opts: { code?: string; body?: unknown } = {}) {
    super(message);
    this.status = status;
    this.code = opts.code;
    this.body = opts.body;
  }
}

// Called when an authenticated request is rejected because the session token is
// missing/expired (401), so the app can clear the session and return to login.
let onUnauthorized: (() => void) | null = null;
export function setUnauthorizedHandler(fn: (() => void) | null): void {
  onUnauthorized = fn;
}

/**
 * Admin step-up. Admin endpoints need a fresh authenticator code (X-MFA-Code);
 * after one is accepted the server returns a short-lived step-up token in the
 * X-Admin-Step-Up response header, kept here in memory only (never storage)
 * and sent with later admin requests until it expires.
 */
let adminStepUpToken: string | null = null;

function promptForAdminCode(message: string): string | null {
  if (typeof window === "undefined" || typeof window.prompt !== "function") return null;
  const code = window.prompt(message);
  const clean = code?.replace(/\D/g, "") ?? "";
  return clean.length === 6 ? clean : null;
}

async function request<T>(path: string, init: RequestInit = {}, attempt = 0): Promise<T> {
  const headers = new Headers(init.headers);
  headers.set("Content-Type", "application/json");
  const token = getToken();
  if (token) headers.set("Authorization", `Bearer ${token}`);
  const isAdmin = path.startsWith("/admin/") || path.startsWith("/audit/");
  // Send the step-up token whenever we hold one: the server checks it first, and
  // TOTP codes are single-use, so re-sending a code already spent would fail.
  if (isAdmin && adminStepUpToken) headers.set("X-Admin-Step-Up", adminStepUpToken);

  const startedAt = Date.now();
  const res = await fetch(`${API_ORIGIN}/api${path}`, { ...init, headers });
  recordServerDate(res.headers.get("date"), startedAt, Date.now());
  const text = await res.text();

  let body: { error?: string; code?: string; issues?: Array<{ message?: string; code?: string }>; overlap?: unknown } = {};
  if (text) {
    try {
      body = JSON.parse(text);
    } catch {
      // The body was not JSON. This usually means a platform error page rather
      // than one of our handlers (for example a 500 before the function ran).
      // Surface something the user can act on instead of a parse error.
      const message =
        res.status >= 500
          ? "The server had an error. The deployment may be missing its database connection or auth secrets."
          : `Unexpected response from the server (${res.status}).`;
      throw new ApiError(res.status, message);
    }
  }
  if (isAdmin) {
    const issued = res.headers.get("X-Admin-Step-Up");
    if (issued) adminStepUpToken = issued;
  }
  const extra = body as { stepUpRequired?: boolean; sessionToken?: unknown };
  if (isAdmin && res.status === 403 && extra.stepUpRequired && attempt < 2) {
    adminStepUpToken = null;
    const code = promptForAdminCode(
      `${body?.error ?? "Administrator step-up required."}\n\nEnter the 6-digit code from your authenticator app:`,
    );
    if (code) {
      const retryHeaders = new Headers(init.headers);
      retryHeaders.set("X-MFA-Code", code);
      return request<T>(path, { ...init, headers: retryHeaders }, attempt + 1);
    }
  }
  // The server re-issues the session when an action revoked the old one (MFA
  // or role change): adopt the new token so the user stays signed in.
  if (res.ok && typeof extra.sessionToken === "string" && extra.sessionToken) {
    setToken(extra.sessionToken);
  }
  if (!res.ok) {
    // A 401 on a request we sent a token with means the session is no longer
    // valid: drop it and let the app send the user back to sign in.
    if (res.status === 401 && token) onUnauthorized?.();
    const issue = body?.issues?.[0];
    const message = body?.error ?? issue?.message ?? `Request failed (${res.status})`;
    throw new ApiError(res.status, message, { code: issue?.code ?? body?.code, body });
  }
  return body as T;
}

export interface SessionUser {
  id: string;
  email: string | null;
  name: string;
  roles: string[];
}

export interface LoginResponse {
  token?: string;
  user?: SessionUser;
  mfaEnabled?: boolean;
  /** True when the account requires a second-factor code that was not supplied. */
  mfaRequired?: boolean;
}

export function login(email: string, password: string, code?: string): Promise<LoginResponse> {
  return request<LoginResponse>("/auth/login", {
    method: "POST",
    body: JSON.stringify({ email, password, ...(code ? { code } : {}) }),
  });
}

/**
 * Enrol this device for biometric sign-in. Requires an active session (the
 * bearer token is attached automatically); returns a long-lived device token.
 */
export function biometricEnroll(): Promise<{ refreshToken: string }> {
  return request<{ refreshToken: string }>("/auth/biometric-enroll", { method: "POST" });
}

/** Exchange a device token for a fresh session. Returns the usual login shape. */
export function biometricRefresh(refreshToken: string): Promise<LoginResponse> {
  return request<LoginResponse>("/auth/biometric-refresh", {
    method: "POST",
    body: JSON.stringify({ refreshToken }),
  });
}

export function register(input: {
  email: string;
  password: string;
  firstName: string;
  lastName: string;
  dateOfBirth: string;
  addressStreet: string;
  addressZip: string;
  addressCountry: string;
  licenseNumber?: string;
}): Promise<{ ok: boolean; message?: string }> {
  return request("/auth/register", { method: "POST", body: JSON.stringify(input) });
}

export function verifyEmail(token: string): Promise<{ emailVerified: boolean }> {
  return request("/auth/verify-email", { method: "POST", body: JSON.stringify({ token }) });
}

export function resendVerification(email: string): Promise<{ ok: boolean }> {
  return request("/auth/resend-verification", { method: "POST", body: JSON.stringify({ email }) });
}

export function requestPasswordReset(email: string): Promise<{ ok: boolean }> {
  return request("/auth/request-password-reset", { method: "POST", body: JSON.stringify({ email }) });
}

export function resetPassword(token: string, password: string): Promise<{ ok: boolean }> {
  return request("/auth/reset-password", { method: "POST", body: JSON.stringify({ token, password }) });
}

export interface AttributeDetails {
  // Legacy single-HESLO/HEC, kept for older entries.
  hesloLevel?: 1 | 2 | 3 | 4;
  hecLevel?: 1 | 2;
  hoistCycles?: number;
  lowVisibilityLandingType?: string;
  // Aeroplane / helicopter mountain landings.
  mountainLandingGear?: "SKI" | "WHEELS";
  mountainLandings?: number;
  mountainLandingsOfficial?: number;
  mountainLandingsAbove2000?: number;
  mountainLandingsAbove2700?: number;
  // Aeroplane manoeuvres.
  goArounds?: number;
  touchAndGo?: number;
  // Helicopter operations.
  hdfTakeoffs?: number;
  nvisMinutes?: number;
  heslo1Cycles?: number;
  heslo2Cycles?: number;
  heslo3Cycles?: number;
  heslo4Cycles?: number;
  hec1Cycles?: number;
  hec2Cycles?: number;
  hhoCycles?: number;
  // Sailplane / shared.
  aerobaticLevel?: "BASIC" | "ADVANCED";
  // Comments on checks.
  skillTestComment?: string;
  proficiencyCheckComment?: string;
  licenceProficiencyCheckComment?: string;
  languageProficiencyComment?: string;
  aocComment?: string;
  demoFlightComment?: string;
}

export interface EntryColumns {
  kind: string;
  date: string;
  departurePlace: string;
  arrivalPlace: string;
  departurePlaceName?: string;
  arrivalPlaceName?: string;
  departureTime: string;
  arrivalTime: string;
  singleEngine: number;
  multiEngine: number;
  multiPilot: number;
  total: number;
  dayLandings: number;
  nightLandings: number;
  night: number;
  ifr: number;
  dayNightPattern?: string;
  pic: number;
  coPilot: number;
  dual: number;
  instructor: number;
  isMultiFlight?: boolean;
  crewSize?: number;
  category?: string;
  operatingRole?: string;
  launchMethod?: string;
  balloonFlightType?: "FREE" | "TETHERED";
  inflations?: number;
  balloonGroupA?: number;
  balloonGroupB?: number;
  balloonGroupC?: number;
  balloonGroupD?: number;
  balloonGas?: number;
  flightTimeMinutes?: number;
  instructorPosition?: string;
  attributes?: string[];
  attributeDetails?: AttributeDetails;
  signatureRequired?: boolean;
  enteredInLocalTime?: boolean;
  timesLocal?: boolean;
  counters?: {
    ftcStart?: number;
    ftcEnd?: number;
    hobbsStart?: number;
    hobbsEnd?: number;
  };
  track?: {
    type: "LineString";
    coordinates: Array<[number, number] | [number, number, number]>;
  };
  fstd?: { deviceType: string; qualificationNumber: string; totalMinutes: number };
}

export interface EntryContent {
  pilotId: string;
  picName?: string;
  remarks?: string;
  operatingRole?: string;
  aircraft?: { makeModelVariant?: string; registration?: string; engineClass?: "SE" | "ME"; multiPilot?: boolean; category?: string; balloonGroup?: string };
  function?: { primary?: string; instructor?: number; tookControl?: boolean; timeInControl?: number };
  columns?: EntryColumns;
}

export interface EntryRow {
  id: string;
  locked: boolean;
  content: EntryContent;
  /** Present when the entry was created via the Import API. */
  import_source?: string | null;
  import_at?: string | null;
  /** True when the holder has voided this entry. Only present when includeVoided is requested. */
  voided?: boolean;
  voided_at?: string | null;
  /** Client-side offline-sync state. Never sent by the server; set by the local cache. */
  syncStatus?: "synced" | "pending" | "error";
}

export function listEntries(opts: { includeVoided?: boolean } = {}): Promise<{ entries: EntryRow[] }> {
  const qs = opts.includeVoided ? "?includeVoided=1" : "";
  return request(`/entries${qs}`, { method: "GET" });
}

export interface NewEntryRequest {
  timeZone?: "UTC" | "LOCAL";
  aircraft: {
    makeModelVariant: string;
    registration: string;
    engineClass: "SE" | "ME";
    multiPilot: boolean;
    category?: string;
    balloonGroup?: string;
  };
  legs: Array<{
    departurePlace: string;
    departureTime: string;
    arrivalPlace: string;
    arrivalTime: string;
    departurePlaceName?: string;
    arrivalPlaceName?: string;
  }>;
  picName: string;
  landings: { day: number; night: number };
  conditions: { night: number; ifr: number };
  function: { primary: string; instructor: number; instructorPosition?: string; tookControl?: boolean; timeInControl?: number };
  remarks: string;
  operatingRole?: string;
  launchMethod?: string;
  balloonFlightType?: "FREE" | "TETHERED";
  inflations?: number;
  flightTimeMinutes?: number;
  attributes?: string[];
  attributeDetails?: AttributeDetails;
}

export function createEntry(input: NewEntryRequest, clientId?: string): Promise<{ entryId: string }> {
  // When offline logging mints the entry id client-side, it is sent in the body so
  // the server upserts idempotently (a replayed create cannot duplicate the entry).
  const body = clientId ? { ...input, id: clientId } : input;
  return request("/entries", { method: "POST", body: JSON.stringify(body) });
}

export function amendEntry(id: string, input: NewEntryRequest & { reason?: string }): Promise<{ entryId: string }> {
  return request(`/entries/${id}`, { method: "PATCH", body: JSON.stringify(input) });
}

export function deleteEntry(id: string): Promise<{ deleted: boolean }> {
  return request(`/entries/${id}`, { method: "DELETE" });
}

export interface NewFstdRequest {
  deviceType: string; // aircraft model
  qualificationNumber: string; // EASA code
  qualification?: string; // FSTD type
  pilotFunction?: "TRAINEE" | "SFI_SFE";
  instruction?: string;
  date: string;
  totalMinutes: number;
  landings?: { day: number; night: number };
  remarks: string;
  attributes?: string[];
}

export function createFstd(input: NewFstdRequest): Promise<{ entryId: string }> {
  return request("/fstd", { method: "POST", body: JSON.stringify(input) });
}

export interface SimulatorRef {
  id: string;
  easaCode: string;
  serialNumber: string | null;
  aircraftType: string | null;
  qualification: string | null;
  location: string | null;
}

export function searchSimulators(q: string): Promise<{ simulators: SimulatorRef[] }> {
  return request(`/reference/simulators?q=${encodeURIComponent(q)}`, { method: "GET" });
}

export function addSimulator(input: {
  easaCode: string;
  aircraftType: string;
  qualification: string;
  serialNumber?: string;
}): Promise<{ id: string }> {
  return request("/reference/simulators", { method: "POST", body: JSON.stringify(input) });
}

export interface AircraftMatch {
  registration: string;
  model: string;
  icaoType?: string;
  category: string;
  engineType?: string;
  engineCount?: number;
  multiPilot?: boolean;
  /** Group A/B/C/D for balloons (envelope-volume band that bounds the rating). */
  balloonGroup?: string;
}

export function lookupAircraft(
  registration: string,
): Promise<{
  match: AircraftMatch | null;
  source: "db" | "external" | "none";
  subtype: string | null;
  allowedCategories?: string[];
}> {
  return request(`/reference/aircraft?registration=${encodeURIComponent(registration)}`, {
    method: "GET",
  });
}

export interface AirportRef {
  icao: string;
  name: string;
  country: string | null;
  latitude?: number | null;
  longitude?: number | null;
  /** IANA timezone derived from coords; null when unavailable. */
  timezone?: string | null;
}

/**
 * Resolve an exact ICAO to its coords (and metadata). Used by the Log-a-flight
 * form to decide whether a flight crosses civil twilight and the landings
 * field should split into day and night inputs. Returns null when the airport
 * isn't in our reference table.
 */
export async function findAirport(icao: string): Promise<AirportRef | null> {
  const normalized = icao.trim().toUpperCase();
  if (normalized.length !== 4) return null;
  const { airports } = await searchAirports(normalized);
  return airports.find((a) => a.icao === normalized) ?? null;
}

export function searchAirports(q: string): Promise<{ airports: AirportRef[] }> {
  return request(`/reference/airports?q=${encodeURIComponent(q)}`, { method: "GET" });
}

export interface Profile {
  id: string;
  email: string | null;
  name: string;
  firstName: string | null;
  lastName: string | null;
  dateOfBirth: string | null;
  address: string | null;
  addressStreet: string | null;
  addressZip: string | null;
  addressCountry: string | null;
  licenseNumber: string | null;
  instructorCertificate: string | null;
  examinerCertificate: string | null;
  paperSize: "A4" | "LETTER";
  roles: string[];
  mfaEnabled: boolean;
  mfaRequiredForLogin: boolean;
  /** True once any flight has been logged: name and DOB become read-only. */
  identityLocked: boolean;
  /** Subscription / trial state. Drives the in-app banner and the write gate. */
  subscription: Subscription | null;
}

export type SubscriptionState =
  | "trialing"
  | "active"
  | "past_due"
  | "cancelled"
  | "read_only";

export interface Subscription {
  state: SubscriptionState;
  trialStartedAt: string | null;
  trialEndsAt: string | null;
  subscriptionStartedAt: string | null;
  subscriptionPeriodEnd: string | null;
  trialMinutesRemaining: number | null;
}

export interface AdminUserRow {
  id: string;
  email: string | null;
  name: string;
  createdAt: string;
  emailVerified: boolean;
  mfaEnabled: boolean;
  roles: string[];
  subscription: Subscription;
  flightCount: number;
  lastFlightAt: string | null;
  lastLoginAt: string | null;
  licenseNumber?: string | null;
  instructorCertificate?: string | null;
  examinerCertificate?: string | null;
}

export function adminListUsers(mfaCode: string): Promise<{ users: AdminUserRow[] }> {
  return request("/admin/users", { method: "GET", headers: { "X-MFA-Code": mfaCode } });
}

/** Signer roles an admin grants after checking the certificate (audit-logged). */
export const SIGNER_ROLES = ["INSTRUCTOR", "EXAMINER", "ATO", "DTO", "HOT", "AIRPORT"] as const;

export function adminChangeSignerRole(
  mfaCode: string,
  input: { action: "grantRole" | "revokeRole"; userId: string; role: string; certificate?: string; reason?: string },
): Promise<{ userId: string; roles: string[] }> {
  return request("/admin/users", { method: "POST", headers: { "X-MFA-Code": mfaCode }, body: JSON.stringify(input) });
}

/**
 * Open Stripe Checkout. Returns the URL to redirect the browser to; the
 * SPA does the redirect itself so the back-button after cancellation
 * lands cleanly back on the SPA route the user came from.
 */
export function startCheckout(plan: "monthly" | "annual" = "monthly"): Promise<{ url: string }> {
  return request("/billing/checkout", { method: "POST", body: JSON.stringify({ plan }) });
}

/** Open the Stripe-hosted Customer Portal for self-serve management. */
export function openBillingPortal(): Promise<{ url: string }> {
  return request("/billing/portal", { method: "POST" });
}

export interface PublicPrices {
  /** Lower-case ISO 4217, e.g. "chf" or "eur". */
  currency: string;
  /** Display symbol, e.g. "CHF" or "€". */
  symbol: string;
  /** Major-unit amounts, e.g. 5.99 and 59. Null when not configured. */
  monthly: number | null;
  annual: number | null;
  /** Currencies offered for every cadence. */
  currencies: string[];
}

/**
 * Public shelf prices in the visitor's currency. No `currency` param is sent, so
 * the API picks it from the caller's country (euro across the EU/EEA, Swiss franc
 * otherwise) — matching what checkout will charge. No auth required.
 */
export function getPrices(): Promise<PublicPrices> {
  return request("/billing/prices");
}

/**
 * Reconcile the subscription state directly from Stripe, independent of the
 * webhook. Returns the state Stripe reports (null when the account has no
 * Stripe customer yet). Call refreshProfile() afterwards to pull the updated
 * snapshot into the UI.
 */
export function syncSubscription(): Promise<{ state: SubscriptionState | null; synced: boolean }> {
  return request("/billing/sync", { method: "POST" });
}

export function getProfile(): Promise<Profile> {
  return request("/account", { method: "GET" });
}

/**
 * Permanently close the signed-in account. The password is required again as a
 * confirmation. The server anonymises the account and cancels billing; the
 * caller then drops the local session and any on-device biometric enrolment.
 * Irreversible.
 */
export function deleteAccount(password: string): Promise<{ deleted: boolean }> {
  return request("/account/delete", { method: "POST", body: JSON.stringify({ password }) });
}

export function updateProfile(input: {
  firstName?: string;
  lastName?: string;
  dateOfBirth?: string;
  addressStreet?: string;
  addressZip?: string;
  addressCountry?: string;
  licenseNumber?: string;
  instructorCertificate?: string;
  examinerCertificate?: string;
  paperSize?: "A4" | "LETTER";
  mfaRequiredForLogin?: boolean;
  /** Current authenticator code; required to turn mfaRequiredForLogin off. */
  mfaCode?: string;
}): Promise<Profile> {
  return request("/account", { method: "PATCH", body: JSON.stringify(input) });
}

/**
 * Start (or restart) authenticator enrolment. Requires the current password;
 * replacing an already-active authenticator also requires a current code from
 * it. The existing authenticator keeps working until mfaActivate succeeds.
 */
export function mfaSetup(password: string, code?: string): Promise<{ secret: string; otpauthUri: string }> {
  return request("/auth/mfa/setup", {
    method: "POST",
    body: JSON.stringify({ password, ...(code ? { code } : {}) }),
  });
}

/** Confirm the new authenticator. Other devices are signed out; this session's token is refreshed. */
export function mfaActivate(code: string): Promise<{ mfaEnabled: boolean }> {
  return request("/auth/mfa/activate", { method: "POST", body: JSON.stringify({ code }) });
}

/** Sign out of every device and browser (revokes all sessions and biometric device tokens). */
export function logoutAll(): Promise<{ ok: boolean }> {
  return request("/auth/logout-all", { method: "POST" });
}

export interface EntrySignatureView {
  signerName: string;
  signerRole: string;
  signedAt: string;
  signatureImage: string | null;
  signerLicense: string | null;
  signedPlace: string | null;
  signerEmail?: string | null;
  versionNo?: number;
  /** SUPERSEDED: the entry was amended after this signature (it no longer applies). */
  status?: "CURRENT" | "SUPERSEDED";
  verificationMethod?: string | null;
  /** SIGNER_KEY: the signer's own key (account + MFA); PLATFORM: platform-attested, email-confirmed. */
  attestation?: "SIGNER_KEY" | "PLATFORM" | "LEGACY";
  signerVerified?: boolean | null;
  samePartySuspected?: boolean;
  evidence?: { ip: string | null; country: string | null; region: string | null; city: string | null };
  valid?: boolean;
}

export interface EntryDetail {
  current: { version_no: number; content: EntryContent; content_hash: string; locked: boolean } | null;
  history: Array<{
    version_no: number;
    content_hash: string;
    change_reason: string | null;
    created_at: string;
  }>;
  signatures: EntrySignatureView[];
  /** For a registered signer: the open request addressed to them for this entry. */
  pendingRequest?: { requestId: string; capacity: string } | null;
}

export function getEntry(id: string): Promise<EntryDetail> {
  return request(`/entries/${id}`, { method: "GET" });
}

/** Countersign as a registered signer (own key + MFA) under a request addressed to you. */
export function signEntry(
  id: string,
  body: { code: string; contentHash: string; requestId?: string; signatureImage: string; signedPlace: string },
): Promise<{ locked: boolean }> {
  return request(`/entries/${id}/sign`, { method: "POST", body: JSON.stringify(body) });
}

export interface SignoffRequestResult {
  requestId: string;
  /** In person only: a short-lived (15 min), single-use handle to open the signing page on this device. */
  handle?: string;
  expiresAt: string;
  inPerson: boolean;
  otpRequired?: boolean;
  emailed?: boolean;
  emailConfigured?: boolean;
  /** The email belongs to an admin-verified signer for the capacity. */
  signerVerified: boolean;
  entryCount: number;
}

export interface SignoffRequestInput {
  signerName: string;
  signerEmail: string;
  capacity: string;
  inPerson?: boolean;
}

export function requestSignoff(entryId: string, input: SignoffRequestInput): Promise<SignoffRequestResult> {
  return request(`/entries/${entryId}/request-signoff`, { method: "POST", body: JSON.stringify(input) });
}

/** Request one sign-off covering multiple entries (FOCA 2.4.2 bulk sign-off). */
export function requestSignoffBatch(input: SignoffRequestInput & { entryIds: string[] }): Promise<SignoffRequestResult> {
  return request(`/entries/batch/request-signoff`, { method: "POST", body: JSON.stringify(input) });
}

/** (Re-)send the sign-off email to the address stored on the request. The link is never shown to the holder. */
export function resendSignoffEmail(requestId: string): Promise<{ emailed: boolean; emailConfigured: boolean }> {
  return request(`/signoff-email`, { method: "POST", body: JSON.stringify({ requestId }) });
}

export interface PublicSignoffEntry {
  id: string;
  versionNo: number;
  /** Echoed back when signing: the server refuses if the entry changed since. */
  contentHash: string;
  content: EntryContent;
  locked: boolean;
  signed: boolean;
  /** The entry changed after the request was made; it can no longer be signed. */
  stale: boolean;
}

export interface PublicSignoff {
  capacity: string;
  signerName: string;
  holderName: string;
  inPerson: boolean;
  otpRequired: boolean;
  expiresAt: string;
  entries: PublicSignoffEntry[];
}

export function getSignoffPublic(token: string): Promise<PublicSignoff> {
  return request(`/signoff/${encodeURIComponent(token)}`, { method: "GET" });
}

/** In person with SIGNOFF_INPERSON_OTP: email a one-time code to the address on the request. */
export function sendSignoffCode(token: string, email: string): Promise<{ sent: boolean }> {
  return request(`/signoff/${encodeURIComponent(token)}`, { method: "POST", body: JSON.stringify({ action: "sendCode", email }) });
}

export function submitSignoffPublic(
  token: string,
  input: {
    signerName: string;
    signerLicense: string;
    signatureImage: string;
    signedPlace: string;
    entries: Array<{ entryId: string; contentHash: string }>;
    code?: string;
  },
): Promise<{ locked: boolean; entryIds: string[] }> {
  return request(`/signoff/${encodeURIComponent(token)}`, { method: "POST", body: JSON.stringify(input) });
}

export interface AdminStats {
  databaseSize: string;
  databaseSizeBytes: number;
  entries: number;
  users: number;
  aircraft: number;
  airports: number;
}

export function adminStats(): Promise<AdminStats> {
  return request("/admin/stats", { method: "GET" });
}

export function adminBootstrap(token: string): Promise<{ token: string; user: SessionUser }> {
  // Header only: the server never reads the bootstrap token from a URL or body.
  return request("/admin/bootstrap", { method: "POST", headers: { "X-Admin-Bootstrap": token } });
}

export function adminImportAirports(): Promise<{ imported: number; source: string }> {
  return request("/admin/import-airports", { method: "GET" });
}

export function adminImportAircraft(): Promise<{ imported: number; configured: boolean; message?: string; source?: string }> {
  return request("/admin/import-aircraft", { method: "POST" });
}

export function adminSeedIcaoTypes(): Promise<{ seeded: number }> {
  return request("/admin/seed-icao-types", { method: "POST" });
}

export function adminSeedAircraft(): Promise<{ seeded: number }> {
  return request("/admin/seed-aircraft", { method: "POST" });
}

export function adminSeedAircraftEurope(): Promise<{ seeded: number }> {
  return request("/admin/seed-aircraft-europe", { method: "POST" });
}

export function adminSeedSimulators(): Promise<{ seeded: number }> {
  return request("/admin/seed-simulators", { method: "POST" });
}

/** Recompute the tamper-evident audit-ledger hash chain (admin only). */
export interface AuditIssue {
  kind: string;
  detail: string;
  entryId?: string;
  seq?: number;
}

export interface AuditVerification {
  valid: boolean;
  records: number;
  head: { seq: number; recordHash: string; recordedAt: string } | null;
  brokenAtSeq?: number;
  reason?: string;
  errors: AuditIssue[];
  warnings: AuditIssue[];
  checked: { entries: number; versions: number; signatures: number; checkpoints: number };
  checkpoint: { seq: number; recordHash: string; signedAt: string; keyId: string } | null;
}

export function adminVerifyAudit(): Promise<AuditVerification> {
  return request("/audit/verify", { method: "GET" });
}

export function adminApplyBalloonGroups(csv: string): Promise<{ updated: number }> {
  return request("/admin/apply-balloon-groups", { method: "POST", body: JSON.stringify({ csv }) });
}

export type ImportTokenSourceTz = "UTC" | "LOCAL";
export type ImportTokenStoreTz = "UTC" | "LOCAL";
export type ImportTokenTmgFiling = "AEROPLANE" | "SAILPLANE";

export interface ImportToken {
  id: string;
  name: string;
  tokenPrefix: string;
  scope: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
  createdAt: string;
  /** When the token stops working (default one year after creation). */
  expiresAt: string;
  expired: boolean;
  sourceTimeZone: ImportTokenSourceTz;
  storeTimeZone: ImportTokenStoreTz;
  tmgCategory: ImportTokenTmgFiling;
}

export interface ImportTokenPrefsInput {
  sourceTimeZone?: ImportTokenSourceTz;
  storeTimeZone?: ImportTokenStoreTz;
  tmgCategory?: ImportTokenTmgFiling;
}

export function listImportTokens(): Promise<{ tokens: ImportToken[] }> {
  return request("/account/import-tokens", { method: "GET" });
}

export function createImportToken(
  name: string,
  prefs: ImportTokenPrefsInput = {},
  expiresInDays?: number,
): Promise<{ token: string; row: ImportToken }> {
  return request("/account/import-tokens", {
    method: "POST",
    body: JSON.stringify({ name, ...prefs, ...(expiresInDays ? { expiresInDays } : {}) }),
  });
}

export function updateImportToken(
  id: string,
  patch: ImportTokenPrefsInput & { name?: string },
): Promise<{ row: ImportToken }> {
  return request(`/account/import-tokens/${encodeURIComponent(id)}`, {
    method: "PATCH",
    body: JSON.stringify(patch),
  });
}

export function revokeImportToken(id: string): Promise<void> {
  return request(`/account/import-tokens/${encodeURIComponent(id)}`, { method: "DELETE" });
}

export interface CsvImportRow {
  line: number;
  externalId: string | null;
  date: string;
  route: string;
  aircraft: string;
  function: string;
  status: "ready" | "created" | "duplicate" | "error";
  totalMinutes: number | null;
  entryId?: string;
  issues?: Array<{ field: string; message: string }>;
  /** Informational notes (e.g. "aircraft will be added", "already in logbook"). */
  notes?: string[];
}

export type CsvDateFormat = "auto" | "YMD" | "DMY" | "MDY";
export type ImportSource = "default" | "capzlog" | "capzlog-pdf";

/** One positioned word from a PDF (pdf.js), sent to the capzlog-pdf importer. */
export interface CapzlogTextItem {
  str: string;
  x: number;
  y: number;
  w?: number;
  /** 1-based page number, so the server can tell report sections apart. */
  page?: number;
}
export type CapzlogReport = "airplane" | "helicopter" | "sailplane" | "balloon" | "simulator";

export interface CsvImportResult {
  committed: boolean;
  /** The concrete date order that was applied (default source, after detection). */
  dateFormat?: Exclude<CsvDateFormat, "auto">;
  /** The capzlog report that was read (capzlog source). */
  report?: CapzlogReport;
  summary: { total: number; ready: number; created: number; duplicates?: number; errors: number };
  rows: CsvImportRow[];
}

/**
 * Bulk-import a logbook CSV. With commit=false the server validates every row
 * and returns a per-row preview without writing anything; with commit=true it
 * writes the rows that validate.
 *
 * - source     "default" (Airdesk template) or "capzlog" (capzlog.aero export).
 * - reportType for capzlog, which report the file is (detected when omitted).
 * - timeZone   whether the file's times are UTC or local wall-clock.
 * - dateFormat how the date column is written ("auto" detects it; default source).
 * - selfName   the pilot's own name as it appears in the PIC column; matching
 *   rows are logged as "SELF". Pass null to disable the substitution.
 */
export function importLogbookCsv(
  csv: string,
  opts: {
    timeZone: "UTC" | "LOCAL";
    dateFormat: CsvDateFormat;
    selfName: string | null;
    commit: boolean;
    source?: ImportSource;
    reportType?: CapzlogReport;
  },
): Promise<CsvImportResult> {
  return request("/import/csv", {
    method: "POST",
    body: JSON.stringify({
      csv,
      source: opts.source ?? "default",
      ...(opts.reportType ? { reportType: opts.reportType } : {}),
      timeZone: opts.timeZone,
      dateFormat: opts.dateFormat,
      selfName: opts.selfName,
      commit: opts.commit,
    }),
  });
}

/** One extracted flight from a capzlog PDF: its category and raw cell strings
 * by column name (mirrors the server CapzlogPdfRow). Opaque to the client — it
 * is extracted by the server and sent back for import. */
export interface CapzlogPdfRow {
  category: "airplane" | "helicopter" | "sailplane" | "balloon" | "simulator";
  cells: Record<string, string>;
}

export interface CapzlogPdfExtract {
  report: "airplane" | "helicopter" | "sailplane" | "balloon" | "simulator" | "unknown";
  holder: string | null;
  rows: CapzlogPdfRow[];
  warnings: string[];
}

/**
 * Phase 1 of the capzlog PDF import: send the pdf.js text items; the server
 * extracts one flight row per flight (pure, no database writes). The browser
 * then imports those rows in batches so a large multi-page PDF stays within the
 * per-request row cap and the function time limit.
 */
export function extractCapzlogPdf(items: CapzlogTextItem[]): Promise<CapzlogPdfExtract> {
  return request("/import/csv", {
    method: "POST",
    body: JSON.stringify({ source: "capzlog-pdf", extractOnly: true, items }),
  });
}

/** Phase 2: import one batch of extracted flight rows (keep batches <= 200).
 * capzlog PDF times are Zulu (UTC), so the server reads them as UTC. */
export function importLogbookPdfRows(
  rows: CapzlogPdfRow[],
  opts: { selfName: string | null; commit: boolean },
): Promise<CsvImportResult> {
  return request("/import/csv", {
    method: "POST",
    body: JSON.stringify({
      source: "capzlog-pdf",
      rows,
      timeZone: "UTC",
      selfName: opts.selfName,
      commit: opts.commit,
    }),
  });
}

/** Optional narrowing for the export: explicit entry ids and/or a date range.
 * Any narrowed export is printed as an EXTRACT; `description` (the active
 * filter, in words) is printed on every page of it. */
export interface ExportFilter {
  ids?: string[];
  from?: string;
  to?: string;
  description?: string;
}

export async function exportLogbookPdf(filter?: ExportFilter): Promise<Blob> {
  const token = getToken();
  const headers: Record<string, string> = token ? { Authorization: `Bearer ${token}` } : {};
  const narrowed = Boolean(filter && ((filter.ids && filter.ids.length) || filter.from || filter.to));
  // A narrowed export POSTs the filter (the id list can be large); the full
  // export stays a plain GET.
  const res = narrowed
    ? await fetch(`${API_ORIGIN}/api/export/logbook`, {
        method: "POST",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify(filter),
      })
    : await fetch(`${API_ORIGIN}/api/export/logbook`, { headers });
  if (!res.ok) throw new ApiError(res.status, "Could not generate the export.");
  return res.blob();
}

/** Opening balance carried over from a previous logbook (append-only, versioned). */
export type OpeningCategory = "AEROPLANE" | "HELICOPTER" | "SAILPLANE" | "BALLOON" | "FSTD";
export interface OpeningTotalsRecord {
  id: string;
  category: OpeningCategory;
  version: number;
  totals: Record<string, number>;
  source: string;
  createdAt: string;
}
export function getOpeningTotals(): Promise<{
  current: OpeningTotalsRecord[];
  history: OpeningTotalsRecord[];
  fields: Record<OpeningCategory, string[]>;
}> {
  return request("/account/opening-totals", { method: "GET" });
}
export function addOpeningTotals(input: {
  category: OpeningCategory;
  totals: Record<string, number>;
  source: string;
}): Promise<{ record: OpeningTotalsRecord }> {
  return request("/account/opening-totals", { method: "POST", body: JSON.stringify(input) });
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => resolve((reader.result as string).split(",")[1] ?? "");
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

/**
 * Generate the logbook PDF and present it. On the web this downloads the file;
 * in the native app a download link does nothing, so we write the file to the
 * cache and open the iOS share sheet (Save to Files, open in Books, etc.).
 */
export async function presentLogbookPdf(filter?: ExportFilter): Promise<void> {
  const blob = await exportLogbookPdf(filter);
  const narrowed = Boolean(filter && ((filter.ids && filter.ids.length) || filter.from || filter.to));
  const filename = narrowed ? "logbook-extract.pdf" : "logbook.pdf";
  if (Capacitor.isNativePlatform()) {
    const base64 = await blobToBase64(blob);
    const { Filesystem, Directory } = await import("@capacitor/filesystem");
    const { Share } = await import("@capacitor/share");
    const written = await Filesystem.writeFile({ path: filename, data: base64, directory: Directory.Cache });
    await Share.share({ title: "Logbook PDF", url: written.uri });
    return;
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}
