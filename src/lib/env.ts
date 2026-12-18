import { z } from "zod";

const authEnvSchema = z.object({
  BETTER_AUTH_SECRET: z.string().min(1),
  BETTER_AUTH_URL: z.url(),
  GOOGLE_CLIENT_ID: z.string().min(1),
  GOOGLE_CLIENT_SECRET: z.string().min(1),
  // A comma-separated list, so more than one Google account can sign in
  ALLOWED_EMAIL: z
    .string()
    .transform((list) =>
      list
        .split(",")
        .map((email) => email.trim().toLowerCase())
        .filter((email) => email !== ""),
    )
    .pipe(z.array(z.email()).min(1)),
  MONGODB_URI: z.string().min(1),
  MONGODB_DB: z.string().min(1).default("claude-office"),
});

export interface AuthEnv {
  BETTER_AUTH_SECRET: string;
  BETTER_AUTH_URL: string;
  GOOGLE_CLIENT_ID: string;
  GOOGLE_CLIENT_SECRET: string;
  /** The Google accounts allowed in, lower-cased. */
  ALLOWED_EMAIL: string[];
  MONGODB_URI: string;
  MONGODB_DB: string;
}

/**
 * Reads and validates the auth settings; called lazily so `next build` works without them.
 * @returns The validated settings.
 */
export function readAuthEnv(): AuthEnv {
  return authEnvSchema.parse(process.env);
}
