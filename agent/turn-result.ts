/** What an ended turn left for the owner: a question, a result to look at, or nothing. */
export type TurnResult = "asks" | "reports" | "nothing";

const STRENGTH: Record<TurnResult, number> = {
  asks: 2,
  reports: 1,
  nothing: 0,
};

/**
 * The result that matters more to the owner.
 * @param a - One result.
 * @param b - Another result.
 * @returns Asks beats reports beats nothing.
 */
export function strongerResult(a: TurnResult, b: TurnResult): TurnResult {
  return STRENGTH[a] >= STRENGTH[b] ? a : b;
}

/** Turn-ending API errors the owner has to act on before the session can go on: a usage limit or a billing stop. */
const OWNER_ERRORS = new Set(["rate_limit", "billing_error"]);

/**
 * What a turn that ended on an API error leaves for the owner.
 * @param error - Claude Code's error name, such as `rate_limit`.
 * @returns Asks for a usage limit or billing stop; nothing for any other error.
 */
export function failureResult(error: string | undefined): TurnResult {
  return OWNER_ERRORS.has(error ?? "") ? "asks" : "nothing";
}
