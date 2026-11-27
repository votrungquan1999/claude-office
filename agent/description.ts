/** The longest description stored on a session row; it is sent with every poll and kept a year. */
export const DESCRIPTION_MAX = 500;

/**
 * Cuts a text to a number of characters, counting an emoji as one so it is never split.
 * @param text - Any text.
 * @param max - The most characters to keep, the ellipsis included.
 * @returns The text, or its first `max - 1` characters and "…".
 */
export function cutText(text: string, max: number): string {
  const letters = Array.from(text);
  if (letters.length <= max) return text;
  return `${letters.slice(0, max - 1).join("")}…`;
}
