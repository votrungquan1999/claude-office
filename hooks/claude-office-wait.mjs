#!/usr/bin/env node
// Holds an employee's prompt for its leader and prints the leader's answer.
// Printing nothing and exiting 0 leaves the normal prompt to the owner, so every failure ends that way, and never with exit 2.
import { homedir } from "node:os";

/** Start times are compared with `ps` this often while holding; `kill(pid, 0)` covers the ticks between. */
const START_CHECK_MS = 10_000;

/** Ends the script without output. */
const leave = () => process.exit(0);
process.on("uncaughtException", leave);
process.on("unhandledRejection", leave);

/** The folder after `--list`, when a trial run named one. */
function listArgument() {
  const at = process.argv.indexOf("--list");
  return at === -1 ? undefined : process.argv[at + 1];
}

/** Reads all of stdin. */
async function readStdin() {
  let raw = "";
  for await (const chunk of process.stdin) raw += chunk;
  return raw;
}

try {
  const raw = await readStdin();
  const input = JSON.parse(raw);
  if (
    input.hook_event_name !== "PermissionRequest" ||
    typeof input.session_id !== "string"
  ) {
    leave();
  }
  const callerPid = Number(process.env.CLAUDE_PID);
  // Without the session's process nothing can be told from an unattended run.
  if (!Number.isInteger(callerPid) || callerPid <= 0) leave();
  const home = homedir();
  const code = new URL("../leader-cli/", import.meta.url);
  const { conversationEnd, followConversation } = await import(
    `${code.href}conversation.mjs`
  );
  // Taken before anything that waits: a call written after this place belongs to a prompt that is open now.
  const endAtStart = conversationEnd(input);
  const { listFolder, openList } = await import(`${code.href}db.mjs`);
  const sessions = await import(`${code.href}sessions.mjs`);
  const questions = await import(`${code.href}questions.mjs`);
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
    const readiness = questions.leaderReadiness(home, leader, table);
    return { employee, leader, table, readiness };
  };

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
  const asked = questions.insertQuestion(db, home, {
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

  /** Closes the question without an answer and ends. */
  const stop = (reason) => {
    try {
      questions.closeQuestion(db, asked.id, reason, Date.now());
    } finally {
      leave();
    }
  };
  for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"]) {
    process.on(signal, () => stop("time_ran_out"));
  }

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

  let lastStartCheck = Date.now();
  const timer = setInterval(() => {
    try {
      const row = db
        .prepare("SELECT state, answer_json FROM questions WHERE id = ?")
        .get(asked.id);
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
      const now = Date.now();
      const current = db
        .prepare("SELECT * FROM leaders WHERE id = ? AND state = 'active'")
        .get(leader.id);
      if (
        !current ||
        (current.pid !== null && !sessions.isAlive(current.pid))
      ) {
        stop("leader_gone");
      }
      const own = sessions.readSessionFile(home, callerPid);
      if (own?.sessionId !== undefined && own.sessionId !== input.session_id) {
        stop("conversation_changed");
      }
      if (now - lastStartCheck >= START_CHECK_MS) {
        lastStartCheck = now;
        const started = sessions
          .processInfo([callerPid])
          .get(callerPid)?.started;
        if (started !== undefined && started !== procStart)
          stop("employee_gone");
      }
    } catch {
      stop("store_failed");
    }
  }, pollMs);
} catch {
  leave();
}
