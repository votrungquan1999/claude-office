import { randomBytes } from "node:crypto";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { MongoClient } from "mongodb";
import { z } from "zod";
import { ensureIndexes } from "../src/db/indexes";
import { orderWake } from "../src/lib/owner-orders";
import { isWakeOnItsWay } from "../src/lib/wake-check";
import type { CommandDocument } from "../src/shared/commands";
import { readAgentCommit } from "./agent-code";
import {
  createCommandPoller,
  type DismissWaits,
  failInterrupted,
} from "./commands";
import { readComputerName } from "./computer-name";
import {
  type AgentFile,
  officeDir,
  readAgentFile,
  readMachineId,
  writeAgentFile,
} from "./config";
import { type FolderDocument, FolderRecorder, refreshFolders } from "./folders";
import { startHeartbeat } from "./heartbeat";
import { errorText } from "./helpers";
import {
  copyKanbanAccess,
  KanbanCards,
  readKanbanAccess,
} from "./kanban-cards";
import { startKanbanWatch } from "./kanban-watch";
import { cleanLaunchFiles, KeptDesks } from "./kept";
import { cleanAddonFiles } from "./leader/addon-files";
import { startCopying } from "./leader/copy";
import { isEndedLeader, readLeaderFacts } from "./leader/facts";
import { createImprover } from "./leader/improve";
import { createPageActions } from "./leader/page-actions";
import { OfficeStatusFile } from "./office-status";
import { readProcessStart } from "./process-start";
import {
  isRunning,
  type ProcessTable,
  readProcessTable,
  reconcileSessions,
  seedRunningSessions,
} from "./reconcile";
import { isRegistryReadable, listRegistry } from "./registry";
import { createRepoResolver } from "./repo-resolver";
import { startListener } from "./server";
import { LAUNCH_AGENT_LABEL } from "./setup/install-launchd";
import {
  createOsascriptControl,
  osascriptRunner,
  type TerminalControl,
} from "./terminal-control";
import {
  openInTerminal,
  sweepLaunchFiles,
  type TerminalOpener,
} from "./terminal-launch";
import { SessionTracker } from "./tracker";
import { readTrustMap } from "./trust";
import { createWriteWatchdog } from "./write-watchdog";
import { SessionWriter } from "./writer";

const packageJsonSchema = z.object({ version: z.string() });

/** The checkout this file was loaded from. */
const OWN_REPO_DIR = fileURLToPath(new URL("..", import.meta.url));

/** The version in the repo's package.json, which the agent runs from. */
function readPackageVersion(): string {
  const file = fileURLToPath(new URL("../package.json", import.meta.url));
  return packageJsonSchema.parse(JSON.parse(readFileSync(file, "utf8")))
    .version;
}

export interface AgentOptions {
  home: string;
  mongo: { uri: string; db: string };
  /** The Mac's label in the office; defaults to its computer name. */
  computerName?: string;
  now?: () => number;
  flushMs?: number;
  reorderMs?: number;
  /** How often the AI-Kanban folder is re-read, as a backstop for missed file events. */
  kanbanPollMs?: number;
  /** Longest wait for one AI-Kanban answer; 10 s when absent. */
  kanbanTimeoutMs?: number;
  maxOpsPerSecond?: number;
  /** How often running processes are checked against the registry. */
  reconcileMs?: number;
  /** How often this Mac's leader list is read. */
  leaderPollMs?: number;
  /** How long after the start the conversations are copied into the leader's list for the first time; 10 s when absent. */
  firstCopyMs?: number;
  /** How often they are copied after that; 5 minutes when absent. */
  copyMs?: number;
  /** How often the Mac says it is still here. */
  heartbeatMs?: number;
  /** How long without a successful database write before the agent gives up so the login job restarts it. */
  staleWriteMs?: number;
  /** Called once when the agent has gone stale; the default exits the process. */
  onStale?: () => void;
  /** Opens a script in a Terminal window; tests pass a recording fake. */
  terminalOpener?: TerminalOpener;
  /** How long the Terminal opener may take before the order fails; 30 s when absent. */
  openerTimeoutMs?: number;
  /** Finds, polls and closes Terminal windows; tests pass a fake. */
  terminalControl?: TerminalControl;
  /** How long after opening a window the agent keeps looking for its terminal device; 10 s when absent. */
  windowRecordMs?: number;
  /** The waits of a dismiss, shortened by tests. */
  dismissWaits?: Partial<DismissWaits>;
  /** Reads the process table for dismisses; `ps` when absent. */
  processTable?: () => Promise<ProcessTable>;
  /** The claude binary a hired window runs; found on the agent's PATH when absent. */
  claudePath?: string;
  /** The version the agent reports; read from package.json when absent. */
  agentVersion?: string;
  /** How often the web's orders are looked for. */
  commandPollMs?: number;
  /** The checkout the agent loaded its code from; the repo this file lives in when absent. */
  repoDir?: string;
  /** Whether launchd runs this agent; only then may it exit for a restart. Read from the environment when absent. */
  runByLaunchd?: boolean;
  /** Ends the process once the agent has stopped for a restart; the default exits so launchd starts it again. */
  onRestart?: () => void;
  /** How long a restart may take to drain before the agent exits anyway; 30 s when absent. */
  restartDeadlineMs?: number;
  log?: (message: string) => void;
}

