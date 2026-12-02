// Estimated cost of an answer (DECISIONS.md point 19), from the API's usage numbers.
// Prices in US dollars per million tokens (Claude API list prices); unknown models are
// priced like the most expensive listed one so the budget errs on the safe side.
const PRICES: Record<string, { input: number; output: number }> = {
  "claude-haiku-5-5": { input: 0.1, output: 0.5 },
  "claude-sonnet-5-5": { input: 2, output: 10 },
  "claude-opus-5-5": { input: 4, output: 20 },
};
const FALLBACK = { input: 4, output: 20 };
/** 1-hour cache writes cost 2x input; cache reads 0.1x. */
const CACHE_WRITE = 2;
const CACHE_READ = 0.1;
/** Approximate dollars-to-euros rate for the estimate. */
export const USD_TO_EUR = 0.92;

export interface ChatUsage {
  input_tokens: number;
  output_tokens: number;
  cache_read_input_tokens?: number | null;
  cache_creation_input_tokens?: number | null;
}

export function estimateCostEur(model: string, u: ChatUsage): number {
  const p = PRICES[model] ?? FALLBACK;
  const usd =
    (u.input_tokens * p.input +
      (u.cache_creation_input_tokens ?? 0) * p.input * CACHE_WRITE +
      (u.cache_read_input_tokens ?? 0) * p.input * CACHE_READ +
      u.output_tokens * p.output) /
    1_000_000;
  return Math.round(usd * USD_TO_EUR * 1_000_000) / 1_000_000;
}
