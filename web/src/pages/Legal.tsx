import { useEffect } from "react";
import { Link } from "react-router-dom";
import { Logo } from "../components/Logo";

/**
 * Public legal pages: Impressum, Datenschutz (Privacy) and AGB (Terms).
 *
 * These are served bare (their own header and footer) and are reachable
 * whether or not the visitor is signed in. The operator details below are
 * the single source of truth for all three pages.
 *
 * NOTE FOR REVIEW: the Privacy policy and Terms are drafts tailored to how
 * the application actually processes data and bills. They should be reviewed
 * by a qualified Swiss/EU adviser before they are relied on in production,
 * in particular the international-transfer, retention, liability and refund
 * clauses.
 */

const OPERATOR = {
  legalName: "Jukilo by Lode Van de Velde",
  owner: "Lode Van de Velde",
  street: "Chlösterlistrasse 9",
  city: "6403 Küssnacht",
  country: "Switzerland",
  email: "lode@jukilo.com",
  uid: "CHE-341.247.781",
  commercialRegister: "CH-130.1.034.771-4",
};

const LAST_UPDATED = "9 December 2026";

/* ─────────────────────────── shared layout ─────────────────────────── */

function LegalLayout({ title, children }: { title: string; children: React.ReactNode }) {
  useEffect(() => {
    const prev = document.title;
    document.title = `${title} · Airdeck Log`;
    return () => { document.title = prev; };
  }, [title]);

  return (
    <div className="min-h-screen bg-slate-50 text-ink">
      <header className="sticky top-0 z-20 border-b border-slate-200/70 bg-white/80 shadow-sm backdrop-blur">
        <div className="mx-auto flex max-w-screen-md items-center justify-between px-4 py-3">
          <Link to="/" className="flex items-center gap-2.5">
            <Logo markClassName="h-8 w-8" textClassName="text-base" />
          </Link>
          <Link to="/" className="rounded-md px-3 py-1.5 text-sm font-medium text-slate-600 hover:bg-slate-100">
            ← Back to home
          </Link>
        </div>
      </header>

      <main className="mx-auto max-w-screen-md px-4 py-12">
        <h1 className="text-3xl font-bold tracking-tight sm:text-4xl">{title}</h1>
        <p className="mt-2 text-xs text-slate-500">Last updated: {LAST_UPDATED}</p>
        <div className="mt-6">{children}</div>
      </main>

      <LegalFooter />
    </div>
  );
}

function LegalFooter() {
  return (
    <footer className="border-t border-slate-200/60 bg-white py-10">
      <div className="mx-auto flex max-w-screen-md flex-col items-start justify-between gap-4 px-4 sm:flex-row sm:items-center">
        <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-sm text-slate-500">
          <Link to="/" className="hover:text-slate-700">Home</Link>
          <Link to="/impressum" className="hover:text-slate-700">Impressum</Link>
          <Link to="/privacy" className="hover:text-slate-700">Privacy</Link>
          <Link to="/terms" className="hover:text-slate-700">Terms</Link>
          <a href={`mailto:${OPERATOR.email}`} className="hover:text-slate-700">Contact</a>
        </div>
        <p className="text-xs text-slate-400">© 2026 {OPERATOR.legalName}, {OPERATOR.country}</p>
      </div>
    </footer>
  );
}

function H2({ children }: { children: React.ReactNode }) {
  return <h2 className="mt-10 text-xl font-semibold tracking-tight text-slate-900">{children}</h2>;
}
function P({ children }: { children: React.ReactNode }) {
  return <p className="mt-3 text-sm leading-relaxed text-slate-600">{children}</p>;
}
function UL({ children }: { children: React.ReactNode }) {
  return <ul className="mt-3 list-disc space-y-1.5 pl-5 text-sm leading-relaxed text-slate-600">{children}</ul>;
}

/* ───────────────────────────── Impressum ───────────────────────────── */

