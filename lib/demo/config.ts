import "server-only";
import { isProduction } from "@/lib/env";

/**
 * Demo tools exist only when ENABLE_DEMO_DATA=true AND the environment is not production
 * (NEXT_PUBLIC_APP_ENV, DECISIONS.md point 33): the live site can never have demo data, whatever else is set.
 */
export function isDemoDataEnabled(): boolean {
  return process.env.ENABLE_DEMO_DATA === "true" && !isProduction();
}
