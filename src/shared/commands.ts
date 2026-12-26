import { z } from "zod";

/** Order kinds the web can give a Mac's agent. */
export enum CommandKind {
  Hire = "hire",
  Wake = "wake",
  Dismiss = "dismiss",
  StartLeader = "startLeader",
}

/** Where an order is in its life. */
export enum CommandStatus {
  Pending = "pending",
  Claimed = "claimed",
  Done = "done",
  Failed = "failed",
}

/** Why an order ended failed; the dialog turns each into plain words. */
export enum CommandFailReason {
  FolderMissing = "folderMissing",
  ClaudeNotFound = "claudeNotFound",
  LaunchFailed = "launchFailed",
  Interrupted = "interrupted",
  ConversationNotFound = "conversationNotFound",
  OpenElsewhere = "openElsewhere",
  CannotCheckOpen = "cannotCheckOpen",
  InvalidOrder = "invalidOrder",
}

/** An order as stored in the `commands` collection; times come from the database clock. */
export interface CommandDocument {
  _id: string;
  machineId: string;
  kind: CommandKind;
  status: CommandStatus;
  reason?: CommandFailReason;
  /** What the owner should know about an order: on a done one such as a window left open, on a failed one the Mac's own sentence; plain words. */
  note?: string;
  /** Session the order starts. */
  sessionId: string;
  folder: string;
  /** Present only until the agent claims the order. */
  firstMessage?: string;
  /** A dismiss the owner confirmed after the warning: the agent may end a running conversation. */
  endRunning?: boolean;
  /** The company's leader gave the order: it started the employee a hire opens, and handles the one a wake opens. */
  byLeader?: boolean;
  createdAt: Date;
  claimedAt?: Date;
  expireAt: Date;
}

/** The longest first message a hire may carry; far below the shell's argument limit. */
export const MAX_FIRST_MESSAGE_CHARS = 100_000;

/** A first message: verbatim, so an indented one keeps its indentation; only a blank or over-long one is refused. */
export const firstMessageSchema = z
  .string()
  .max(MAX_FIRST_MESSAGE_CHARS)
  .refine((message) => message.trim() !== "");

/** The owner's request to hire an employee with a first message. */
const messageHireRequestSchema = z.object({
  machineId: z.string().min(1),
  folder: z.string().min(1),
  firstMessage: firstMessageSchema,
});

/** The owner's request to hire an employee with no first message: Claude opens and waits, as when run by hand. */
const blankHireRequestSchema = z.object({
  machineId: z.string().min(1),
  folder: z.string().min(1),
  blank: z.literal(true),
});

/** The owner's request to hire an employee: either a first message or `blank: true`. */
export const hireRequestSchema = z.union([
  messageHireRequestSchema,
  blankHireRequestSchema,
]);

export type HireRequest = z.infer<typeof hireRequestSchema>;

/** The owner's request to start a company's leader. */
export const startLeaderRequestSchema = z.object({
  machineId: z.string().min(1),
  /** The company folder. */
  folder: z.string().min(1),
});

export type StartLeaderRequest = z.infer<typeof startLeaderRequestSchema>;

/** The owner's request to wake a went-home or not-running employee. */
export const wakeRequestSchema = z.object({
  machineId: z.string().min(1),
  sessionId: z.string().min(1),
});

export type WakeRequest = z.infer<typeof wakeRequestSchema>;

/** The most conversations one Wake all may carry. */
export const WAKE_ALL_MAX = 50;

/** The owner's request to wake several sleepers at once: one request, one order per conversation that can be woken. */
export const wakeAllRequestSchema = z.object({
  items: z
    .array(wakeRequestSchema)
    .min(1)
    .max(WAKE_ALL_MAX)
    .refine(
      (items) =>
        new Set(items.map((i) => `${i.machineId}/${i.sessionId}`)).size ===
        items.length,
      { message: "a conversation appears twice" },
    ),
});

export type WakeAllRequest = z.infer<typeof wakeAllRequestSchema>;

/** The owner's request to dismiss a hired or woken employee. */
export const dismissRequestSchema = z.object({
  machineId: z.string().min(1),
  sessionId: z.string().min(1),
  /** Set only by a page that warned the owner first; without it a running conversation is left running. */
  endRunning: z.boolean().optional(),
});

export type DismissRequest = z.infer<typeof dismissRequestSchema>;

/** What the hire, start leader, wake and dismiss routes answer: the order to follow and the session it concerns. */
export const orderResponseSchema = z.object({
  orderId: z.string(),
  sessionId: z.string(),
});

export type OrderResponse = z.infer<typeof orderResponseSchema>;

/** What Wake all answers: the orders it wrote, and the conversations it did not wake with the reason. */
export const wakeAllResponseSchema = z.object({
  sent: z.array(orderResponseSchema.extend({ machineId: z.string() })),
  refused: z.array(
    z.object({
      machineId: z.string(),
      sessionId: z.string(),
      error: z.string(),
    }),
  ),
});

export type WakeAllResponse = z.infer<typeof wakeAllResponseSchema>;

/** What the owner may read of an order; never the message. */
export const orderStatusSchema = z.object({
  status: z.enum(CommandStatus),
  reason: z.enum(CommandFailReason).optional(),
  /** What the Mac says about a done or failed order. */
  note: z.string().optional(),
  /** Age by the database clock, so "not sent" never depends on the browser's. */
  ageMs: z.number(),
});

export type OrderStatus = z.infer<typeof orderStatusSchema>;

/** How long an order may wait before the office calls it "not sent"; the Mac never runs an order older than this. */
export const NOT_SENT_AFTER_MS = 30_000;

/** An order nobody picks up is deleted, message included, after this long. */
export const UNCLAIMED_ORDER_TTL_MS = 600_000;