export function Impressum() {
  return (
    <LegalLayout title="Impressum">
      <P>Information in accordance with Swiss law on the operator of this website and service.</P>

      <H2>Operator</H2>
      <P>
        {OPERATOR.legalName}
        <br />
        Owner: {OPERATOR.owner}
        <br />
        {OPERATOR.street}
        <br />
        {OPERATOR.city}
        <br />
        {OPERATOR.country}
      </P>

      <H2>Contact</H2>
      <P>
        Email: <a href={`mailto:${OPERATOR.email}`} className="font-medium text-brand-700 hover:underline">{OPERATOR.email}</a>
      </P>

      <H2>Commercial register</H2>
      <P>
        Enterprise identification number (UID): {OPERATOR.uid}
        <br />
        Commercial register number: {OPERATOR.commercialRegister}
      </P>

      <H2>Responsibility for content</H2>
      <P>
        {OPERATOR.owner} is responsible for the content of this website. We take care to keep the
        information on this site accurate and up to date, but we give no warranty as to its
        completeness or accuracy.
      </P>

      <H2>Liability for links</H2>
      <P>
        This site may contain links to external websites operated by third parties. We have no
        influence over their content and accept no responsibility for it. The operator of a linked
        site is solely responsible for its content.
      </P>

      <H2>Copyright</H2>
      <P>
        The content and works on this site are protected by copyright. Reproduction, editing,
        distribution or any form of exploitation beyond what copyright law permits requires our
        written consent.
      </P>
    </LegalLayout>
  );
}

/* ──────────────────────────── Privacy ──────────────────────────────── */

