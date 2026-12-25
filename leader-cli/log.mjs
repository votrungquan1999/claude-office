import { CLOSED_TEXT } from "./questions.mjs";

/** Longest text of one field in a list; `--id` shows a decision in full. */
const FIELD_CUT = 200;
/** Longest question in the short list of small choices. */
const SHORT_CUT = 100;

/** How a question became the owner's before anybody decided it. */
const BECAME_OWNERS = {
  left: "the leader left it to them",
  ten_minutes: "the leader did not decide it in 10 minutes",
  leader_stopped: "the leader was not listening",
};

/** The number behind `--id` and `--last`; a longer one is no number of a question. */
const NUMBER = /^\d{1,9}$/;

const USAGE =
  "Use: log | log --all | log --today | log --last <how many> | log --id <number of a question>";

/** When a decision was made; an answer that never reached the employee does not count, so there the moment the question closed does. */
const DECIDED_AT =
  "CASE WHEN decided_by IN ('at_employee', 'nobody') THEN closed_at ELSE answered_at END";

/** What a decision is shown from; the stored hook input stays out, as it can be 2 MB per question. */
const COLUMNS = `seq, employee_name, kind, state, closed_reason, owner_reason, decided_by, parts, reason, level, sure, small, rule_text, owner_words, owner_said_where, created_at, confirmed_at, ${DECIDED_AT} AS decided_at`;

/** Picks the decisions of a company after one moment and up to another; either moment may be missing. */
const IN_RANGE = `company_folder = ? AND state IN ('answered', 'closed')
  AND (? IS NULL OR ${DECIDED_AT} > ?) AND (? IS NULL OR ${DECIDED_AT} <= ?)`;

/**
 * Flattens a text onto one line, cuts it and quotes it, so that nothing in an employee's text can pass as a line of this reply.
 * @param {unknown} text - The text.
 * @param {number} [limit] - The most characters kept; none cut when 0.
 * @returns {string} The quoted text.
 */
function quoted(text, limit = FIELD_CUT) {
  const flat = String(text ?? "")
    .replace(/\s+/g, " ")
    .trim();
  const cut =
    limit > 0 && flat.length > limit ? `${flat.slice(0, limit)}...` : flat;
  return JSON.stringify(cut);
}

/**
 * A moment as the owner reads it on the Mac.
 * @param {number} at - Epoch milliseconds.
 * @returns {string} Day and minute.
 */
function moment(at) {
  const date = new Date(at);
  const two = (n) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())} ${two(date.getHours())}:${two(date.getMinutes())}`;
}

/**
 * The questions the leader got that have been decided, newest first; a tie never swaps because the id ends the order.
 * @param {import("node:sqlite").DatabaseSync} db - The list.
 * @param {string} folder - The company.
 * @param {{after?: number | null, until?: number | null, limit?: number}} [range] - Decisions after and up to a moment, and how many at most.
 * @returns {object[]} The rows, each with `decided_at`.
 */
function decided(db, folder, { after = null, until = null, limit = -1 } = {}) {
  return db
    .prepare(
      `SELECT ${COLUMNS} FROM questions WHERE ${IN_RANGE} ORDER BY decided_at DESC, id DESC LIMIT ?`,
    )
    .all(folder, after, after, until, until, limit);
}

/**
 * Counts the decisions of a company in a range.
 * @param {import("node:sqlite").DatabaseSync} db - The list.
 * @param {string} folder - The company.
 * @param {{after?: number | null, until?: number | null}} range - Decisions after and up to a moment.
 * @returns {number} How many.
 */
function countDecided(db, folder, { after = null, until = null }) {
  return db
    .prepare(`SELECT COUNT(*) AS n FROM questions WHERE ${IN_RANGE}`)
    .get(folder, after, after, until, until).n;
}

/**
 * The questions of a prompt with the leader's guess and the answer.
 * @param {{parts: string | null}} row - The question's row.
 * @returns {{question: string, guess?: string, answer?: string, words?: string}[]} One entry per question of the prompt; `words` is what the employee reads with a no.
 */
function partsOf(row) {
  return JSON.parse(row.parts ?? "[]");
}

/**
 * Whether the stored answer is the decision: one that was overtaken at the employee or never arrived is not.
 * @param {{decided_by: string | null}} row - The question's row.
 * @returns {boolean} True when the answer counts.
 */
function answerCounts(row) {
  return ["leader", "rule", "owner_in_chat"].includes(row.decided_by);
}

/**
 * When it was decided, who decided and how, in words.
 * @param {object} row - The question's row.
 * @param {number} limit - The most characters of a quoted text; 0 for none.
 * @returns {string} The rest of the sentence that names the question.
 */
function whoDecided(row, limit) {
  if (row.state === "open" || row.state === "with_owner") {
    return `asked ${moment(row.created_at)}, not decided yet, it is the ${row.state === "open" ? "leader's" : "owner's"} to decide`;
  }
  const at = moment(row.decided_at);
  if (row.decided_by === "leader") return `decided ${at} by the leader`;
  if (row.decided_by === "rule") {
    return `decided ${at} by the leader, by the owner's rule ${quoted(row.rule_text, limit)}`;
  }
  const where =
    row.owner_said_where === "employee"
      ? "at the employee"
      : "in the leader's chat";
  if (row.decided_by === "owner_in_chat") {
    return `decided ${at} by the owner, ${where}: ${quoted(row.owner_words, limit)}`;
  }
  // The owner's words can reach the record after the question had closed without them.
  const said = row.owner_words
    ? `; the owner said ${where}: ${quoted(row.owner_words, limit)}`
    : "";
  if (row.decided_by === "at_employee") {
    return `closed at the employee, not by the leader, ${at}: the owner answered it there, pressed Esc, or Claude Code settled it itself; the answer is not known${said}`;
  }
  const guesses = partsOf(row)
    .map((part) => part.guess)
    .filter((guess) => guess);
  const guess =
    guesses.length === 0
      ? "the leader gave no guess"
      : `the leader's guess was ${guesses.map((text) => quoted(text, limit)).join(", ")}`;
  return `closed ${at}, decided by nobody: ${CLOSED_TEXT[row.closed_reason] ?? "it ended"}; ${guess}${said}`;
}

