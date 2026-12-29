import { z } from "zod";

/** What an item of the improvements page is. */
export enum ImprovementKind {
  /** A change in a leader's own notes, made without asking. */
  Notes = "notes",
  /** A change that waits for the owner's yes. */
  Proposal = "proposal",
  /** A prepared list that shortens the rules; the owner answers it as a whole. */
  Cleanup = "cleanup",
  /** One rule of such a list; the owner can only comment on it. */
  CleanupLine = "cleanupLine",
}

/** Whether the Mac has made an item's change. */
export enum ImprovementState {
  Open = "open",
  Made = "made",
  /** The Mac could not make it; the item's note says why. */
  NotMade = "notMade",
}

/** The owner's answer to an item. */
export enum ImprovementDecision {
  Yes = "yes",
  No = "no",
}

/** What a clean-up does with one rule. */
export enum CleanupAction {
  Stays = "stays",
  Merged = "merged",
  Goes = "goes",
}

const cleanupListPartSchema = z.object({
  summary: z.object({
    scopes: z.array(
      z.object({
        scope: z.string(),
        rulesBefore: z.number(),
        rulesAfter: z.number(),
        wordsBefore: z.number(),
        wordsAfter: z.number(),
      }),
    ),
  }),
  /** Copies of rules that load a second time. */
  doubleCopies: z.array(
    z.object({ what: z.string(), action: z.string(), why: z.string() }),
  ),
});

const cleanupLinePartSchema = z.object({
  /** The line's name inside its list. */
  id: z.string(),
  /** The rule's file. */
  source: z.string(),
  scopes: z.array(z.string()),
  action: z.enum(CleanupAction),
  /** The line a merged rule goes into. */
  into: z.string().nullable(),
  /** What the owner should know before the answer, on the few lines they may see differently. */
  look: z.string().optional(),
});

/** The file of a prepared clean-up list. */
export const cleanupFileSchema = cleanupListPartSchema.extend({
  lines: z.array(
    cleanupLinePartSchema.extend({
      title: z.string(),
      oldText: z.string(),
      /** The rule's new words; null when they do not change or the rule goes. */
      newText: z.string().nullable(),
      why: z.string(),
    }),
  ),
});

/** What an item says; it never changes, so an answer always belongs to the text the owner saw. */
export const improvementContentSchema = z.object({
  /** The company folder; absent when the change is for more than one company. */
  company: z.string().optional(),
  title: z.string(),
  cause: z.string(),
  file: z.string().optional(),
  /** Without a file: where the change must be made, in words. */
  where: z.string().optional(),
  oldText: z.string().optional(),
  newText: z.string().optional(),
  /** Only on a clean-up list. */
  list: cleanupListPartSchema.optional(),
  /** Only on a line of a clean-up list: which list, and its place in it. */
  line: cleanupLinePartSchema
    .extend({ listId: z.string(), place: z.number() })
    .optional(),
});

export type ImprovementContent = z.infer<typeof improvementContentSchema>;

/** What only the owner writes on an item, and all that the Mac reads back; `answeredAt` is new with each change of the other two. */
export const ownerAnswerSchema = z.object({
  decision: z.enum(ImprovementDecision).optional(),
  comment: z.string().optional(),
  answeredAt: z.date(),
});

/** The owner's answer from the page; a part that is left out stays as it is, and a blank comment takes the comment away. */
export const answerImprovementRequestSchema = z.object({
  machineId: z.string().min(1),
  itemId: z.string().min(1),
  decision: ownerAnswerSchema.shape.decision,
  comment: z.string().trim().optional(),
});

export type AnswerImprovementRequest = z.infer<
  typeof answerImprovementRequestSchema
>;

/** An item as stored in the `improvements` collection, known by its Mac and its id; passwords and keys of known shapes are removed from its texts. */
export const improvementSchema = improvementContentSchema
  .extend(ownerAnswerSchema.partial().shape)
  .extend({
    machineId: z.string(),
    itemId: z.string(),
    kind: z.enum(ImprovementKind),
    state: z.enum(ImprovementState),
    /** Why the change was not made. */
    note: z.string().nullable(),
    createdAt: z.date(),
  });

export type ImprovementDocument = z.infer<typeof improvementSchema>;

/** How a run of the improving agent stands. */
export enum ImproveRunState {
  Running = "running",
  Good = "good",
  Failed = "failed",
}

/** A Mac's last run, stored as `improveRun` on its record in `machines`; `improveRequested: true` beside it asks for a new one. */
export const improveRunSchema = z.object({
  state: z.enum(ImproveRunState),
  startedAt: z.date(),
  endedAt: z.date().nullable(),
  /** All tokens of the run, read from the cache or not, its sub-agents included. */
  tokens: z.number().nullable(),
  /** Why it failed. */
  problem: z.string().nullable(),
  /** What it looked at and left as it is. */
  leftAlone: z.string().nullable(),
});

export type ImproveRun = z.infer<typeof improveRunSchema>;
