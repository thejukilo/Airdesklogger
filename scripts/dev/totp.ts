/**
 * Print the current TOTP codes of the local dev accounts (from .dev/totp.json,
 * written by `npm run dev:setup`). DEVELOPMENT ONLY.
 *
 *   npm run dev:totp            print once
 *   npm run dev:totp -- --watch refresh every second
 */
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { totp } from "../../src/auth/totp.js";

const file = join(fileURLToPath(new URL("../..", import.meta.url)), ".dev", "totp.json");
if (!existsSync(file)) {
  console.error("No .dev/totp.json yet. Run `npm run dev:setup` first.");
  process.exit(1);
}
const secrets = JSON.parse(readFileSync(file, "utf8")) as Record<string, string>;

function print(): void {
  const left = 30 - (Math.floor(Date.now() / 1000) % 30);
  const lines = Object.entries(secrets).map(([email, s]) => `  ${email.padEnd(22)} ${totp(s)}`);
  return void console.log(`MFA codes (valid ${String(left).padStart(2)} s more; each code works once)\n${lines.join("\n")}`);
}

if (process.argv.includes("--watch")) {
  setInterval(() => {
    console.clear();
    print();
  }, 1000);
} else {
  print();
}
