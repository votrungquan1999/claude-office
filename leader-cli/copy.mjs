#!/usr/bin/env node
import { createReadStream, readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";
import { listFolder, openList, removeOld } from "./db.mjs";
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
 * The words of a message, without its pictures.
 * @param {unknown} content - The text, or the blocks of the message.
 * @returns {string} The text blocks, joined.
 */
function wordsOf(content) {
  if (typeof content === "string") return content;
  return content
    .filter((block) => block?.type === "text")
    .map((block) => block.text)
    .join("\n");
}

/**
 * Whether Claude Code's line says that a person decided; its own refusals carry the same `user-rejected`, but name another source.
 * @param {object} entry - The line with a tool's result.
 * @returns {boolean} True for a yes, a no or Esc of a person.
 */
function decidedByPerson(entry) {
  const source = entry.permissionDecision?.source;
  return source
    ? source.startsWith("user_")
    : entry.toolDenialKind === "user-rejected";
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
 * Reads what is copied from one conversation.
 * @param {string} file - The conversation file.
 * @returns {Promise<object[]>} The entries, oldest first.
 */
async function readConversation(file) {
  const found = [];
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
    if (isTyped(entry)) {
      const said = wordsOf(entry.attachment?.prompt ?? entry.message?.content);
      found.push({ ...base, kind: "typed", wrote, said });
      wrote = [];
      continue;
    }
    const answer = entry.type === "user" ? answerOf(entry, calls) : undefined;
    if (answer) {
      found.push({ ...base, kind: "answer", wrote: [...wrote], ...answer });
    }
  }
  const sessionId = basename(file, ".jsonl");
  return found.map((item) => ({ ...item, sessionId, folder }));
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
  const found = [];
  const unread = [];
  for (const file of conversationFiles(home)) {
    // One conversation that cannot be read does not cost the others.
    try {
      if (statSync(file).mtimeMs < since) continue;
      found.push(...(await readConversation(file)));
    } catch (error) {
      unread.push(`${file}: ${error?.message}`);
    }
  }
  const add = db.prepare(
    `INSERT INTO record (id, saved_at, at, kind, session_id, folder, call_id, said_before, asked, said)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (id) DO NOTHING`,
  );
  db.exec("BEGIN IMMEDIATE");
  for (const item of found) {
    add.run(
      item.id,
      startedAt,
      item.at,
      item.kind,
      item.sessionId,
      item.folder,
      item.callId ?? null,
      item.wrote.filter(Boolean).join("\n\n") || null,
      item.asked ?? null,
      item.said,
    );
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
