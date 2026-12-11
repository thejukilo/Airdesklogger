# Airdeck Log — App Store submission pack

Everything you copy-paste into App Store Connect (ASC) and Xcode for the
first release. Bundle ID `ch.airdeck.logger`, app name **Airdeck Log**,
seller **Jukilo by Lode Van de Velde**.

> Monetization model chosen: **companion app, no in-app purchase.** The app
> relies on Apple's multiplatform-services exception (Guideline 3.1.3(b)):
> the subscription is sold on the web (Stripe), and the native app never
> offers or references external purchasing. See "Review risk" at the bottom.

---

## 0. Two things that will fail review if skipped

1. **Comp the reviewer demo account to an ACTIVE plan.** `demo@jukilo.com`
   must have full logging + export access with some sample flights. If a
   reviewer logs in and hits the paywall with no in-app way to pay, that is
   an automatic Guideline 3.1.1 rejection. This is the single biggest risk.
2. **Deploy the anti-steering copy fix to production** before you build the
   IPA (the web bundle is baked into the app). It's committed and ready —
   just needs the promotion pushed to `log.airdeck.ch`.

---

## 1. App information (ASC → App Information)

| Field | Value |
|---|---|
| Name | `Airdeck Log` |
| Subtitle (≤30) | `EASA digital pilot logbook` |
| Primary category | Productivity |
| Secondary category | Utilities |
| Age rating | 4+ (answer "None" to every content question) |
| Primary language | English (U.K.) |
| Bundle ID | `ch.airdeck.logger` |
| Copyright | `© 2026 Jukilo by Lode Van de Velde` |

### URLs
| Field | Value |
|---|---|
| Privacy Policy URL | `https://log.airdeck.ch/privacy` |
| Support URL | `https://airdeck.ch/contact` |
| Marketing URL | `https://airdeck.ch/log` |

---

## 2. Store listing text (ASC → Version information)

### Promotional text (≤170)
```
Keep an audit-ready pilot logbook on iPhone and web. Log to the EASA FCL.050 standard, see your totals at a glance, and sync to your Airdeck account.
```

### Keywords (≤100, comma-separated, no spaces after commas)
```
pilot,logbook,flight log,EASA,FCL.050,aviation,flight hours,aircraft,logger,FOCA,pilots
```

### Description
```
Airdeck Log is a digital pilot logbook for EASA licence holders. Record every flight to the FCL.050 standard and keep a clean, audit-ready logbook on your iPhone and on the web — your records stay in sync through your Airdeck account.

Accepted by the Swiss Federal Office of Civil Aviation (FOCA) as a digital logbook format.

WHAT YOU CAN DO
• Log flights to the EASA FCL.050 standard: dates, routes, aircraft, times, function, landings, conditions and remarks
• See running totals — total flight time, landings and a per-flight breakdown — at a glance
• One account across iPhone and the web app at log.airdeck.ch
• Sign in quickly and securely with Face ID or Touch ID after your first login
• Import an existing logbook from CSV, and export your logbook whenever you need it
• Delete your account and all your data at any time, directly in the app

Airdeck Log is made for individual pilots who want a reliable, regulator-recognised logbook instead of spreadsheets.

Logging new flights and exporting require an active Airdeck plan; you can always view your existing logbook. Questions? info@airdeck.ch
```

### What's New (this version)
```
Initial release of Airdeck Log.
```

---

## 3. App Privacy (ASC → App Privacy questionnaire)

Answer **"Yes, we collect data."** None of it is used for tracking; all of
it is "App Functionality" and **linked to the user's identity**.

| Data type | Category | Linked? | Purpose | Tracking? |
|---|---|---|---|---|
| Email address | Contact Info | Yes | App Functionality | No |
| Name | Contact Info | Yes | App Functionality | No |
| Flight records / logbook entries | User Content → Other User Content | Yes | App Functionality | No |
| User ID (account id) | Identifiers | Yes | App Functionality | No |

- **Tracking:** No. The app shows no ads and does not share data with data
  brokers or across other companies' apps/sites.
- **Payment info:** do **not** list it — payment happens on the web via
  Stripe, the app never handles card data.
- **Diagnostics/crash data:** only list it if you later add a crash/analytics
  SDK. There is none today.

This matches the shipped `PrivacyInfo.xcprivacy` (NSPrivacyTracking = false).

---

## 4. Xcode / build-side checklist

Run from the **production** branch so the native app targets the prod API.