export function Privacy() {
  return (
    <LegalLayout title="Privacy policy">
      <P>
        This policy explains what personal data Airdeck Log collects, why, and the rights you have.
        It is written to meet the Swiss Federal Act on Data Protection (nFADP/revFADP) and, for users
        in the European Union, the General Data Protection Regulation (GDPR).
      </P>

      <H2>1. Who is responsible</H2>
      <P>
        The controller for your personal data is {OPERATOR.legalName}, {OPERATOR.street},{" "}
        {OPERATOR.city}, {OPERATOR.country}. For any privacy question, contact{" "}
        <a href={`mailto:${OPERATOR.email}`} className="font-medium text-brand-700 hover:underline">{OPERATOR.email}</a>.
      </P>

      <H2>2. What data we process</H2>
      <UL>
        <li><strong>Account and identity:</strong> first and last name, date of birth, postal address, email address and, optionally, your pilot licence number. To keep the logbook tied to one person (EASA AMC1 FCL.050), your name and date of birth are locked once you log your first flight.</li>
        <li><strong>Logbook content:</strong> the flights and simulator sessions you record: dates, times, aerodromes, aircraft, roles, landings, remarks and the totals derived from them.</li>
        <li><strong>Sign-offs:</strong> where an instructor, examiner or other party signs an entry, their name, licence or certificate number, email address, the place of signing, the drawn signature image and the cryptographic signature tied to that entry. To make sign-offs verifiable and to deter forgery, we also record the signer&apos;s IP address, browser and device type (user agent), the approximate location derived from the IP address (country, region and city, as supplied by our hosting provider; no GPS), how the signature was confirmed (signing link, in person, or one-time code) and the time of signing. This evidence is sealed into the signature and kept with the logbook entry.</li>
        <li><strong>Change history:</strong> a tamper-evident, chained record of changes to entries, kept so the logbook can be verified.</li>
        <li><strong>Authentication and security:</strong> your password (stored only as a salted hash, never in clear text), two-factor (TOTP) settings, and session tokens.</li>
        <li><strong>Billing:</strong> your subscription status and a payment-provider customer reference. Card details are entered directly with our payment provider; we never see or store full card numbers.</li>
        <li><strong>Technical data:</strong> IP address, timestamps and basic request logs, used to operate and secure the service.</li>
      </UL>

      <H2>3. Why we process it, and on what legal basis</H2>
      <UL>
        <li><strong>To provide the logbook</strong> you signed up for, under our contract with you (GDPR Art. 6(1)(b)).</li>
        <li><strong>To keep a complete, verifiable record</strong> suitable for EASA Part-FCL (AMC1 FCL.050) requirements, under the contract and our and your legitimate interest in a compliant logbook (Art. 6(1)(b) and (f)).</li>
        <li><strong>To authenticate you and protect the service</strong> against misuse, our legitimate interest in security (Art. 6(1)(f)).</li>
        <li><strong>To make sign-offs verifiable</strong> (signing evidence such as IP address, device and approximate location of the signer), our and the logbook holder&apos;s legitimate interest in a tamper-evident, forgery-resistant record and in demonstrating its authenticity to aviation authorities (Art. 6(1)(f); Swiss FADP Art. 31).</li>
        <li><strong>To take payment and manage your subscription</strong>, under the contract (Art. 6(1)(b)).</li>
        <li><strong>To send account emails</strong> (verification, password reset, billing notices), under the contract.</li>
      </UL>

      <H2>4. Service providers we use</H2>
      <P>We use a small number of carefully chosen providers who process data on our behalf, only as needed to run the service:</P>
      <UL>
        <li><strong>Stripe</strong>: payment processing and subscription billing.</li>
        <li><strong>Vercel</strong>: application hosting and delivery.</li>
        <li><strong>A managed PostgreSQL database provider</strong>: secure storage of your account and logbook data.</li>
        <li><strong>An email delivery provider</strong>: sending account and billing emails.</li>
        <li><strong>Google Maps Platform (Places API)</strong>: when you type your address during registration, the characters you enter are sent to Google to suggest matching addresses.</li>
        <li><strong>adsbdb</strong>: when you enter an aircraft registration we do not yet hold, we may query a public aircraft database to pre-fill the aircraft type. No personal data is sent.</li>
      </UL>

      <H2>5. International transfers</H2>
      <P>
        Some of these providers process data outside Switzerland and the European Economic Area, including
        in the United States. Where that happens, the transfer is covered by appropriate safeguards, such
        as the European Commission&rsquo;s Standard Contractual Clauses together with the Swiss addendum, or an
        applicable adequacy decision. You can ask us for more detail on these safeguards.
      </P>

      <H2>6. How long we keep it</H2>
      <P>
        We keep your account and logbook data for as long as your account exists. Because a pilot logbook is
        a long-lived record, your entries remain available to you, in read-only form, even if your
        subscription lapses, and we do not delete entries on our own initiative. If you ask us to delete your
        account, we will do so, subject to any data we must retain for legal or accounting reasons. Signing
        evidence is kept for as long as the signed entry it belongs to, because it is part of that entry&apos;s
        audit record. Backups are rotated on a regular schedule.
      </P>

      <H2>7. Your rights</H2>
      <P>Under Swiss and, where applicable, EU law, you can:</P>
      <UL>
        <li>ask what data we hold about you and get a copy;</li>
        <li>have inaccurate data corrected;</li>
        <li>have your data deleted, where no legal obligation requires us to keep it;</li>
        <li>ask us to restrict or stop certain processing;</li>
        <li>receive your logbook data in a portable format, and export the full EASA Part-FCL logbook PDF at any time; and</li>
        <li>object to processing based on our legitimate interests.</li>
      </UL>
      <P>
        To exercise any of these, email{" "}
        <a href={`mailto:${OPERATOR.email}`} className="font-medium text-brand-700 hover:underline">{OPERATOR.email}</a>.
        You also have the right to complain to the Swiss Federal Data Protection and Information Commissioner
        (FDPIC) or, in the EU, your local supervisory authority.
      </P>

      <H2>8. Security</H2>
      <P>
        We protect your data with encryption in transit (TLS), salted password hashing, optional two-factor
        authentication, and cryptographic signing and chaining of entries so that any later change can be
        detected. No system is perfectly secure, but we take appropriate technical and organisational
        measures to keep your data safe.
      </P>

      <H2>9. Cookies and local storage</H2>
      <P>
        We use your browser&rsquo;s local storage to keep you signed in. We do not use advertising or
        cross-site tracking cookies. The Google Places feature used on the registration form may set its own
        cookies when it loads; see Google&rsquo;s privacy policy for details.
      </P>

      <H2>10. Changes to this policy</H2>
      <P>
        We may update this policy as the service evolves. The date at the top shows when it last changed, and
        we will tell you about material changes through the service or by email.
      </P>

      <H2>11. Contact</H2>
      <P>
        {OPERATOR.legalName}, {OPERATOR.street}, {OPERATOR.city}, {OPERATOR.country}.{" "}
        <a href={`mailto:${OPERATOR.email}`} className="font-medium text-brand-700 hover:underline">{OPERATOR.email}</a>.
      </P>
    </LegalLayout>
  );
}

/* ────────────────────────────── Terms ──────────────────────────────── */

