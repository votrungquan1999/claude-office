#!/usr/bin/env node
// Holds an employee's prompt for its leader and prints the leader's answer, or tells the leader of a prompt it cannot answer; at the end of a leader's turn it can send the leader back to listen.
// Printing nothing and exiting 0 leaves the normal prompt to the owner and lets a turn end, so every failure ends that way, and never with exit 2.
import { statSync } from "node:fs";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";

/** Rounds in a row that may fail to reach the list before the script gives the prompt back. */
const MAX_FAILED_ROUNDS = 20;

/** Start times are compared with `ps` this often while holding; `kill(pid, 0)` covers the ticks between. */
const START_CHECK_MS = 10_000;

/** How long a stopped script looks for the result that Esc at the employee writes. */
const RESULT_AFTER_STOP_MS = 1000;

/** A path as one shell word: bare when it is plain, quoted otherwise. */
const shellWord = (path) =>
  /^[\w./-]+$/.test(path) ? path : `'${path.replaceAll("'", "'\\''")}'`;

/** Ends the script without output. */
const leave = () => process.exit(0);
process.on("uncaughtException", leave);
process.on("unhandledRejection", leave);

/** The folder after `--list`, when a trial run named one. */
function listArgument() {
  const at = process.argv.indexOf("--list");
  return at === -1 ? undefined : process.argv[at + 1];
}

/** Claude Code writes the whole input and closes it at once; anything slower or larger is not a prompt to hold. */
const STDIN_LIMIT_MS = 3000;
const STDIN_LIMIT_BYTES = 2 * 1024 * 1024;

/**
 * Reads all of stdin.
 * @returns {Promise<string | undefined>} The text, or undefined when it is too large or is not closed in time.
 */
function readStdin() {
  return new Promise((resolve) => {
    let raw = "";
    let bytes = 0;
    const timer = setTimeout(() => resolve(undefined), STDIN_LIMIT_MS);
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (chunk) => {
      raw += chunk;
      bytes += Buffer.byteLength(chunk);
      if (bytes > STDIN_LIMIT_BYTES) {
        clearTimeout(timer);
        resolve(undefined);
      }
    });
    process.stdin.on("end", () => {
      clearTimeout(timer);
      resolve(raw);
    });
    process.stdin.on("error", () => resolve(undefined));
  });
}

/**
 * Answers the end of a leader's turn; any failure lets the turn end, so a broken list never traps the leader.
 * @param {URL} code - The folder of the leader's code.
 * @param {string} home - The user's home folder.
 * @param {object} input - The hook's input.
 * @param {number} callerPid - The session's process.
 */
async function endOfTurn(code, home, input, callerPid) {
  const { listFolder, openList } = await import(`${code.href}db.mjs`);
  const list = listArgument();
  const db = openList(listFolder(home, list), 1000);
  if (!db) return;
  const { endOfTurn: check } = await import(`${code.href}listening.mjs`);
  const lead = fileURLToPath(new URL("lead.mjs", code));
  const command = `node ${shellWord(lead)}${list ? ` --list ${shellWord(list)}` : ""}`;
  const answer = await check(db, home, input, {
    callerPid,
    leadCommand: command,
  });
  // The line must be out before the script ends, or a pipe could lose it.
  if (answer) {
    await new Promise((resolve) =>
      process.stdout.write(`${JSON.stringify(answer)}\n`, resolve),
    );
  }
}

/**
 * Tells a session what belongs to the message that reaches it: an employee whether a message from another session comes from its leader, a leader which questions of the owner are over and that its own conversation is large.
 * @param {URL} code - The folder of the leader's code.
 * @param {string} home - The user's home folder.
 * @param {object} input - The hook's input.
 * @param {number} callerPid - The session's process.
 */
