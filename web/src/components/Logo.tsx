/**
 * Airdeck brand lockup.
 *
 * The mark is the "log" variant (the A with the stripe below it). On light
 * ground it is the black tile; on dark ground (the night header, lock screen)
 * it flips to the white tile with a black glyph, exactly as the brand kit's
 * airdeck-log-mark-white.svg and Manager's <BrandMark inverted />.
 *
 * Wordmark type is Archivo: ExtraBold (800) for "Airdeck", Regular (400) for
 * the ".log" suffix. Suffix grey is #5F636A on light, #A3A7AE on dark.
 */

export function AirdeckMark({ className = "h-8 w-8", inverted = false }: { className?: string; inverted?: boolean }) {
  const tile = inverted ? "#FFFFFF" : "#0A0A0A";
  const glyph = inverted ? "#0A0A0A" : "#FFFFFF";
  return (
    <svg viewBox="0 0 64 64" className={className} role="img" aria-label="Airdeck">
      <rect width="64" height="64" rx="18" fill={tile} />
      <path
        fill={glyph}
        fillRule="evenodd"
        d="M15 46L28 12H36L49 46H40.5L37.6 38H26.4L23.5 46ZM28.8 31.5H35.2L32 22.5Z"
      />
      <path d="M15 54H49" stroke={glyph} strokeWidth="4" strokeLinecap="round" fill="none" />
    </svg>
  );
}

export function Logo({
  tone = "light",
  suffix = "log",
  className = "",
  markClassName = "h-8 w-8",
  textClassName = "text-lg",
}: {
  tone?: "light" | "dark";
  suffix?: "log" | "manager";
  className?: string;
  markClassName?: string;
  textClassName?: string;
}) {
  return (
    <span className={`inline-flex items-center gap-2.5 ${className}`}>
      <AirdeckMark className={`${markClassName} shrink-0`} inverted={tone === "dark"} />
      <span
        className={`whitespace-nowrap font-archivo font-extrabold leading-none tracking-[-0.02em] ${textClassName} ${
          tone === "dark" ? "text-white" : "text-[#0A0A0A]"
        }`}
      >
        Airdeck
        <span className={`font-normal ${tone === "dark" ? "text-[#A3A7AE]" : "text-[#5F636A]"}`}>.{suffix}</span>
      </span>
    </span>
  );
}
