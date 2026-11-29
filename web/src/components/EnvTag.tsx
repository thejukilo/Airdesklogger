import { deployEnv } from "../lib/environment";

/**
 * A small red marker shown next to the logo on every non-production deployment,
 * so a staging / preview build is obvious at a glance without a full-screen
 * frame (which nudged the layout). Renders nothing in production — and in the
 * native app, which is always a production release.
 */
export function EnvTag() {
  const env = deployEnv();
  if (env === "production") return null;
  const label = env === "development" ? ".local" : ".staging";
  return (
    <span
      className="select-none font-mono text-sm font-semibold text-red-600"
      title="Non-production environment — test data, not the live logbook"
    >
      {label}
    </span>
  );
}