export interface RunningAgent {
  port: number;
  flush(): Promise<void>;
  /** Applies buffered events and writes, without waiting for card-text lookups still running. */
  applyEvents(): Promise<void>;
  /** Checks every tracked session against the registry and the process table now. */
  reconcile(): Promise<void>;
  /** Stamps this Mac's last-seen time now. */
  heartbeat(): Promise<void>;
  /** Claims and runs this Mac's waiting orders now. */
  pollCommands(): Promise<void>;
  /** Takes the owner's answers to improvements and starts a run when one is due, and waits for that run to end. */
  improve(): Promise<void>;
  /** Gives up (see `onStale`) when no database write has succeeded for too long. */
  checkWriteHealth(): void;
  stop(): Promise<void>;
}

/**
 * Whether the process an `agent.json` names is still that agent: the pid exists and, when a start
 * time was recorded, it is the same process and not a later one that reused the pid.
 * @param previous - The address file a previous agent left.
 * @returns True when the agent may still be running.
 */
function isSameAgentAlive(previous: AgentFile): boolean {
  try {
    process.kill(previous.pid, 0);
  } catch {
    return false;
  }
  if (previous.procStart === undefined) return true;
  const current = readProcessStart(previous.pid);
  // Unreadable start time: assume it is the agent, so two agents never run at once.
  return current === undefined || current === previous.procStart;
}

/**
 * Starts the office agent for one Mac.
 * @param options - Where its home is, which database to write, and the injectable timings.
 * @returns A handle to flush and stop it.
 */