export function Terms() {
  return (
    <LegalLayout title="Terms of service">
      <P>
        These terms govern your use of Airdeck Log, an electronic pilot logbook operated by{" "}
        {OPERATOR.legalName} (&ldquo;we&rdquo;, &ldquo;us&rdquo;). By creating an account you agree to them.
      </P>

      <H2>1. The service</H2>
      <P>
        Airdeck Log lets you keep a pilot logbook in the EASA Part-FCL layout, have entries signed off by an
        instructor or examiner, and produce the EASA Part-FCL logbook PDF. The service is a tool to help you keep your
        records. You remain responsible for the accuracy of your entries and for meeting your own regulatory
        record-keeping obligations.
      </P>

      <H2>2. Your account</H2>
      <UL>
        <li>You must give accurate registration details and keep your login credentials secure. We recommend enabling two-factor authentication.</li>
        <li>To keep the logbook tied to one person (EASA AMC1 FCL.050), your first name, last name and date of birth are permanently locked once you log your first flight. Your address and licence number stay editable.</li>
        <li>An account is for one individual pilot. You must confirm your email address before you can sign in.</li>
      </UL>

      <H2>3. Free trial, plans and billing</H2>
      <UL>
        <li>New accounts start with a <strong>14-day free trial</strong>. No payment method is needed to start.</li>
        <li>After the trial, add a payment method to keep logging new flights and generating exports. If you don&rsquo;t, your logbook becomes <strong>read-only</strong>: you can still see your entries and any PDF you already generated, but you cannot add new flights.</li>
        <li>Paid access costs <strong>CHF 5.99 per month</strong> or <strong>CHF 59 per year</strong>, as you choose. Prices include Swiss VAT where it applies.</li>
        <li>Payment is handled by our payment provider (Stripe). Subscriptions renew automatically for the same period until you cancel.</li>
        <li>You can cancel at any time from your profile. You keep access until the end of the period you have paid for, after which the logbook becomes read-only. We do not delete your entries, and you can export them at any time.</li>
        <li>We may change our prices for future billing periods; we will give you reasonable notice before a change takes effect.</li>
      </UL>

      <H2>4. Acceptable use</H2>
      <P>
        You agree not to misuse the service: no unlawful content, no attempts to break, overload or gain
        unauthorised access to the system, and no use of another person&rsquo;s account. Each account must
        reflect one real pilot.
      </P>

      <H2>5. Your data and records</H2>
      <P>
        Your logbook entries are yours. We process personal data as described in our{" "}
        <Link to="/privacy" className="font-medium text-brand-700 hover:underline">Privacy policy</Link>. You can
        export your full logbook as an EASA Part-FCL (FCL.050) PDF at any time, including after your subscription ends.
      </P>

      <H2>6. Availability</H2>
      <P>
        We work to keep the service available and reliable, but we do not guarantee uninterrupted or
        error-free operation. We may carry out maintenance and may change or improve features over time.
      </P>

      <H2>7. Liability</H2>
      <P>
        We provide the service with due care. To the extent permitted by Swiss law, we are not liable for
        indirect or consequential loss, or for loss arising from your failure to keep your own records as the
        regulations require of you. Nothing in these terms limits liability that cannot be limited by law,
        including liability for unlawful intent or gross negligence.
      </P>

      <H2>8. Changes to these terms</H2>
      <P>
        We may update these terms as the service develops. We will tell you about material changes, and the
        date at the top shows when they last changed. Continuing to use the service after a change means you
        accept the updated terms.
      </P>

      <H2>9. Termination</H2>
      <P>
        You may stop using the service and cancel your subscription at any time. We may suspend or close an
        account that seriously or repeatedly breaches these terms. On closure, you keep the right to export
        your data as described above.
      </P>

      <H2>10. Governing law and jurisdiction</H2>
      <P>
        These terms are governed by Swiss law. The place of jurisdiction is our registered seat in{" "}
        {OPERATOR.city}, Switzerland, unless mandatory consumer-protection law in your country of residence
        provides otherwise.
      </P>

      <H2>11. Contact</H2>
      <P>
        {OPERATOR.legalName}, {OPERATOR.street}, {OPERATOR.city}, {OPERATOR.country}.{" "}
        <a href={`mailto:${OPERATOR.email}`} className="font-medium text-brand-700 hover:underline">{OPERATOR.email}</a>.
      </P>
    </LegalLayout>
  );
}