1. `npm run build:web` → then in `web/`: `npx cap sync ios` → `npx cap open ios`.
2. **Version/build:** set CFBundleShortVersionString = `1.0.0`, build = `1`.
   (Optional: bump `package.json` from `0.1.0` to `1.0.0` for consistency.)
3. **Info.plist** — add these two keys:
   ```xml
   <key>NSFaceIDUsageDescription</key>
   <string>Airdeck Log uses Face ID to unlock your logbook quickly and keep it private to you.</string>
   <key>ITSAppUsesNonExemptEncryption</key>
   <false/>
   ```
   - `NSFaceIDUsageDescription` is **mandatory** — without it the app crashes
     the first time it calls Face ID, which reviewers will hit.
   - `ITSAppUsesNonExemptEncryption = false` declares you only use standard
     HTTPS/crypto (exempt), so ASC stops asking export-compliance on every
     upload.
4. **Privacy manifest:** add `docs/appstore/PrivacyInfo.xcprivacy` to the
   `App` target (copy it into `ios/App/App/` and tick the App target under
   Target Membership). See the comments inside the file.
5. **App icon** 1024×1024 + launch screen present in the asset catalog
   (you already have these from dev builds — just confirm).
6. Product → Archive → distribution signing → upload via Organizer or
   Transporter.

---

## 5. Screenshots (ASC → Media)

- Required: **6.7" iPhone** (1290×2796), 3–10 shots.
- Good set: Dashboard with totals, the flight list, logging a flight,
  a flight detail, the Account/subscription screen.
- Generate from an iPhone 15/16 Pro Max simulator or a device. No iPad set
  needed unless the app's device family includes iPad.

---

## 6. App Review notes (ASC → paste verbatim into "Notes")

```
Airdeck Log is the iPhone companion to the Airdeck pilot-logbook service
(web app at https://log.airdeck.ch). It is a digital EASA/FCL.050 pilot
logbook, accepted by the Swiss Federal Office of Civil Aviation (FOCA) as a
digital logbook format.

DEMO ACCOUNT (full access, sample flights pre-loaded):
  Email:    demo@jukilo.com
  Password: <fill in before submitting — kept out of version control>

HOW TO TEST
1. Launch the app, choose "Log in", and enter the demo credentials above.
2. The Dashboard shows flight totals. Open the logbook to view flights, add
   a flight with the + action, and open Account to see subscription status.
3. Face ID is an optional convenience unlock offered after the first login;
   you can decline it and use email/password.

ABOUT THE SUBSCRIPTION (multiplatform service, Guideline 3.1.3(b))
Airdeck is a cross-platform service used on the web and on iPhone. Plans are
purchased and managed on the Airdeck website; the iPhone app does not sell
or offer subscriptions and contains no links or references to external
purchasing. Users who subscribe on the web simply sign in on the phone to
access their logbook. The demo account above is fully provisioned so you can
exercise all functionality.

ACCOUNT DELETION
In-app account + data deletion is under Account → Delete account.

CONTACT
info@airdeck.ch
```

> Update the demo credentials here if you rotate them, and re-confirm the
> account is on an active plan right before you hit Submit.

---

## 7. Review risk & how to respond

The companion-app model is legitimate but App Review applies 3.1.1 to small
apps inconsistently. If you get a rejection:

- **"Must use in-app purchase" (3.1.1):** reply citing the multiplatform
  exception 3.1.3(b) — point out the app sells nothing, references no
  external purchase, and the demo account proves full functionality. Many
  cross-platform SaaS apps are approved this way.
- If Apple holds firm, the fallback is adding StoreKit in-app purchase
  (bigger piece of work — we scoped it as the alternative). Don't do this
  pre-emptively; wait and see.
- Keep the app free (no price tier) in ASC — the plan is a service
  entitlement, not an app price.

---

## Status of prep (as of this pack)

- ✅ In-app account deletion exists (`/account/delete`).
- ✅ No third-party/social login → Sign in with Apple not required.
- ✅ Support & privacy URLs live (`/contact`, `/privacy`).
- ✅ Anti-steering copy fix committed to staging; prod promotion prepared
  and waiting for your go-ahead to push to `log.airdeck.ch`.
- ⬜ Comp `demo@jukilo.com` to an active plan with sample flights (you).
- ⬜ Set Info.plist keys + add privacy manifest in Xcode (you).
- ⬜ Screenshots (you).
```
