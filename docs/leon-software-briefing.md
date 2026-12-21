# Leon Software Integration — Meeting Briefing

A working document for the meeting with Leon Software. It covers what the
integration surface is today, the exact shape of the data Leon would send, how
Airdeck resolves and stores it, and the honest gaps. Scope is the integration
only (not billing, accounts, or the wider product).

Reference documents in the repository:
- `docs/api-import-v1.md` — the full Import API v1 reference.
- `docs/openapi-import-v1.yaml` — the machine-readable OpenAPI spec.
- `docs/import-template.md` and `docs/import-template.csv` — the CSV import path.

## In one line

Airdeck is an EASA/FOCA digital pilot logbook. The integration surface is an
inbound, token-authenticated JSON Import API, where Leon pushes flights into a
pilot's logbook. Data comes out only as a FOCA-format PDF. There is currently no
JSON/CSV export and no outbound push or webhook, so integration today means Leon
writing into Airdeck, not Airdeck sending anything back.

## 1. The integration API (the main surface)

`POST /api/import/v1/entries` (base URL `https://log.airdeck.ch/api/import/v1`),
write-only and append-only, built for external school and ops systems.

- **Auth:** `Authorization: Bearer airdesk_pat_***`, a per-pilot personal access
  token with scope `entries:append`. The pilot is bound to the token, so a token
  can only append to its own owner's logbook, and the pilot id is never taken
  from the request body.
- **Modes:** single `{ externalId, entry }` or batch `{ entries: [ ... ] }`
  (max 200 per call).
- **Dry run:** `?dryRun=1` validates and returns a per-item status without
  writing anything. Useful for Leon to pre-flight a payload.
- **Idempotency:** `(token, externalId)` is the dedup key. A retry returns the
  original entry id with `status:"duplicate"` and `200`, never a second entry.
  Entry and mapping are written in one transaction, so concurrent retries
  resolve cleanly. If a pilot voids an entry and Leon re-pushes the corrected
  flight under the same `externalId`, Airdeck creates a fresh entry and forwards
  the mapping. This "safe to retry, never duplicates" behaviour is a guarantee,
  not a hope.
- **Status codes:** `201` created, `200` duplicate or validated, `422` invalid
  (with field-level issues), `207` for batches (per-item statuses), `401`
  bad/expired/revoked token, `403` wrong scope, `402` owner not allowed to write.
- **Token prefs** (set per token, to match Leon's conventions):
  `sourceTimeZone` (UTC or LOCAL, how Leon's times arrive), `storeTimeZone`
  (UTC or LOCAL), `tmgCategory` (file a TMG as AEROPLANE or SAILPLANE).
- **Token handling:** 256-bit secret, stored only as a SHA-256 hash, shown to
  the pilot once, TTL 1 to 730 days (default 365), revocable and listable from
  the account page (`/api/account/import-tokens`).
- **Rate limit:** 100 req/min and 5000 req/day per token (configurable per
  partner).

## 2. The payload (what Leon sends)

One flight equals one `entry` object. Times must be UTC at the API boundary (the
parser rejects non-UTC); if Leon's data is local, set the token's
`sourceTimeZone: LOCAL` and Airdeck converts. Durations are integer minutes.

```jsonc
{
  "aircraft": {
    "makeModelVariant": "C172S",
    "registration": "HB-XYZ",          // authoritative key, see section 3
    "engineClass": "SE",               // SE | ME   (resolved from reg; sent value overwritten)
    "multiPilot": false,               //           (resolved from reg)
    "category": "AEROPLANE",           // AEROPLANE | HELICOPTER | SAILPLANE | BALLOON
    "balloonGroup": "A"                // balloons only
  },
  "legs": [
    { "departurePlace": "LSZH", "departureTime": "2026-05-01T07:10:00Z",
      "arrivalPlace": "LSGG",   "arrivalTime":   "2026-05-01T08:05:00Z",
      "departurePlaceName": "Zurich", "arrivalPlaceName": "Geneva" }  // names optional
  ],
  "picName": "SELF",
  "landings":   { "day": 1, "night": 0 },
  "conditions": { "night": 0, "ifr": 55 },           // minutes
  "function": {
    "primary": "PIC",                  // PIC|PICUS|SPIC|CO_PILOT|CRUISE_RELIEF|DUAL|SAFETY_PILOT
    "instructor": 0,                   // minutes
    "instructorPosition": "PILOT_SEAT",// optional: PILOT_SEAT|JUMP_SEAT|SUPERVISING|EXAMINER
    "tookControl": false, "timeInControl": 0         // safety pilot
  },
  "remarks": "",
  "operatingRole": "PILOT_FLYING",     // optional: PILOT_FLYING | PILOT_MONITORING
  "launchMethod": "AEROTOW",           // sailplane: WINCH|AEROTOW|SELF_LAUNCH|BUNGEE|CAR_TOW
  "balloonFlightType": "FREE", "inflations": 1, "crewSize": 2,
  "flightTimeMinutes": 55,             // optional explicit override
  "attributes": ["..."], "attributeDetails": { },    // special ops: mountain landings, HESLO/HEC,
                                                      //   hoist, NVIS, aerobatics, checks, etc.
  "counters": { "hobbsStart": "1392:38", "hobbsEnd": "1393:33" },  // "hhh:mm" or integer minutes
  "track": { "type": "LineString", "coordinates": [[7.0,47.0]] }   // optional GeoJSON
}
```

Block and total time are computed server-side from the legs (cross-timezone
aware); Leon does not need to send totals.

## 3. Reference data (affects what Leon must send)

- **Aircraft:** `registration` is the authoritative key. Airdeck's aircraft
  reference database fills `engineClass`, `multiPilot`, and `category` from it;
  values Leon sends are accepted but overwritten. So the registration needs to
  exist or be resolvable in Airdeck, or those fields fall back to defaults (SE,
  single-pilot).
- **Airports:** ICAO codes resolve to airport name and time zone from the
  airports database. Use `ZZZZ` for off-airport sites.

Practical takeaway for Leon: send a clean `registration` and valid ICAO codes,
send times in a consistent zone (and tell us which via the token), and the rest
derives automatically.

## 4. What comes out, and the honest gaps

- **Export is PDF only:** the official EASA grid (AMC1 FCL.050), in FOCA
  submission format, complete logbook or a date/ID extract, with a sign-off and
  change-log appendix. There is no machine-readable export (no JSON, CSV, or XML
  out).
- **Inbound only, no callback:** Airdeck does not send status back, emit webhooks
  (for example on sign-off), or expose a read API for imported flights. If Leon
  wants any of that, it is new work.
- **No school-owned or locked entries:** imported flights land as normal entries
  the pilot owns and can amend or void.

Also inbound but not for Leon: self-service CSV import (with a downloadable
template) and a Capzlog PDF import for pilot migration.

## Open questions to settle with Leon

- Direction: is this inbound-only (Leon to Airdeck), or does Leon also expect
  Airdeck to send data back? The latter does not exist yet.
- Time zones: will Leon send UTC or local times, and is one token per pilot
  acceptable for their model?
- Aircraft and airport reference data: can Leon's registrations and ICAO codes
  be relied on to resolve, or do we need a reconciliation step?
- Volume: expected flights per day, to confirm the per-token rate limits fit.