export async function startAgent(options: AgentOptions): Promise<RunningAgent> {
  const { home } = options;
  const previous = readAgentFile(home);
  if (previous && previous.pid !== process.pid && isSameAgentAlive(previous)) {
    throw new Error(
      `Another office agent is already running (pid ${previous.pid}).`,
    );
  }
  // Without the process list the agent would guess which sessions are alive, so it stops before touching the database; the login job retries.
  await readProcessTable().catch((error: unknown) => {
    throw new Error(
      `could not read the process list (ps failed: ${errorText(error)})`,
    );
  });
  // Both read once: `~/.claude.json` is large and neither changes while the agent runs.
  const machineId = readMachineId(home);
  const machineName = options.computerName ?? (await readComputerName());

  const client = new MongoClient(options.mongo.uri);
  await client.connect();
  const db = client.db(options.mongo.db);
  await ensureIndexes(db);

  const now = options.now ?? Date.now;
  const log = options.log ?? ((message: string) => console.error(message));
  const watchdog = createWriteWatchdog({
    now,
    limitMs: options.staleWriteMs ?? 5 * 60_000,
    onStale:
      options.onStale ??
      (() => {
        log(
          "claude-office agent: no database write for 5 minutes; exiting so the login job restarts it",
        );
        process.exit(1);
      }),
  });
  const writer = new SessionWriter(
    db.collection("sessions"),
    db.collection("steps"),
    {
      flushMs: options.flushMs ?? 1000,
      maxOpsPerSecond: options.maxOpsPerSecond ?? 20,
      now,
      log,
      onWriteOk: watchdog.markWrite,
    },
  );
  const kept = new KeptDesks();
  // Read once: the office's own copy of the AI-Kanban login, else Claude Code's, copied in
  let kanbanAccess = readKanbanAccess(home) ?? copyKanbanAccess(home);
  const officeStatus = new OfficeStatusFile(home, now);
  const tracker = new SessionTracker({
    officeStatus,
    onKeptMoved: (fromId, toId) => kept.moveKept(fromId, toId),
    log,
    home,
    machineId,
    machineName,
    reorderMs: options.reorderMs ?? 200,
    now,
    writer,
    repos: createRepoResolver(),
    kanbanCards: new KanbanCards({
      access: () => kanbanAccess,
      refresh: () => {
        kanbanAccess = copyKanbanAccess(home) ?? kanbanAccess;
        return kanbanAccess;
      },
      timeoutMs: options.kanbanTimeoutMs,
      log,
    }),
    folders: new FolderRecorder({
      folders: db.collection<FolderDocument>("folders"),
      machineId,
      log,
    }),
  });

  const kanban = startKanbanWatch({
    dir: join(home, ".claude", "kanban-session-state"),
    pollMs: options.kanbanPollMs ?? 5000,
    onCard: (sessionId, card) => tracker.setCard(sessionId, card),
  });

  // Read before the first beat overwrites it.
  const previousMachine = await db
    .collection("machines")
    .findOne({ machineId });
  let trustUnreadable = false;
  /** Reads the trust answers, saying so once per unreadable spell. */
  const readTrust = () => {
    const trust = readTrustMap(home);
    if (!trust && !trustUnreadable) {
      log(
        "claude-office agent: Claude Code's trust file is unreadable; folders show no trust warning",
      );
    }
    trustUnreadable = !trust;
    return trust;
  };
  // launchd names each job it starts in XPC_SERVICE_NAME; a Terminal-started agent inherits Terminal's own name.
  const runByLaunchd =
    options.runByLaunchd ?? process.env.XPC_SERVICE_NAME === LAUNCH_AGENT_LABEL;
  const agentCommit = await readAgentCommit(options.repoDir ?? OWN_REPO_DIR);
  const heartbeat = startHeartbeat({
    machines: db.collection("machines"),
    sessions: db.collection("sessions"),
    machineId,
    machineName,
    agentVersion: options.agentVersion ?? readPackageVersion(),
    startedByHand: !runByLaunchd,
    agentCommit,
    afterBeat: () =>
      refreshFolders(
        db.collection<FolderDocument>("folders"),
        machineId,
        readTrust(),
      ).catch((error: unknown) =>
        log(`folder check failed: ${errorText(error)}`),
      ),
    intervalMs: options.heartbeatMs ?? 60_000,
    log,
    onWriteOk: watchdog.markWrite,
  });
  await heartbeat.beat();

  /** Gives the tracker what the leader list says now; a list that cannot be read now changes nothing. */
  const refreshLeaders = () => {
    const facts = readLeaderFacts(home);
    if (facts) tracker.setLeaderFacts(facts);
  };
  // Before the seed, so a restart never publishes a leader or its employees without their mark.
  refreshLeaders();

  // Before the listener opens, so no hook event races the seed.
  await seedRunningSessions({
    home,
    machineId,
    sessions: db.collection("sessions"),
    tracker,
    now,
    lastSeenAt: previousMachine?.lastSeenAt,
  });

  // Checked on its own timer: a wedged connection never reports a failure, so nothing else would notice.
  const staleTimer = setInterval(watchdog.check, 30_000);
  staleTimer.unref();

  const leaderTimer = setInterval(refreshLeaders, options.leaderPollMs ?? 1000);
  leaderTimer.unref();

  /** The leaders the last check found asleep; empty at the start, so one that ended while the office program was off is woken too. */
  let asleepLeaders = new Set<string>();
  /** Orders the page's Wake once for each leader that ended without a dismiss; a dismissed one went home and is not found. */
  const wakeEndedLeaders = async (table: ProcessTable) => {
    // Read from the saved desks, because a wake is accepted only for a desk saved as not running.
    const rows = await db
      .collection<{ sessionId: string }>("sessions")
      .find({ machineId, leaderRole: "leader", notRunning: true })
      .toArray();
    // A desk is saved as not running when its conversation ends, which can be before its process is gone and also happens at /clear.
    const asleep = new Set(
      rows
        .map((row) => row.sessionId)
        .filter((sessionId) => isEndedLeader(home, sessionId, table, now())),
    );
    for (const sessionId of asleep) {
      if (asleepLeaders.has(sessionId)) continue;
      // Orders run one by one, and one that waited too long never runs, so the next leader's is given at a check after this one ended.
      if (await isWakeOnItsWay(db, { machineId })) {
        asleep.delete(sessionId);
        continue;
      }
      await orderWake(db, { machineId, sessionId });
    }
    asleepLeaders = asleep;
  };

  const reconcile = async () => {
    refreshLeaders();
    await reconcileSessions(home, tracker);
    // Claude Code has read the message by the time its window registers; a woken session still has its old process's dead entry, which says nothing about the new window.
    const table = await readProcessTable();
    const registered = new Set(
      listRegistry(home)
        .filter((entry) => isRunning(entry, table))
        .map((entry) => entry.sessionId),
    );
    cleanLaunchFiles(kept, home, registered);
    if (isRegistryReadable(home)) cleanAddonFiles(home, registered, now());
    await wakeEndedLeaders(table);
  };
  const reconcileTimer = setInterval(
    () =>
      // A failed pass (for example `ps` unavailable) is retried at the next tick.
      void reconcile().catch((error: unknown) =>
        log(`reconcile failed: ${errorText(error)}`),
      ),
    options.reconcileMs ?? 5000,
  );
  reconcileTimer.unref();

  // Turned off before the first poll reads it: a signal the previous agent exited for never restarts this one.
  const machines = db.collection("machines");
  await machines.updateOne(
    { machineId },
    { $set: { restartRequested: false } },
  );
  let restarting = false;
  /** Whether the owner asked for a restart this agent can do; one started by hand never exits for it. */
  const restartRequested = async () => {
    if (!runByLaunchd || restarting) return restarting;
    const machine = await machines.findOne(
      { machineId },
      { projection: { restartRequested: 1 } },
    );
    return machine?.restartRequested === true;
  };

  // Orders the previous run claimed are over: no window is opened late.
  const commands = db.collection<CommandDocument>("commands");
  await failInterrupted(commands, machineId);
  sweepLaunchFiles(home, (sessionId) => tracker.isKept(sessionId));
  const commandPoller = createCommandPoller({
    commands,
    sessions: db.collection("sessions"),
    folders: db.collection<FolderDocument>("folders"),
    machineId,
    home,
    tracker,
    kept,
    opener: options.terminalOpener ?? openInTerminal,
    openerTimeoutMs: options.openerTimeoutMs,
    claudePath: options.claudePath,
    terminalControl:
      options.terminalControl ??
      createOsascriptControl(
        osascriptRunner(options.dismissWaits?.controlLimitMs ?? 5000),
      ),
    dismissWaits: options.dismissWaits,
    processTable: options.processTable,
    windowRecordMs: options.windowRecordMs,
    reconcile,
    refreshLeaders,
    restartRequested,
    onRestartRequested: () => void restart(),
    now,
    log,
  });

  const token = randomBytes(24).toString("hex");
  const listener = await startListener(
    token,
    (body) => tracker.ingest(body),
    createPageActions(db, machineId, () => commandPoller.poll()),
  );
  writeAgentFile(home, {
    pid: process.pid,
    port: listener.port,
    token,
    procStart: readProcessStart(process.pid),
  });

  const improver = createImprover({
    home,
    cloud: db,
    machineId,
    claudePath: options.claudePath,
    now,
    log,
  });
  const stopCopying = startCopying({
    home,
    firstMs: options.firstCopyMs ?? 10_000,
    everyMs: options.copyMs ?? 5 * 60_000,
    // A run reads the copied record, so it is looked for right after a copy.
    afterCopy: () => void improver.look(),
    log,
  });

  /** Stops every timer, the listener and the database connection. */
  const stop = async () => {
    rmSync(join(officeDir(home), "agent.json"), { force: true });
    await listener.close();
    kanban.stop();
    clearInterval(reconcileTimer);
    clearInterval(leaderTimer);
    stopCopying();
    improver.stop();
    clearInterval(staleTimer);
    clearInterval(commandTimer);
    heartbeat.stop();
    tracker.stop();
    officeStatus.stop();
    writer.stop();
    await client.close();
  };

  /** Exits for a restart once the window lookups and pending writes are done, or at the deadline; launchd starts the new agent. */
  const restart = async () => {
    if (restarting) return;
    restarting = true;
    clearInterval(commandTimer);
    log(
      "claude-office agent: restart asked from the office; exiting so launchd starts it again",
    );
    let exited = false;
    /** Ends the process once, whether the drain or the deadline gets there first. */
    const exit = () => {
      if (exited) return;
      exited = true;
      clearTimeout(deadline);
      (options.onRestart ?? (() => process.exit(0)))();
    };
    // A stalled drain (for example a database that stops answering) would otherwise leave an agent that takes no orders and never exits.
    const deadline = setTimeout(exit, options.restartDeadlineMs ?? 30_000);
    deadline.unref();
    try {
      await commandPoller.idle();
      await tracker.flush();
      await stop();
    } finally {
      // Exits even when a last write fails: the new agent's start-up seed restores the states.
      exit();
    }
  };

  // Started last, so a poll that finds the signal on always has the restart to run.
  const commandTimer = setInterval(
    () =>
      void commandPoller
        .poll()
        .catch((error: unknown) =>
          log(`order poll failed: ${errorText(error)}`),
        ),
    options.commandPollMs ?? 1000,
  );
  commandTimer.unref();

  return {
    port: listener.port,
    applyEvents: () => tracker.flush(),
    async flush() {
      await tracker.flush();
      await tracker.settleChecks();
    },
    reconcile,
    pollCommands: async () => {
      await commandPoller.poll();
      await commandPoller.idle();
    },
    heartbeat: heartbeat.beat,
    improve: async () => {
      await improver.look();
      await improver.idle();
    },
    checkWriteHealth: watchdog.check,
    stop,
  };
}
