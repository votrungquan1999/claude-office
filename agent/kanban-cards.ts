import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { officeDir, writeFileAtomic } from "./config";
import { cutText, DESCRIPTION_MAX } from "./description";

const DEFAULT_TIMEOUT_MS = 10_000;
/** The card's own description and its newest note share the description's room. */
const CARD_DESCRIPTION_MAX = 300;
const NOTE_MAX = 200;

/** Where the AI-Kanban MCP endpoint is and the Authorization header it takes. */
export interface KanbanAccess {
  url: string;
  authorization: string;
}

/** The office config's AI-Kanban fields; the rest of the file is the connection setup's. */
const officeKanbanSchema = z.object({
  kanbanMcpUrl: z.string().min(1).optional(),
  kanbanAuthorization: z.string().min(1).optional(),
});

/** Claude Code's own AI-Kanban MCP server entry in `~/.claude.json`. */
const claudeKanbanSchema = z.object({
  mcpServers: z.object({
    "ai-kanban-dispatch": z.object({
      url: z.string().min(1),
      headers: z.object({ Authorization: z.string().min(1) }),
    }),
  }),
});

/** Only the parts of a `get_card_context` answer the description uses. */
const cardAnswerSchema = z.object({
  result: z.object({
    structuredContent: z.object({
      description: z.string().nullish(),
      progress: z
        .array(z.object({ at: z.string(), note: z.string() }))
        .nullish(),
    }),
  }),
});

/**
 * Reads the office's AI-Kanban settings.
 * @param home - The user's home folder.
 * @returns The endpoint and login; undefined when the office config has none.
 */
export function readKanbanAccess(home: string): KanbanAccess | undefined {
  try {
    const config = officeKanbanSchema.parse(
      JSON.parse(readFileSync(join(officeDir(home), "config.json"), "utf8")),
    );
    if (!config.kanbanMcpUrl || !config.kanbanAuthorization) return undefined;
    return {
      url: config.kanbanMcpUrl,
      authorization: config.kanbanAuthorization,
    };
  } catch {
    // Error boundary: no readable config means no card text, never a failed agent.
    return undefined;
  }
}

/**
 * Copies Claude Code's AI-Kanban login into the office config, so the office holds its own copy.
 * @param home - The user's home folder.
 * @returns The login Claude Code has; undefined when it has none. Without an office config it is used without being saved.
 */
export function copyKanbanAccess(home: string): KanbanAccess | undefined {
  let access: KanbanAccess;
  try {
    const entry = claudeKanbanSchema.parse(
      JSON.parse(readFileSync(join(home, ".claude.json"), "utf8")),
    ).mcpServers["ai-kanban-dispatch"];
    access = { url: entry.url, authorization: entry.headers.Authorization };
  } catch {
    // Error boundary: no entry means no card text, never a failed agent.
    return undefined;
  }
  const file = join(officeDir(home), "config.json");
  if (!existsSync(file)) return access;
  try {
    const config = JSON.parse(readFileSync(file, "utf8"));
    writeFileAtomic(
      file,
      JSON.stringify({
        ...config,
        kanbanMcpUrl: access.url,
        kanbanAuthorization: access.authorization,
      }),
      0o600,
    );
  } catch {
    // Error boundary: a config that cannot be rewritten still lets this run use the login.
  }
  return access;
}

/**
 * The JSON-RPC message of an MCP answer, which the endpoint frames as a server-sent event.
 * @param text - The response body.
 * @returns The parsed message; undefined when it is not JSON.
 */
function mcpMessage(text: string): unknown {
  const data = text
    .split("\n")
    .find((line) => line.startsWith("data:"))
    ?.slice("data:".length);
  try {
    return JSON.parse(data ?? text);
  } catch {
    return undefined;
  }
}

export interface KanbanCardsOptions {
  /** The endpoint and login in use; undefined turns fetching off. */
  access: () => KanbanAccess | undefined;
  /** Copies the login again after the server refused it; undefined when there is none. */
  refresh?: () => KanbanAccess | undefined;
  /** Longest wait for one answer. */
  timeoutMs?: number;
  log: (message: string) => void;
}

/**
 * Fetches AI-Kanban cards and turns each into a session description.
 */
export class KanbanCards {
  private readonly abort = new AbortController();

  constructor(private readonly options: KanbanCardsOptions) {}

  /**
   * The description a card gives: its own description, a line break, then its newest progress note.
   * @param cardId - The card.
   * @returns `text` (absent when the card has neither); undefined when the card could not be fetched.
   */
  async cardText(cardId: string): Promise<{ text?: string } | undefined> {
    const access = this.options.access();
    if (!access || this.abort.signal.aborted) return undefined;
    let response = await this.request(access, cardId);
    // A login changed in Claude Code since the copy is copied again, and tried once
    if (response?.status === 401) {
      const fresh = this.options.refresh?.();
      if (fresh && fresh.authorization !== access.authorization) {
        response = await this.request(fresh, cardId);
      }
    }
    if (!response) return undefined;
    if (!response.ok) {
      this.options.log(`kanban cards: HTTP ${response.status}`);
      return undefined;
    }
    const parsed = cardAnswerSchema.safeParse(
      mcpMessage(await response.text().catch(() => "")),
    );
    if (!parsed.success) return undefined;
    const card = parsed.data.result.structuredContent;
    const newest = (card.progress ?? [])
      .toSorted((a, b) => a.at.localeCompare(b.at))
      .at(-1)?.note;
    const parts = [
      card.description?.trim()
        ? cutText(card.description.trim(), CARD_DESCRIPTION_MAX)
        : undefined,
      newest?.trim() ? cutText(newest.trim(), NOTE_MAX) : undefined,
    ].filter((part) => part !== undefined);
    return parts.length
      ? { text: cutText(parts.join("\n"), DESCRIPTION_MAX) }
      : {};
  }

  /**
   * One `get_card_context` call; never logs the login or the answer.
   * @param access - The endpoint and login.
   * @param cardId - The card.
   * @returns The response; undefined when the call failed.
   */
  private async request(
    access: KanbanAccess,
    cardId: string,
  ): Promise<Response | undefined> {
    try {
      return await fetch(access.url, {
        method: "POST",
        headers: {
          authorization: access.authorization,
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          // The default view leaves the description out
          params: {
            name: "get_card_context",
            arguments: { id: cardId, view: "full" },
          },
        }),
        signal: AbortSignal.any([
          AbortSignal.timeout(this.options.timeoutMs ?? DEFAULT_TIMEOUT_MS),
          this.abort.signal,
        ]),
      });
    } catch {
      // Error boundary: a failed call keeps the description the session had.
      if (!this.abort.signal.aborted) {
        this.options.log("kanban cards: request failed");
      }
      return undefined;
    }
  }

  /** Aborts every running request. */
  stop(): void {
    this.abort.abort();
  }
}
