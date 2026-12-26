import { createHash } from "node:crypto";
import { closeSync, fstatSync, openSync, readSync, statSync } from "node:fs";
import { join } from "node:path";

/**
 * The conversation file a prompt's tool call is written to: the employee's own, or a helper's beside it.
 * @param {{transcript_path?: unknown, agent_id?: unknown}} input - The hook's input.
 * @returns {string | undefined} The file, or undefined when the input names none.
 */
function conversationPath(input) {
  const path = input.transcript_path;
  if (typeof path !== "string" || !path.endsWith(".jsonl")) return undefined;
  if (typeof input.agent_id !== "string" || input.agent_id === "") return path;
  return join(
    path.slice(0, -".jsonl".length),
    "subagents",
    `agent-${input.agent_id}.jsonl`,
  );
}

/**
 * Whether two JSON values are equal all the way down.
 * @param {unknown} left - One value.
 * @param {unknown} right - The other value.
 * @returns {boolean} True when they are equal.
 */
function sameValue(left, right) {
  if (left === right) return true;
  if (typeof left !== "object" || typeof right !== "object") return false;
  if (left === null || right === null) return false;
  if (Array.isArray(left) !== Array.isArray(right)) return false;
  const keys = Object.keys(left);
  if (keys.length !== Object.keys(right).length) return false;
  return keys.every((key) => sameValue(left[key], right[key]));
}

/**
 * Whether a recorded call fits the prompt: every field the conversation file holds is equal in the hook's input, which may carry defaults Claude Code added.
 * @param {unknown} recorded - The `input` of the recorded tool call.
 * @param {unknown} asked - The `tool_input` of the hook.
 * @returns {boolean} True when the call fits.
 */
function fits(recorded, asked) {
  if (typeof recorded !== "object" || recorded === null) {
    return sameValue(recorded, asked);
  }
  if (typeof asked !== "object" || asked === null) return false;
  return Object.keys(recorded).every((key) =>
    sameValue(recorded[key], asked[key]),
  );
}

/**
 * Reads a part of a file.
 * @param {string} path - The file.
 * @param {(size: number) => [number, number]} partOf - The first byte and the one after the last, given the file's size.
 * @returns {{bytes: Buffer, start: number, size: number} | undefined} The bytes, where they start and the file's size, or undefined when it cannot be read.
 */
