import type { Db } from "mongodb";
import { z } from "zod";
import {
  DISMISS_WORDS,
  HIRE_WORDS,
  type OrderOutcomeWords,
  orderOutcomeText,
  WAKE_WORDS,
} from "../../src/app/office/order-outcome";
import {
  moveToIdle,
  moveToReview,
  nameEmployee,
  placeInList,
} from "../../src/lib/owner-moves";
import {
  askImprove,
  askRestart,
  orderDismiss,
  orderHire,
  orderWake,
} from "../../src/lib/owner-orders";
import { type SessionRow, toDto } from "../../src/lib/session-row";
import { ROOM_DISPLAY_NAMES, ROOM_OF_STATE } from "../../src/office/rooms";
import {
  type CommandDocument,
  CommandFailReason,
  CommandStatus,
  firstMessageSchema,
  MAX_FIRST_MESSAGE_CHARS,
  NOT_SENT_AFTER_MS,
} from "../../src/shared/commands";
import { buildCompanyTree, isWithin } from "../../src/shared/companies";
import { employeeName } from "../../src/shared/employee-name";
import { leaderHireMessage } from "../../src/shared/leader-hire.mjs";
import {
  moveTo,
  ordinal,
  placeOf,
  sortByListOrder,
} from "../../src/shared/list-order";
import {
  canMoveToIdle,
  canMoveToReview,
  isSleeping,
  OWNER_NAME_MAX_LENGTH,
  type SessionDto,
  sessionKey,
} from "../../src/shared/session";
import type { FolderDocument } from "../folders";
import { sleep } from "../helpers";

/** What the leader's commands may ask of the page: each action does what one of the owner's own buttons does. */
const pageActionSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("rooms") }),
  z.object({
    action: z.literal("room"),
    sessionId: z.string(),
    to: z.enum(["idle", "review"]),
  }),
  z.object({
    action: z.literal("place"),
    sessionId: z.string(),
    to: z.enum(["top", "bottom", "before", "after"]),
    /** The employee it goes before or after. */
    otherId: z.string().optional(),
  }),
  z.object({
    action: z.literal("name"),
    sessionId: z.string(),
    name: z.string(),
  }),
  z.object({ action: z.literal("absent"), company: z.string() }),
  z.object({
    action: z.literal("hire"),
    /** The leader's company folder. */
    company: z.string(),
    folder: z.string(),
    leaderName: z.string(),
    message: z.string(),
  }),
  z.object({ action: z.literal("wake"), sessionId: z.string() }),
  z.object({ action: z.literal("dismiss"), sessionId: z.string() }),
  z.object({ action: z.literal("restart") }),
  z.object({ action: z.literal("improve") }),
]);

type PageAction = z.infer<typeof pageActionSchema>;

/** What an action came to: whether it was done, and the fact in one sentence. */
export interface ActionReply {
  done: boolean;
  text: string;
}

/** How the page shows one conversation. */
export interface PageDesk {
  room: string;
  since?: string;
  ownerName?: string;
}

/** An employee whose conversation is not open: asleep at its desk or gone home. */
export interface AbsentDesk {
  sessionId: string;
  name: string;
  /** The conversation's own name, when it has one. */
  ownName?: string;
  cwd: string;
  bridgeSessionId?: string;
  room: string;
  since?: string;
}

/** The room the page shows a desk in, in the page's own words. */
function roomOf(session: SessionDto): string {
  if (session.state === "wentHome") return "Went home";
  if (isSleeping(session)) return "Asleep";
  const room = ROOM_OF_STATE[session.state];
  return room ? ROOM_DISPLAY_NAMES[room] : session.state;
}

/**
 * Runs the leader's page actions against the office's database, by the page's own rules.
 * @param db - The office's database.
 * @param machineId - This Mac; the leader's employees all run on it.
 * @param runOrders - Runs this Mac's waiting orders and resolves when none is left.
 * @returns A function that takes one action as it was posted and answers it; undefined for an action it does not know.
 */
