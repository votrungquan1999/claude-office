#!/usr/bin/env node
import { createReadStream, existsSync, readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";
import { isLeaderHireMessage } from "../src/shared/leader-hire.mjs";
import { decidedByPerson } from "./answers.mjs";
import { listFolder, openList, removeOld } from "./db.mjs";
import { realFolder, startFolder } from "./sessions.mjs";
import { isTyped, textOf } from "./show.mjs";

/** What a line that matters holds; the other lines are most of a conversation and are not parsed. */
const WANTED = ['"type":"user"', '"type":"assistant"', '"queued_command"'];

/**
 * The saved conversations of this Mac; the helpers of a conversation lie one folder deeper and are left out.
 * @param {string} home - The user's home folder.
 * @returns {string[]} Their files.
 */
function conversationFiles(home) {
  const projects = join(home, ".claude", "projects");
  return readdirSync(projects, { withFileTypes: true })
    .filter((folder) => folder.isDirectory())
    .flatMap((folder) =>
      readdirSync(join(projects, folder.name))
        .filter((file) => file.endsWith(".jsonl"))
        .map((file) => join(projects, folder.name, file)),
    );
}

/**
 * The conversations of the sub-agents that a conversation started, at any depth.
 * @param {string} file - The conversation file.
 * @returns {string[]} Their files.
 */
function helperFiles(file) {
  const folder = join(file.slice(0, -".jsonl".length), "subagents");
  if (!existsSync(folder)) return [];
  return readdirSync(folder, { recursive: true })
    .filter((name) => name.endsWith(".jsonl"))
    .map((name) => join(folder, name));
}

/**
 * The words of a message, without its pictures.
 * @param {unknown} content - The text, or the blocks of the message.
 * @returns {string} The text blocks, joined.
 */
function wordsOf(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .filter((block) => block?.type === "text")
    .map((block) => block.text)
    .join("\n");
}

/**
 * The answer in a line with a tool's result, in the form Claude Code saved it.
 * @param {object} entry - The line.
 * @param {Map<string, {name: string, input: object}>} calls - The tool calls seen so far, by their id.
 * @returns {{callId: string, asked: string, said: string} | undefined} What was asked and the answer, without any output of the tool; undefined when no person answered.
 */
function answerOf(entry, calls) {
  const content = entry.message?.content;
  const callId = Array.isArray(content)
    ? content.find((block) => block?.type === "tool_result")?.tool_use_id
    : undefined;
  if (!callId) return undefined;
  const result = entry.toolUseResult;
  const isBox = typeof result?.answers === "object";
  if (!isBox && !decidedByPerson(entry)) return undefined;
  const call = calls.get(callId);
  const { questions, ...fields } = isBox ? result : {};
  return {
    callId,
    asked: JSON.stringify({
      tool: call?.name,
      input: call?.input ?? { questions },
    }),
    said: JSON.stringify({
      ...fields,
      // The plan that was accepted can differ from the one that was shown.
      plan: call?.name === "ExitPlanMode" ? result?.plan : undefined,
      permissionDecision: entry.permissionDecision,
      toolDenialKind: entry.toolDenialKind,
      userFeedback: entry.userFeedback,
    }),
  };
}

/**
 * What somebody told this conversation in a line: the owner's typing, a leader's first message to its hire, or a message from another session.
 * @param {object} entry - The line.
 * @returns {{kind: "typed" | "leader", said: string, messageId?: string} | undefined} The words; `messageId` is there when only the sender's own conversation tells whether a leader sent them.
 */
function toldIn(entry) {
  const words = wordsOf(entry.attachment?.prompt ?? entry.message?.content);
  if (isTyped(entry)) return { kind: "typed", said: words };
  if (entry.type === "user" && isLeaderHireMessage(words)) {
    return { kind: "leader", said: words };
  }
  const origin = entry.origin ?? entry.attachment?.origin;
  return origin?.kind === "peer" && origin.msg_id
    ? { kind: "leader", said: origin.body, messageId: origin.msg_id }
    : undefined;
}

/**
 * Reads what is copied from one conversation.
 * @param {string} file - The conversation file.
 * @returns {Promise<{entries: object[], sent: string[]}>} The entries, oldest first, and the numbers of the messages this conversation sent to others.
 */
async function readConversation(file) {
  const found = [];
  const sent = [];
  const calls = new Map();
  const seen = new Set();
  let folder = "";
  // All that was written since this conversation was last told something, so a long message is not lost behind a short closing note.
  let wrote = [];
  const lines = createInterface({
    input: createReadStream(file),
    crlfDelay: Number.POSITIVE_INFINITY,
  });
  for await (const line of lines) {
    if (!WANTED.some((mark) => line.includes(mark))) continue;
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      // A line that is still being written; the file is read again once it has changed.
      continue;
    }
    // Claude Code can write old lines again; what was written since must not be cut off there.
    if (seen.has(entry.uuid)) continue;
    seen.add(entry.uuid);
    folder ||= entry.cwd ?? "";
    if (entry.type === "assistant") {
      wrote.push(textOf(entry));
      for (const block of entry.message?.content ?? []) {
        if (block?.type === "tool_use") calls.set(block.id, block);
      }
      continue;
    }
    const base = { id: entry.uuid, at: Date.parse(entry.timestamp) };
    const told = toldIn(entry);
    if (told) {
      found.push({ ...base, wrote, ...told });
      wrote = [];
      continue;
    }
    if (entry.type !== "user") continue;
    // Claude Code gives a message the same number here, at the sender, as at the receiver.
    if (entry.toolUseResult?.msg_id) sent.push(entry.toolUseResult.msg_id);
    const answer = answerOf(entry, calls);
    if (answer) {
      found.push({ ...base, kind: "answer", wrote: [...wrote], ...answer });
    }
  }
  const sessionId = basename(file, ".jsonl");
  return {
    entries: found.map((item) => ({ ...item, sessionId, folder })),
    sent,
  };
}

