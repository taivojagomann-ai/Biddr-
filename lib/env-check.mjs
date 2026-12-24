// Build-time check that the environment label and the Stripe keys agree (DECISIONS.md point 33).
// Plain JavaScript so next.config.mjs can import it. Returns a list of problems; empty means fine.
// A missing key is not a problem here (some builds, such as the accessibility tests, run without real ones).
// One exception to "production needs live keys": while the pre-launch gate is on (PRELAUNCH_MODE=on with a
// PRELAUNCH_PASSWORD) the public only sees the Coming soon page, so the live site may still carry test keys until
// launch (DECISIONS.md point 43). Turning the gate off needs a new deploy, which runs this check again.
export function checkEnvironment(env) {
  const label = (env.NEXT_PUBLIC_APP_ENV ?? "").trim().toLowerCase();
  const live = label === "production";
  const sk = (env.STRIPE_SECRET_KEY ?? "").trim();
  const pk = (env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY ?? "").trim();
  const gateOn = (env.PRELAUNCH_MODE ?? "").trim().toLowerCase() === "on" && (env.PRELAUNCH_PASSWORD ?? "").trim() !== "";
  const problems = [];
  const mode = (key, prefix) => (key.startsWith(`${prefix}_live_`) ? "live" : key.startsWith(`${prefix}_test_`) ? "test" : key ? "unknown" : "none");
  const skMode = mode(sk, "sk");
  const pkMode = mode(pk, "pk");
  for (const [name, m] of [["STRIPE_SECRET_KEY", skMode], ["NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY", pkMode]]) {
    if (m === "unknown") problems.push(`${name} is not a Stripe key (it should start with sk_/pk_ and test_ or live_).`);
  }
  if (skMode !== "none" && pkMode !== "none" && skMode !== pkMode && skMode !== "unknown" && pkMode !== "unknown") {
    problems.push(`The Stripe secret key is a ${skMode} key but the publishable key is a ${pkMode} key. Use keys from the same mode.`);
  }
  if (live && !gateOn && (skMode === "test" || pkMode === "test")) {
    problems.push("NEXT_PUBLIC_APP_ENV is production but a Stripe key is a TEST key. The live site must use live keys (test keys are allowed only while PRELAUNCH_MODE is on and PRELAUNCH_PASSWORD is set).");
  }
  if (!live && (skMode === "live" || pkMode === "live")) {
    problems.push(`NEXT_PUBLIC_APP_ENV is "${label || "not set"}" but a Stripe key is a LIVE key. Only the production environment may use live keys.`);
  }
  return problems;
}
