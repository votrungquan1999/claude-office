import { z } from "zod";
import { CommandKind, firstMessageSchema } from "../src/shared/commands";

/** Session ids are UUIDs; the shape also keeps them out of file names and shell words. */
const sessionIdSchema = z.guid();

/** A folder the Mac is asked to open: an absolute path, so a relative one never resolves against the agent's own folder. */
const folderSchema = z.string().startsWith("/");

/** What a hire order must hold before the agent acts on it. */
export const hireOrderSchema = z.object({
  kind: z.literal(CommandKind.Hire),
  sessionId: sessionIdSchema,
  folder: folderSchema,
  /** Absent for a blank hire. */
  firstMessage: firstMessageSchema.optional(),
  /** The company's leader hires. */
  byLeader: z.boolean().optional(),
});

export type HireOrder = z.infer<typeof hireOrderSchema>;

/** What a wake order must hold; the folder it carries is not used, the Mac resumes in the folder it stored for the conversation. */
export const wakeOrderSchema = z.object({
  kind: z.literal(CommandKind.Wake),
  sessionId: sessionIdSchema,
  /** The company's leader wakes it, so it is handled by the leader. */
  byLeader: z.boolean().optional(),
});

export type WakeOrder = z.infer<typeof wakeOrderSchema>;

/** What a dismiss order must hold. */
export const dismissOrderSchema = z.object({
  kind: z.literal(CommandKind.Dismiss),
  sessionId: sessionIdSchema,
  /** Only an order carrying this may end a running conversation. */
  endRunning: z.boolean().optional(),
});

export type DismissOrder = z.infer<typeof dismissOrderSchema>;

/** What an order to start a company's leader must hold. */
export const startLeaderOrderSchema = z.object({
  kind: z.literal(CommandKind.StartLeader),
  /** The id the leader's conversation gets. */
  sessionId: sessionIdSchema,
  /** The company folder. */
  folder: folderSchema,
});

export type StartLeaderOrder = z.infer<typeof startLeaderOrderSchema>;

/** Order kinds this agent knows; the claim never takes any other. */
export const KNOWN_ORDER_KINDS: CommandKind[] = [
  CommandKind.Hire,
  CommandKind.Wake,
  CommandKind.Dismiss,
  CommandKind.StartLeader,
];

/** Any order the agent can run. */
export const orderSchema = z.discriminatedUnion("kind", [
  hireOrderSchema,
  wakeOrderSchema,
  dismissOrderSchema,
  startLeaderOrderSchema,
]);

export type Order = z.infer<typeof orderSchema>;