/**
 * Whether the employee is known to have taken the answer.
 * @param {object} row - The question's row.
 * @returns {string} A note, or an empty text.
 */
function handInNote(row) {
  if (row.state === "answered") return " Answered, not handed in yet.";
  if (row.closed_reason === "handed_in" && !row.confirmed_at) {
    return " Handed in, not confirmed: no result was found in the employee's conversation yet.";
  }
  return "";
}

/**
 * One question with its answer, as lines.
 * @param {{question: string, answer?: string, words?: string}} part - The question and its answer.
 * @param {boolean} counts - Whether the answer is the decision.
 * @param {number} limit - The most characters of a text; 0 for none.
 * @returns {string[]} The lines.
 */
function partLines(part, counts, limit) {
  const words = part.words
    ? `, with the words ${quoted(part.words, limit)}`
    : "";
  const label = counts
    ? "Answer"
    : "Answered in this chat, but it did not arrive";
  return [
    `  Asked: ${quoted(part.question, limit)}`,
    ...(part.answer
      ? [`  ${label}: ${quoted(part.answer, limit)}${words}`]
      : []),
  ];
}

/**
 * One decision in full.
 * @param {object} row - The question's row.
 * @param {number} limit - The most characters of a text; 0 for none.
 * @returns {string[]} The lines.
 */
function detailLines(row, limit) {
  const counts = answerCounts(row);
  const became = BECAME_OWNERS[row.owner_reason];
  // The reason and how sure the leader was belong to its answer; the level is about the question.
  const sure = counts && row.sure !== null ? `, sure ${row.sure}%` : "";
  return [
    `Question ${row.seq} from ${quoted(row.employee_name, limit)}, ${row.kind}, ${whoDecided(row, limit)}.${handInNote(row)}`,
    ...partsOf(row).flatMap((part) => partLines(part, counts, limit)),
    ...(counts && row.reason ? [`  Reason: ${quoted(row.reason, limit)}`] : []),
    ...(row.level ? [`  Level: ${row.level}${sure}`] : []),
    ...(became ? [`  It became the owner's because ${became}.`] : []),
    ...(limit > 0 ? [`  Whole text: lead log --id ${row.seq}`] : []),
  ];
}

/**
 * A small choice for the short list, one line per question of its prompt.
 * @param {object} row - The question's row.
 * @returns {string[]} The lines.
 */
function smallLines(row) {
  return partsOf(row).map(
    (part) =>
      `  - ${quoted(row.employee_name)}: ${quoted(part.question, SHORT_CUT)} chose ${quoted(part.answer)} (${moment(row.decided_at)})`,
  );
}

/**
 * The owner's local midnight of the day of a moment.
 * @param {number} now - Epoch milliseconds.
 * @returns {number} Epoch milliseconds.
 */
function dayStart(now) {
  const date = new Date(now);
  date.setHours(0, 0, 0, 0);
  return date.getTime();
}

/**
 * Reads the words after `log`.
 * @param {string[]} args - The words.
 * @returns {{period: "since" | "all" | "today" | "last" | "id", number: number} | undefined} What to show, or undefined when a word is not known.
 */
