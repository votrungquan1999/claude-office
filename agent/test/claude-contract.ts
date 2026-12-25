import { z } from "zod";

/** What a PermissionRequest hook may print for a yes; nothing else is documented as safe to send. */
const allow = z.strictObject({
  behavior: z.literal("allow"),
});

/** What it may print for a no: the text the employee reads. */
const deny = z.strictObject({
  behavior: z.literal("deny"),
  message: z.string().min(1),
});

/** One line of JSON as Claude Code reads it from a PermissionRequest hook. */
export const permissionOutput = z.strictObject({
  hookSpecificOutput: z.strictObject({
    hookEventName: z.literal("PermissionRequest"),
    decision: z.union([allow, deny]),
  }),
});

/**
 * Parses what a hook printed, which must be one line of JSON in a documented shape.
 * @param stdout - The hook's whole output.
 * @returns The parsed output; throws when it does not fit.
 */
export function parsePermissionOutput(stdout: string) {
  if (!stdout.endsWith("\n") || stdout.trim().includes("\n")) {
    throw new Error(`output is not exactly one line: ${stdout}`);
  }
  return permissionOutput.parse(JSON.parse(stdout));
}