/**
 * Copies what is new in this Mac's conversations into the list, all of it in one write at the end.
 * @param {import("node:sqlite").DatabaseSync} db - The list.
 * @param {string} home - The user's home folder.
 * @returns {Promise<string[]>} What could not be read; empty when everything was.
 */
async function copyConversations(db, home) {
  const startedAt = Date.now();
  // The start of the last run that saved something: a file changed since then can hold more.
  const { since } = db
    .prepare("SELECT COALESCE(MAX(saved_at), 0) AS since FROM record")
    .get();
  const leaderFolders = db
    .prepare("SELECT folder FROM companies")
    .all()
    .map((company) => realFolder(join(company.folder, "leader")));
  const found = [];
  const sentByLeaders = new Set();
  const unread = [];
  for (const file of conversationFiles(home)) {
    // One conversation that cannot be read does not cost the others.
    try {
      const byLeader = leaderFolders.includes(
        realFolder(startFolder(file) ?? ""),
      );
      // A leader's is always read: a busy employee can receive a message long after it was sent.
      if (!byLeader && statSync(file).mtimeMs < since) continue;
      const { entries, sent } = await readConversation(file);
      found.push(entries);
      if (!byLeader) continue;
      for (const id of sent) sentByLeaders.add(id);
      // An employee reads a message of the leader's sub-agent as one from the leader.
      for (const helper of helperFiles(file)) {
        for (const id of (await readConversation(helper)).sent) {
          sentByLeaders.add(id);
        }
      }
    } catch (error) {
      unread.push(`${file}: ${error?.message}`);
    }
  }
  const add = db.prepare(
    `INSERT INTO record (id, saved_at, at, kind, session_id, folder, call_id, said_before, asked, said)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (id) DO NOTHING`,
  );
  db.exec("BEGIN IMMEDIATE");
  for (const entries of found) {
    let earlier = [];
    for (const item of entries) {
      const wrote = [...earlier, ...item.wrote];
      if (item.messageId && !sentByLeaders.has(item.messageId)) {
        // An ordinary session's message is not copied, so what stood before it goes to the next entry.
        earlier = wrote;
        continue;
      }
      if (item.kind !== "answer") earlier = [];
      add.run(
        item.id,
        startedAt,
        item.at,
        item.kind,
        item.sessionId,
        item.folder,
        item.callId ?? null,
        wrote.filter(Boolean).join("\n\n") || null,
        item.asked ?? null,
        item.said,
      );
    }
  }
  db.exec("COMMIT");
  return unread;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  // A Mac without a leader has no list, and nothing is copied there.
  const db = openList(listFolder(homedir()));
  if (db) {
    const unread = await copyConversations(db, homedir());
    // A leader's commands remove old entries too, but there may be no leader for a long time.
    removeOld(db, Date.now());
    db.close();
    if (unread.length > 0) {
      process.stderr.write(`could not read ${unread.join("; ")}\n`);
      process.exitCode = 1;
    }
  }
}