function readPart(path, partOf) {
  let fd;
  try {
    fd = openSync(path, "r");
    const { size } = fstatSync(fd);
    const [start, end] = partOf(size);
    const buffer = Buffer.alloc(Math.max(0, Math.min(end, size) - start));
    let got = 0;
    while (got < buffer.length) {
      const n = readSync(fd, buffer, got, buffer.length - got, start + got);
      if (n === 0) break;
      got += n;
    }
    return { bytes: buffer.subarray(0, got), start, size };
  } catch {
    return undefined;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/**
 * Reads the whole lines of a file from a place on; a last line without its line break is still being written and is left for the next read.
 * @param {string} path - The file.
 * @param {(size: number) => number} startAt - Where to start, given the file's size.
 * @returns {{lines: string[], start: number, end: number, size: number} | undefined} The lines, the bytes they were read from and the file's size, or undefined when it cannot be read.
 */
function readLines(path, startAt) {
  const part = readPart(path, (size) => [startAt(size), size]);
  if (part === undefined) return undefined;
  const { bytes, start, size } = part;
  // Cut at a line break, so a character of several bytes is never cut in two.
  const whole = bytes.lastIndexOf("\n") + 1;
  return {
    lines: bytes.subarray(0, whole).toString("utf8").split("\n"),
    start,
    end: start + whole,
    size,
  };
}

/**
 * Parses lines of JSON; a line that cannot be read says nothing and is left out.
 * @param {string[]} lines - The lines.
 * @returns {object[]} The entries.
 */
function parseLines(lines) {
  return lines.flatMap((line) => {
    try {
      return [JSON.parse(line)];
    } catch {
      return [];
    }
  });
}

/**
 * The `tool_use_id`s that have a result in some entries.
 * @param {object[]} entries - Conversation entries.
 * @returns {string[]} The ids.
 */
function resultIds(entries) {
  const ids = [];
  for (const entry of entries) {
    const content = entry?.message?.content;
    if (!Array.isArray(content)) continue;
    for (const block of content) {
      if (
        block?.type === "tool_result" &&
        typeof block.tool_use_id === "string"
      ) {
        ids.push(block.tool_use_id);
      }
    }
  }
  return ids;
}

/**
 * The size of a file.
 * @param {string} path - The file.
 * @returns {number | undefined} Its size in bytes, or undefined when it cannot be looked at.
 */
function sizeOf(path) {
  try {
    return statSync(path).size;
  } catch {
    return undefined;
  }
}

/** How much of a file's end is read first when looking for its newest message. */
const TAIL_BYTES = 256 * 1024;

/**
 * Reads the end of a conversation file, as far back as its newest assistant message goes; a long conversation is far too big to read whole at every look.
 * @param {string} path - The file.
 * @returns {{entries: object[], end: number, size: number} | undefined} The entries, where reading ended and the file's size, or undefined when it cannot be read.
 */
function readNewestMessage(path) {
  for (let length = TAIL_BYTES; ; length *= 4) {
    const read = readLines(path, (size) => Math.max(0, size - length));
    if (read === undefined) return undefined;
    // Unless the read began at the start of the file, its first line may be cut.
    const entries = parseLines(
      read.start === 0 ? read.lines : read.lines.slice(1),
    );
    const ids = new Set(
      entries
        .filter((entry) => entry?.type === "assistant")
        .flatMap((entry) => entry.message?.id ?? []),
    );
    // An older message in what was read means that the newest one is there from its first line.
    if (read.start === 0 || ids.size > 1) {
      return { entries, end: read.end, size: read.size };
    }
  }
}

/**
 * The ids of the recorded calls that are of this tool and fit this input.
 * @param {object[]} entries - Conversation entries.
 * @param {{tool_name?: string, tool_input?: unknown}} input - The hook's input.
 * @returns {string[]} The ids, each once.
 */
function fittingCalls(entries, input) {
  const ids = new Set();
  for (const entry of entries) {
    const content = entry?.message?.content;
    if (entry?.type !== "assistant" || !Array.isArray(content)) continue;
    for (const block of content) {
      if (
        block?.type === "tool_use" &&
        typeof block.id === "string" &&
        block.name === input.tool_name &&
        // A revised plan is written to its file in the same reply, so the recorded input and the hook's often differ; the name is enough.
        (input.tool_name === "ExitPlanMode" ||
          fits(block.input, input.tool_input))
      ) {
        ids.add(block.id);
      }
    }
  }
  return [...ids];
}

/**
 * The calls of the newest assistant message that are of this tool, fit this input and have no result yet.
 * @param {object[]} entries - Conversation entries in file order.
 * @param {{tool_name?: string, tool_input?: unknown}} input - The hook's input.
 * @returns {string[]} The ids.
 */
function openCallsOfNewestMessage(entries, input) {
  const newest = entries.findLast(
    (entry) => entry?.type === "assistant" && entry.message?.id !== undefined,
  );
  if (newest === undefined) return [];
  const done = new Set(resultIds(entries));
  return fittingCalls(
    entries.filter((entry) => entry?.message?.id === newest.message.id),
    input,
  ).filter((id) => !done.has(id));
}

/** How much of a file before a place is remembered to recognise the place. */
const PLACE_BYTES = 1024;

/**
 * The end of a conversation file at one moment: what was written later stands after it.
 * @typedef {{size: number, ending: string}} Place - The file's size, and a hash of the last bytes before it.
 */

/**
 * The place at the end of some bytes.
 * @param {Buffer} bytes - The last bytes before the place.
 * @param {number} size - The place, in bytes from the file's start.
 * @returns {Place} The place.
 */
function placeAfter(bytes, size) {
  const ending = createHash("sha256")
    .update(bytes.subarray(-PLACE_BYTES))
    .digest("hex");
  return { size, ending };
}

/**
 * The place at the end of a file, or of its first part.
 * @param {string} path - The file.
 * @param {number} [end] - Where the first part ends; the end of the file when absent.
 * @returns {Place | undefined} The place, or undefined when the file cannot be read.
 */
function placeIn(path, end = Number.POSITIVE_INFINITY) {
  const part = readPart(path, (size) => {
    const last = Math.min(size, end);
    return [Math.max(0, last - PLACE_BYTES), last];
  });
  return part && placeAfter(part.bytes, part.start + part.bytes.length);
}

/**
 * Whether a call was first written after a place in a file. Only the lines that name it are parsed, since a conversation can be very long.
 * @param {string} path - The file.
 * @param {string} id - The call, which stands in the file after the place.
 * @param {Place} place - The place.
 * @returns {boolean} False when it stands before the place too, and when the file cannot be read or was replaced, because a prompt is never closed on a doubt.
 */
function isNewSince(path, id, place) {
  const part = readPart(path, () => [0, place.size]);
  if (part === undefined) return false;
  const { bytes } = part;
  // In a file that was replaced an old call can stand after the place.
  if (placeAfter(bytes, bytes.length).ending !== place.ending) return false;
  const naming = [];
  for (let at = bytes.indexOf(id); at !== -1; ) {
    const next = bytes.indexOf("\n", at);
    const lineEnd = next === -1 ? bytes.length : next;
    naming.push(
      bytes.toString("utf8", bytes.lastIndexOf("\n", at) + 1, lineEnd),
    );
    at = bytes.indexOf(id, lineEnd);
  }
  return !parseLines(naming).some(
    (entry) =>
      Array.isArray(entry?.message?.content) &&
      entry.message.content.some(
        (block) => block?.type === "tool_use" && block.id === id,
      ),
  );
}

/**
 * Collects the calls first written after a place in a conversation file that fit a prompt, whether or not they have a result already; each look reads only what was added since the last one.
 * @param {string} path - The file.
 * @param {{tool_name?: string, tool_input?: unknown}} input - The hook's input.
 * @param {Place} place - The place.
 * @returns {() => string[]} Looks at the file and gives the ids found so far.
 */
function followNewCalls(path, input, place) {
  const ids = new Set();
  let offset = place.size;
  return () => {
    const read = readLines(path, (size) => Math.min(size, offset));
    if (read === undefined) return [...ids];
    offset = read.end;
    for (const id of fittingCalls(parseLines(read.lines), input)) {
      // After a result Claude Code can write the line of the same call again.
      if (!ids.has(id) && isNewSince(path, id, place)) ids.add(id);
    }
    return [...ids];
  };
}

/**
 * Follows a conversation file until every given call has its result; each look reads only what was added since the last one.
 * @param {string} path - The file.
 * @param {string[]} ids - The ids of the calls.
 * @param {number} [from] - Where in the file to start.
 * @returns {() => boolean} Looks at the file and tells whether every call has its result; false while the file cannot be read.
 */
function followResults(path, ids, from = 0) {
  const missing = new Set(ids);
  let offset = from;
  return () => {
    // A file that got shorter was replaced, so it is read from its start.
    const read = readLines(path, (size) => (size < offset ? 0 : offset));
    if (read === undefined) return false;
    offset = read.end;
    // Only lines that name a call are parsed: the others can be many and long.
    const naming = read.lines.filter((line) =>
      ids.some((id) => line.includes(id)),
    );
    for (const id of resultIds(parseLines(naming))) missing.delete(id);
    return missing.size === 0;
  };
}

/**
 * Watches the message of a prompt's calls for another fitting call without a result. It can be written after the first one was found, and nothing tells which of the two is the prompt.
 * @param {string} path - The file.
 * @param {{tool_name?: string, tool_input?: unknown}} input - The hook's input.
 * @param {string[]} ids - The ids of the prompt's calls.
 * @returns {() => boolean} Looks at the file and tells whether there is one; true also when the file cannot be read, because a prompt is never closed on a doubt.
 */
function followOpenTwins(path, input, ids) {
  // Kept between looks: in a file that was cut a twin can be missing for a while.
  const twins = new Set();
  let sizeSeen = -1;
  let open = true;
  return () => {
    // A twin can stay open for hours, so an unchanged file is not read again.
    const size = sizeOf(path);
    if (size === undefined) return true;
    if (size === sizeSeen) return open;
    // From the start: the message can be long, and the line of an older one can stand in the middle or after it.
    const read = readLines(path, () => 0);
    if (read === undefined) return true;
    sizeSeen = read.size;
    const own = parseLines(
      read.lines.filter((line) => ids.some((id) => line.includes(id))),
    ).filter((entry) =>
      fittingCalls([entry], input).some((id) => ids.includes(id)),
    );
    const messageIds = new Set(own.flatMap((entry) => entry.message.id ?? []));
    const ofMessage = parseLines(
      read.lines.filter((line) =>
        [...messageIds].some((id) => line.includes(id)),
      ),
    ).filter((entry) => messageIds.has(entry?.message?.id));
    for (const id of fittingCalls(ofMessage, input)) {
      if (!ids.includes(id)) twins.add(id);
    }
    const done = new Set(
      resultIds(
        parseLines(
          read.lines.filter((line) =>
            [...twins].some((id) => line.includes(id)),
          ),
        ),
      ),
    );
    open = [...twins].some((id) => !done.has(id));
    return open;
  };
}

/**
 * Where a prompt's conversation file ends; taken when the prompt's script starts, it tells what was written before the prompt was open.
 * @param {{transcript_path?: unknown, agent_id?: unknown}} input - The hook's input.
 * @returns {Place | undefined} The place, or undefined when there is no file to look at.
 */
export function conversationEnd(input) {
  const path = conversationPath(input);
  return path === undefined ? undefined : placeIn(path);
}

/**
 * Follows the conversation file of one prompt: finds the tool calls that are the prompt, then tells when all of them have a result, which means the prompt was settled at the employee.
 * @param {{transcript_path?: unknown, agent_id?: unknown, tool_name?: string, tool_input?: unknown}} input - The hook's input.
 * @param {Place} [start] - Where the file ended when the prompt's script started; without it only calls that have no result yet are found.
 * @returns {{calls: () => string[] | undefined, settled: () => boolean} | undefined} The tracker, or undefined when the input names no file.
 */
export function followConversation(input, start) {
  const path = conversationPath(input);
  if (path === undefined) return undefined;
  const newCalls =
    start === undefined ? () => [] : followNewCalls(path, input, start);
  let found;
  let allDone;
  let twinOpen;
  let sizeSeen = -1;
  /**
   * Looks for the calls of this prompt until they are found.
   * @returns {string[] | undefined} Their ids, or undefined while none is found.
   */
  const calls = () => {
    if (found !== undefined) return found;
    // A prompt whose call is never found can be held for days, so an unchanged file is not read again.
    const size = sizeOf(path);
    if (size === undefined || size === sizeSeen) return undefined;
    const read = readNewestMessage(path);
    if (read === undefined) return undefined;
    sizeSeen = read.size;
    // In a file that was cut or replaced a call of an earlier prompt can look like one without a result.
    if (start && placeIn(path, start.size)?.ending !== start.ending) {
      return undefined;
    }
    // A message with two calls is written only after its first prompt was answered, so a new call can come with its result.
    const added = newCalls();
    // The line of an old call can be written again far after its result, so the whole file must have none.
    const open = openCallsOfNewestMessage(read.entries, input).filter(
      (id) => !followResults(path, [id])(),
    );
    const ids = new Set([...open, ...added]);
    if (ids.size === 0) return undefined;
    found = [...ids];
    allDone = followResults(
      path,
      found,
      added.length > 0 ? start.size : read.end,
    );
    twinOpen = followOpenTwins(path, input, found);
    return found;
  };
  /**
   * Whether every call of the prompt has its result.
   * @returns {boolean} True when the prompt was settled; false while any call has none, or when nothing is known.
   */
  const settled = () => calls() !== undefined && allDone() && !twinOpen();
  return { calls, settled };
}

/**
 * Follows the conversation file of a prompt whose calls are known already.
 * @param {{transcript_path?: unknown, agent_id?: unknown, tool_name?: string, tool_input?: unknown}} input - The hook's input.
 * @param {string[]} ids - The ids of the prompt's calls.
 * @returns {() => boolean} Looks at the file and tells whether every call has its result.
 */
export function followCalls(input, ids) {
  const path = conversationPath(input);
  if (path === undefined || ids.length === 0) return () => false;
  const allDone = followResults(path, ids);
  const twinOpen = followOpenTwins(path, input, ids);
  return () => allDone() && !twinOpen();
}