async function withMessage(code, home, input, callerPid) {
  const { listFolder, openList } = await import(`${code.href}db.mjs`);
  const db = openList(listFolder(home, listArgument()), 1000);
  if (!db) return;
  const { quietNewsAnswer } = await import(`${code.href}news.mjs`);
  let answer = quietNewsAnswer(db, home, input, callerPid);
  // Only a message from another session needs the look at who sent it.
  if (!answer && String(input.prompt).startsWith("<cross-session-message")) {
    const { handOverAnswer } = await import(`${code.href}handover.mjs`);
    answer = handOverAnswer(db, home, input, callerPid);
  }
  if (answer) {
    await new Promise((resolve) =>
      process.stdout.write(`${JSON.stringify(answer)}\n`, resolve),
    );
  }
}

try {
  const raw = await readStdin();
  if (raw === undefined) leave();
  const input = JSON.parse(raw);
  const callerPid = Number(process.env.CLAUDE_PID);
  // Without the session's process nothing can be told from an unattended run.
  if (!Number.isInteger(callerPid) || callerPid <= 0) leave();
  const home = homedir();
  const code = new URL("../leader-cli/", import.meta.url);
  if (input?.hook_event_name === "Stop") {
    await endOfTurn(code, home, input, callerPid);
    leave();
  }
  if (input?.hook_event_name === "UserPromptSubmit") {
    await withMessage(code, home, input, callerPid);
    leave();
  }
  const questions = await import(`${code.href}questions.mjs`);
  // Decided from the input alone, before the list is opened.
  if (!questions.mayHold(input)) leave();
  const { conversationEnd, followConversation } = await import(
    `${code.href}conversation.mjs`
  );
  // Taken before anything that waits: a call written after this place belongs to a prompt that is open now.
  const endAtStart = conversationEnd(input);
  const { listFile, listFolder, openList } = await import(`${code.href}db.mjs`);
  const sessions = await import(`${code.href}sessions.mjs`);
  const { followSessions } = await import(`${code.href}members.mjs`);
  const listPath = listFile(listFolder(home, listArgument()));
  /** The list file's identity, so a deleted, moved or replaced list is noticed: this script keeps the old one open and would hold for nothing. */
  const identity = () => {
    try {
      const { dev, ino } = statSync(listPath);
      return `${dev}:${ino}`;
    } catch {
      return undefined;
    }
  };
  // Read before the list is opened, so a change at that moment is noticed too.
  const listIdentity = identity();
  const db = openList(listFolder(home, listArgument()), 1000);
  if (!db) leave();

  // Tests shorten both waits through the environment.
  const pollMs = questions.envMs(
    process.env.OFFICE_WAIT_POLL_MS,
    questions.POLL_MS,
  );
  const gapMs = questions.envMs(
    process.env.OFFICE_WAIT_GAP_MS,
    questions.LISTENER_GAP_MS,
  );
  // Tests shorten how often the leader is looked at and how long it may be deaf.
  const readyMs = questions.envMs(process.env.OFFICE_WAIT_READY_MS, 2000);
  const deafMs = questions.envMs(
    process.env.OFFICE_WAIT_DEAF_MS,
    questions.LEADER_DEAF_MS,
  );
  const kind = questions.questionKind(input);
  // A multiple-choice prompt of an unknown shape is left to the owner.
  if (kind === undefined) leave();
  const caller = { pid: callerPid, sessionId: input.session_id };
  const company = (employee) =>
    db
      .prepare("SELECT * FROM companies WHERE folder = ?")
      .get(employee.company_folder);
  const leaderOf = (employee) =>
    db
      .prepare(
        "SELECT * FROM leaders WHERE company_folder = ? AND state = 'active'",
      )
      .get(employee.company_folder);

  // One look: who the employee is, whether the right is on and whether its leader can hear it.
  const look = () => {
    const employee = questions.findEmployee(db, home, caller);
    if (!employee) return undefined;
    const leader = leaderOf(employee);
    if (!leader || company(employee)?.[questions.RIGHT_OF[kind]] !== 1)
      return undefined;
    // The leader's own prompts are never held.
    if (leader.pid === callerPid) return undefined;
    const table = sessions.processInfo([
      callerPid,
      leader.pid,
      leader.listener_pid,
    ]);
    // Claude Code writes the session's file before any prompt; one that is missing or belongs to another conversation or process means this is not the employee's window.
    const own = sessions.readSessionFile(home, callerPid);
    if (
      own?.sessionId !== input.session_id ||
      !sessions.isRunning({ pid: callerPid, procStart: own.procStart }, table)
    ) {
      return undefined;
    }
    const readiness = questions.leaderReadiness(home, leader, table);
    return { employee, leader, table, readiness };
  };

  // A form or a sub-agent's prompt shows at the employee at once and nobody outside can answer it: the leader is only told, and the script ends.
  if (questions.showsAtEmployee(input)) {
    const known = look();
    if (known && known.readiness !== "not") {
      const { addLeaderNews } = await import(`${code.href}news.mjs`);
      const { employee, leader } = known;
      const name =
        sessions.readSessionFile(home, callerPid)?.name ||
        employee.name ||
        input.session_id;
      addLeaderNews(db, {
        leader,
        kind: "at_employee",
        text: questions.atEmployeeText(
          home,
          { name, pid: callerPid, cwd: input.cwd ?? employee.cwd },
          input,
          raw,
        ),
        now: Date.now(),
      });
    }
    leave();
  }

  let seen = look();
  const gapEnds = Date.now() + gapMs;
  // Only a leader that runs and is free is looked at again: a listening command may be about to start.
  while (seen?.readiness === "between" && Date.now() < gapEnds) {
    await new Promise((resolve) => setTimeout(resolve, 100));
    seen = look();
  }
  if (seen?.readiness !== "working") leave();

  const { employee, leader, table } = seen;
  const procStart = table.get(callerPid)?.started ?? "";
  // The record keeps the name the employee shows now, not the one from the hand-over.
  const name =
    sessions.readSessionFile(home, callerPid)?.name ||
    employee.name ||
    input.session_id;
  const asked = questions.insertQuestion(db, {
    employee: { ...employee, name },
    leader,
    input,
    raw,
    pid: callerPid,
    procStart,
    conversationEnd: endAtStart,
    now: Date.now(),
  });
  if (!asked) leave();

  /** The question's row as it is now. */
  const rowNow = () =>
    db.prepare("SELECT * FROM questions WHERE id = ?").get(asked.id);
  /** Closes the question without an answer, tells the leader when it knew of it, and ends. */
  const stop = (reason) => {
    try {
      questions.endQuestion(db, home, rowNow(), reason, Date.now());
    } finally {
      leave();
    }
  };
  // The conversation file says exactly which prompts were settled at the employee.
  const conversation = followConversation(input, endAtStart);
  let callsStored = false;
  /** Whether the result of this prompt is in the conversation file; the ids of its calls are kept once found. */
  const settledAtEmployee = () => {
    const calls = conversation?.calls();
    if (calls === undefined) return false;
    // Stored once: even a write that changes nothing locks the list for everybody else.
    if (!callsStored) {
      questions.storeCalls(db, asked.id, calls);
      callsStored = true;
    }
    return conversation.settled();
  };

  let timer;
  let stopped = false;
  // The reason is what happened to the employee, not which signal came: the same signals arrive when its window closes, when the owner presses Esc and when the time in the settings runs out.
  const stopBySignal = async () => {
    if (stopped) return;
    stopped = true;
    // Nobody reads the output of a stopped script, so no round may hand in an answer now.
    clearInterval(timer);
    const employeeRuns = () => {
      const started = sessions.processInfo([callerPid]).get(callerPid)?.started;
      return (
        started !== undefined && (procStart === "" || started === procStart)
      );
    };
    const lookUntil = Date.now() + RESULT_AFTER_STOP_MS;
    // After Esc the result is written in the same second as the stop; without a file there is nothing to wait for.
    while (conversation && employeeRuns()) {
      if (settledAtEmployee()) {
        questions.settleAtEmployee(db, asked.id, Date.now());
        leave();
      }
      if (Date.now() >= lookUntil) break;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    stop(employeeRuns() ? "time_ran_out" : "employee_gone");
  };
  for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"]) {
    process.on(signal, stopBySignal);
  }

  let lastStartCheck = Date.now();
  let lastReadyCheck = Date.now();
  let deafSince;
  let failedRounds = 0;
  /** One look at the question, the employee and the leader. */
  const round = () => {
    if (identity() !== listIdentity) leave();
    const row = rowNow();
    if (row.state === "answered") {
      // The owner may have settled it at the employee while the answer was on its way.
      if (settledAtEmployee()) {
        questions.settleAtEmployee(db, asked.id, Date.now());
        leave();
      }
      // A long line can take longer than one tick to go out, and a second copy would spoil it.
      clearInterval(timer);
      // Marked handed in only once the line has been written without an error.
      process.stdout.write(`${row.answer_json}\n`, (error) => {
        try {
          if (!error) questions.markHandedIn(db, asked.id, Date.now());
        } finally {
          leave();
        }
      });
      return;
    }
    if (row.state !== "open" && row.state !== "with_owner") leave();
    // A change of zero rows means the leader answered at the same moment: the next round prints it.
    if (
      settledAtEmployee() &&
      questions.settleAtEmployee(db, asked.id, Date.now()) === 1
    ) {
      leave();
    }
    if (!sessions.isAlive(callerPid)) stop("employee_gone");
    // The owner switched this kind off while the leader had not decided: the prompt stays at the employee.
    if (questions.releaseIfSwitchedOff(db, row, Date.now()) === 1) leave();
    const now = Date.now();
    // The wall clock decides, so a Mac that slept hands the question to the owner on waking.
    if (row.state === "open" && row.think_until <= now) {
      questions.passToOwner(db, home, row, "ten_minutes", now);
    }
    let current = db
      .prepare("SELECT * FROM leaders WHERE id = ? AND state = 'active'")
      .get(leader.id);
    if (!current || (current.pid !== null && !sessions.isAlive(current.pid))) {
      // A leader woken in a new window has the same conversation in a new process.
      followSessions(db, home, sessions.readProcessTable());
      current = db
        .prepare("SELECT * FROM leaders WHERE id = ? AND state = 'active'")
        .get(leader.id);
      if (
        !current ||
        (current.pid !== null && !sessions.isAlive(current.pid))
      ) {
        stop("leader_gone");
      }
    }
    if (row.state === "open" && now - lastReadyCheck >= readyMs) {
      lastReadyCheck = now;
      const table = sessions.processInfo([current.pid, current.listener_pid]);
      if (questions.leaderReadiness(home, current, table) === "working") {
        deafSince = undefined;
      } else {
        deafSince ??= now;
        if (now - deafSince >= deafMs) {
          questions.passToOwner(
            db,
            home,
            rowNow(),
            "leader_stopped",
            Date.now(),
          );
        }
      }
    }
    const own = sessions.readSessionFile(home, callerPid);
    if (own?.sessionId !== undefined && own.sessionId !== input.session_id) {
      stop("conversation_changed");
    }
    if (now - lastStartCheck >= START_CHECK_MS) {
      lastStartCheck = now;
      const started = sessions.processInfo([callerPid]).get(callerPid)?.started;
      if (started !== undefined && started !== procStart) stop("employee_gone");
    }
  };
  timer = setInterval(() => {
    try {
      round();
      failedRounds = 0;
    } catch {
      // A list that stays out of reach is given up, so a prompt is never held for nothing.
      failedRounds += 1;
      if (failedRounds >= MAX_FAILED_ROUNDS) stop("store_failed");
    }
  }, pollMs);
} catch {
  leave();
}