function readLogArgs(args) {
  // `--all` beside another period adds nothing: those are shown in full anyway.
  const [name, value, ...rest] = args.filter((word) => word !== "--all");
  if (name === undefined) {
    return { period: args.length > 0 ? "all" : "since", number: 0 };
  }
  if (name === "--today" && value === undefined) {
    return { period: "today", number: 0 };
  }
  if (
    (name === "--last" || name === "--id") &&
    NUMBER.test(value ?? "") &&
    rest.length === 0
  ) {
    return { period: name === "--id" ? "id" : "last", number: Number(value) };
  }
  return undefined;
}

/**
 * What the leader decided: the small choices first and a count of the rest, or each decision in full on request.
 * @param {{db: import("node:sqlite").DatabaseSync, leader: {company_folder: string}, now: number}} ctx - The list, the leader and the clock.
 * @param {string[]} args - The words after the command.
 * @returns {{code: number, text: string}} The reply.
 */
export function logCommand(ctx, args) {
  const { db, now } = ctx;
  const folder = ctx.leader.company_folder;
  const read = readLogArgs(args);
  // A mistyped option must not count as a plain `log`, which would move the period.
  if (!read) return { code: 1, text: USAGE };
  if (read.period === "id") {
    const row = db
      .prepare(
        `SELECT ${COLUMNS} FROM questions WHERE company_folder = ? AND seq = ?`,
      )
      .get(folder, read.number);
    return row
      ? { code: 0, text: detailLines(row, 0).join("\n") }
      : {
          code: 1,
          text: `There is no question ${read.number} of your company.`,
        };
  }
  if (read.period === "last") {
    const rows = decided(db, folder, { limit: read.number });
    return { code: 0, text: fullList(rows, "The last decisions") };
  }
  if (read.period === "today") {
    const rows = decided(db, folder, { after: dayStart(now) - 1 });
    return { code: 0, text: fullList(rows, "Decisions today") };
  }
  if (read.period === "all") {
    const { asked, shownFrom } = periodMarks(db, folder);
    const rows = decided(db, folder, { after: shownFrom, until: asked });
    const title =
      asked === null
        ? "All decisions so far"
        : `Decisions from ${shownFrom === null ? "the start" : moment(shownFrom)} to ${moment(asked)}`;
    // Before the first plain `log` the list above holds everything, so nothing is newer.
    const newer =
      asked === null ? 0 : countDecided(db, folder, { after: asked });
    return {
      code: 0,
      text: [
        fullList(rows, title),
        ...(newer > 0 ? [`${newer} newer ${plural(newer)}: lead log`] : []),
      ].join("\n"),
    };
  }

  // The period is read and moved in one transaction, so no other command can move it in between.
  db.exec("BEGIN IMMEDIATE");
  let asked;
  let rows;
  let older;
  try {
    asked = periodMarks(db, folder).asked;
    rows = decided(db, folder, { after: asked, until: now });
    older = asked === null ? 0 : countDecided(db, folder, { until: asked });
    // Both ends move in one write, so `--all` can show this same period again.
    db.prepare(
      "UPDATE companies SET log_shown_from = log_asked_at, log_asked_at = ? WHERE folder = ?",
    ).run(now, folder);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  const small = rows.filter((row) => row.small === 1 && answerCounts(row));
  const other = rows.length - small.length;
  const since = asked === null ? "the start" : moment(asked);
  const title =
    rows.length === 0
      ? `No decisions since ${since}.`
      : small.length === 0
        ? `No small choices since ${since}.`
        : `Small choices since ${since}:`;
  return {
    code: 0,
    text: [
      title,
      ...small.flatMap(smallLines),
      ...(other > 0 ? [`${other} other ${plural(other)}: lead log --all`] : []),
      ...(older > 0
        ? [`${older} older ${plural(older)}: lead log --last <n>`]
        : []),
    ].join("\n"),
  };
}

/**
 * Where the last two plain `log` asks of a company ended.
 * @param {import("node:sqlite").DatabaseSync} db - The list.
 * @param {string} folder - The company folder.
 * @returns {{asked: number | null, shownFrom: number | null}} When the owner last asked, and when the ask before it was.
 */
function periodMarks(db, folder) {
  const row = db
    .prepare(
      "SELECT log_asked_at, log_shown_from FROM companies WHERE folder = ?",
    )
    .get(folder);
  return { asked: row.log_asked_at, shownFrom: row.log_shown_from };
}

/**
 * The decisions of a period, each with all its fields but with long texts cut.
 * @param {object[]} rows - The decisions.
 * @param {string} title - What the list covers.
 * @returns {string} The text.
 */
function fullList(rows, title) {
  if (rows.length === 0) return `${title}: none.`;
  return [
    `${title} (${rows.length}):`,
    ...rows.flatMap((row) => detailLines(row, FIELD_CUT)),
  ].join("\n");
}

/**
 * The word for decisions.
 * @param {number} count - How many.
 * @returns {string} "decision" or "decisions".
 */
function plural(count) {
  return count === 1 ? "decision" : "decisions";
}
