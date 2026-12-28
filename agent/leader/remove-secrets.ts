/** What stands in the place of a password or key. */
const REMOVED = "[removed]";

/** Passwords and keys by their known shapes; a group named `keep` is what stands before one. */
const SHAPES = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
  // The password in a connection address
  /(?<keep>:\/\/[^\s/:@]*:)[^\s@]+(?=@)/g,
  /(?<keep>\bBearer\s+)[^\s"']+/gi,
  // A JWT: three base64url parts, the first a JSON header
  /\beyJ[\w-]+\.[\w-]+\.[\w-]+/g,
  /(?<keep>["']?\b[\w-]*(?:api[_-]?key|access[_-]?key|secret|token|password|passwd|pwd|otp|jwt)["']?\s*[=:]\s*["']?)[^\s"',&}]+/gi,
  // A Telegram bot token
  /\b\d{8,}:[\w-]{30,}/g,
  // Keys that start with their maker's mark
  /\b(?:sk|pk|rk)[-_][\w-]{16,}/g,
  /\b(?:gh[oprsu]_|github_pat_|glpat-|npm_|hf_|lin_api_|ntn_|ph[cx]_|dop_v1_|sbp_)\w[\w-]{15,}/g,
  /\bxox[a-z]-[\w-]{10,}/g,
  /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g,
  /\bAIza[\w-]{30,}/g,
];

/**
 * Takes passwords and keys of known shapes out of every text in a value, before it leaves the Mac.
 * @param value - A text, or lists and objects that hold texts.
 * @returns The same value with `[removed]` in their place.
 */
export function removeSecrets<T>(value: T): T;
export function removeSecrets(value: unknown): unknown {
  if (typeof value === "string") {
    return SHAPES.reduce(
      (text, shape) =>
        text.replace(shape, (...match) => {
          const groups = match.at(-1);
          const kept = typeof groups === "object" ? groups.keep : "";
          return `${kept}${REMOVED}`;
        }),
      value,
    );
  }
  if (Array.isArray(value)) return value.map((item) => removeSecrets(item));
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [key, removeSecrets(item)]),
  );
}