export function createPageActions(
  db: Db,
  machineId: string,
  runOrders: () => Promise<void>,
) {
  const sessions = db.collection<SessionRow>("sessions");

  /** A desk as the page shows it now. */
  const readDesk = async (sessionId: string) => {
    const row = await sessions.findOne({ machineId, sessionId });
    return row ? toDto(row) : undefined;
  };

  /** The live rows of a desk's company in the order of the owner's list. */
  const listOf = async (desk: SessionDto): Promise<SessionDto[]> => {
    const live = (
      await sessions.find({ endedAt: { $exists: false } }).toArray()
    ).map(toDto);
    const folders = await db
      .collection<FolderDocument>("folders")
      .find({})
      .toArray();
    const machines = await db
      .collection<{ machineId: string }>("machines")
      .find({})
      .toArray();
    const tree = buildCompanyTree({
      folders,
      sessions: live,
      machineIds: new Set(
        [...live, ...machines].map((record) => record.machineId),
      ),
    });
    const company = tree.companyOf(desk)?.companyKey;
    return sortByListOrder(
      live.filter((row) => tree.companyOf(row)?.companyKey === company),
    );
  };

  /** Moves a desk to another room, as the page's Move to Idle and Move to Review do. */
  const moveRoom = async (
    desk: SessionDto,
    to: "idle" | "review",
  ): Promise<ActionReply> => {
    const name = employeeName(desk);
    const target = to === "idle" ? "Idle" : "Review";
    if (desk.state === to) {
      return { done: true, text: `${name} is in ${target} already.` };
    }
    const allowed = to === "idle" ? canMoveToIdle(desk) : canMoveToReview(desk);
    if (!allowed || !desk.stateSince) {
      return {
        done: false,
        text: `${name} is in ${roomOf(desk)}${desk.stillRunning ? " and still working" : ""}: the page cannot move it to ${target} from there.`,
      };
    }
    const seen = {
      machineId,
      sessionId: desk.sessionId,
      stateSince: desk.stateSince,
    };
    const marked =
      to === "idle"
        ? await moveToIdle(db, [
            {
              ...seen,
              ...(desk.state === "working"
                ? { activityAt: desk.activityAt }
                : {}),
            },
          ])
        : await moveToReview(db, seen);
    if (marked === 0) {
      const now = await readDesk(desk.sessionId);
      return {
        done: false,
        text: `${name} went on in the meantime, so nothing was moved${now ? `; it is in ${roomOf(now)} now` : ""}.`,
      };
    }
    return {
      done: true,
      text: `${name} is in ${target} now, moved from ${roomOf(desk)}.`,
    };
  };

  /** Gives a desk another place in the owner's list, as a drag or the card's buttons do. */
  const movePlace = async (
    desk: SessionDto,
    { to, otherId }: Extract<PageAction, { action: "place" }>,
  ): Promise<ActionReply> => {
    const name = employeeName(desk);
    const rows = await listOf(desk);
    const key = sessionKey(desk);
    const others = rows.filter((row) => sessionKey(row) !== key);
    if (others.length === rows.length) {
      return { done: false, text: `${name} went home: it is in no list.` };
    }
    let index = to === "top" ? 0 : others.length;
    if (to === "before" || to === "after") {
      const at = others.findIndex((row) => row.sessionId === otherId);
      if (at < 0) {
        return {
          done: false,
          text: "The other employee is not in the same list, so nothing was moved.",
        };
      }
      index = to === "before" ? at : at + 1;
    }
    const places = moveTo(rows, key, index);
    if (places.length > 0) await placeInList(db, places);
    const place = placeOf(await listOf(desk), key);
    return {
      done: true,
      text: `${name} is ${place ? `${ordinal(place.index + 1)} of ${place.total}` : "placed"} in the owner's list${places.length > 0 ? " now" : " already"}.`,
    };
  };

  /** Gives a desk a name, as the page's rename does; an empty one takes the given name away. */
  const rename = async (
    desk: SessionDto,
    name: string,
  ): Promise<ActionReply> => {
    if (name.trim().length > OWNER_NAME_MAX_LENGTH) {
      return {
        done: false,
        text: `The page takes names of at most ${OWNER_NAME_MAX_LENGTH} characters; this one has ${name.trim().length}.`,
      };
    }
    await nameEmployee(db, {
      machineId,
      sessionId: desk.sessionId,
      name: name.trim(),
    });
    const now = (await readDesk(desk.sessionId)) ?? desk;
    return {
      done: true,
      text: `${employeeName(desk)} is called "${employeeName(now)}" on the page now${name.trim() ? "" : ", its automatic name"}.`,
    };
  };

  /** How the page shows every desk of this Mac. */
  const rooms = async (): Promise<{ desks: Record<string, PageDesk> }> => {
    const live = await sessions
      .find({ machineId, endedAt: { $exists: false } })
      .toArray();
    return {
      desks: Object.fromEntries(
        live.map(toDto).map((desk): [string, PageDesk] => [
          desk.sessionId,
          {
            room: roomOf(desk),
            ...(desk.stateSince ? { since: desk.stateSince } : {}),
            ...(desk.ownerName ? { ownerName: desk.ownerName } : {}),
          },
        ]),
      ),
    };
  };

  /** The sleeping and went-home employees of a company on this Mac, the latest first, as the page offers them to wake. */
  const absent = async (company: string): Promise<{ desks: AbsentDesk[] }> => {
    const rows = await sessions
      .find({
        machineId,
        $or: [{ notRunning: true }, { state: "wentHome", hadPrompt: true }],
      })
      .toArray();
    const left = (desk: SessionDto) => desk.endedAt ?? desk.stateSince;
    return {
      desks: rows
        .map(toDto)
        .filter((desk) => isWithin(company, desk.startCwd ?? desk.cwd))
        .sort(
          (a, b) =>
            (left(b) ?? "").localeCompare(left(a) ?? "") ||
            a.sessionId.localeCompare(b.sessionId),
        )
        .map((desk) => ({
          sessionId: desk.sessionId,
          name: employeeName(desk),
          ownName: desk.deskName,
          cwd: desk.cwd,
          bridgeSessionId: desk.bridgeSessionId,
          room: roomOf(desk),
          since: left(desk),
        })),
    };
  };

  /** The page's warning for a folder Claude Code asks about at the Mac first. */
  const trustNote = async (path: string): Promise<string> => {
    const folder = await db
      .collection<FolderDocument>("folders")
      .findOne({ machineId, path });
    return folder?.cliTrusted === false
      ? " Claude Code has not trusted this folder yet: the employee waits at the Mac until the owner trusts it there."
      : "";
  };

  /** Runs an order that was just written and says how it ended, in the page's words. */
  const finish = async (
    orderId: string,
    words: OrderOutcomeWords,
  ): Promise<ActionReply> => {
    const givenAt = Date.now();
    for (;;) {
      await runOrders();
      const order = await db
        .collection<CommandDocument>("commands")
        .findOne({ _id: orderId });
      const note = order?.note;
      if (order?.status === CommandStatus.Done) {
        return { done: true, text: note ?? "" };
      }
      if (order?.status === CommandStatus.Failed) {
        const reason = order.reason ?? CommandFailReason.LaunchFailed;
        const text = orderOutcomeText({ phase: "failed", reason, note }, words);
        return { done: false, text: text ?? "" };
      }
      // Orders wait while the office program is about to restart, and one this old is never run.
      if (Date.now() - givenAt > NOT_SENT_AFTER_MS) {
        const text = orderOutcomeText({ phase: "notSent" }, words);
        return { done: false, text: text ?? "" };
      }
      await sleep(200);
    }
  };

  /** Hires an employee for the leader, as the page's Hire does. */
  const hire = async ({
    company,
    folder,
    leaderName,
    message,
  }: Extract<PageAction, { action: "hire" }>): Promise<ActionReply> => {
    const firstMessage = leaderHireMessage(leaderName, message);
    if (!firstMessageSchema.safeParse(firstMessage).success) {
      return {
        done: false,
        text: `Not hired: a first message may be at most ${MAX_FIRST_MESSAGE_CHARS.toLocaleString("en-US")} characters.`,
      };
    }
    const order = isWithin(company, folder)
      ? await orderHire(db, { machineId, folder, firstMessage, byLeader: true })
      : { error: "outside the company" };
    if ("error" in order) {
      const known = await db
        .collection<FolderDocument>("folders")
        .find({ machineId, existsOnMac: { $ne: false } })
        .sort({ path: 1 })
        .toArray();
      const inside = known
        .map(({ path }) => path)
        .filter((path) => isWithin(company, path));
      return {
        done: false,
        text: `Not hired: ${folder} is not a folder of this company that the office knows on this Mac. It knows: ${inside.join(", ") || "none"}.`,
      };
    }
    const ended = await finish(order.orderId, HIRE_WORDS);
    return ended.done
      ? {
          done: true,
          text: `Hired: a new employee in ${folder}, id ${order.sessionId.slice(0, 8)}. Its window opened with your message, and it is yours.${await trustNote(folder)}`,
        }
      : { done: false, text: `Not hired. ${ended.text}` };
  };

  /** Wakes a sleeping or went-home employee, as the page's Wake does; it is the leader's afterwards. */
  const wake = async (desk: SessionDto): Promise<ActionReply> => {
    const name = employeeName(desk);
    const { sessionId } = desk;
    const order = await orderWake(db, { machineId, sessionId, byLeader: true });
    if ("error" in order) {
      return {
        done: false,
        text: `Not woken: ${order.error}. ${name} is in ${roomOf(desk)}.`,
      };
    }
    const ended = await finish(order.orderId, WAKE_WORDS);
    return ended.done
      ? {
          done: true,
          text: `Woke ${name}: a window opened with its conversation, and it is yours.${await trustNote(desk.startCwd ?? desk.cwd)}`,
        }
      : ended;
  };

  /** Dismisses an employee, as the page's Dismiss does once its warning is confirmed. */
  const dismiss = async (desk: SessionDto): Promise<ActionReply> => {
    const name = employeeName(desk);
    const { sessionId } = desk;
    const order = await orderDismiss(db, {
      machineId,
      sessionId,
      endRunning: true,
    });
    if ("error" in order) {
      return {
        done: false,
        text:
          desk.state === "wentHome"
            ? `${name} went home already.`
            : `Not dismissed: ${order.error}. The office did not open its window; it is in ${roomOf(desk)}.`,
      };
    }
    const ended = await finish(order.orderId, DISMISS_WORDS);
    return ended.done
      ? {
          done: true,
          text: `Dismissed ${name}.${ended.text ? ` The page tells the owner: "${ended.text}"` : ""}`,
        }
      : ended;
  };

  return async (body: unknown) => {
    const parsed = pageActionSchema.safeParse(body);
    if (!parsed.success) return undefined;
    const action = parsed.data;
    if (action.action === "rooms") return rooms();
    if (action.action === "absent") return absent(action.company);
    if (action.action === "hire") return hire(action);
    if (action.action === "restart") {
      const refusal = await askRestart(db, machineId);
      return {
        done: !refusal,
        text: refusal ? `Not restarted: ${refusal}` : "",
      };
    }
    if (action.action === "improve") {
      const done = await askImprove(db, machineId);
      return {
        done,
        text: done
          ? "Asked for: the office program starts the run within 5 minutes, or once a run that is on now has ended."
          : "Not asked for: the office does not know this Mac.",
      };
    }
    const desk = await readDesk(action.sessionId);
    if (!desk) {
      return {
        done: false,
        text: "The office page does not show this employee.",
      };
    }
    switch (action.action) {
      case "room":
        return moveRoom(desk, action.to);
      case "place":
        return movePlace(desk, action);
      case "name":
        return rename(desk, action.name);
      case "wake":
        return wake(desk);
      case "dismiss":
        return dismiss(desk);
    }
  };
}
