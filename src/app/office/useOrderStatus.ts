import { useEffect, useRef, useState } from "react";
import {
  CommandFailReason,
  CommandStatus,
  NOT_SENT_AFTER_MS,
  orderStatusSchema,
} from "@/shared/commands";

/** How an order the owner gave is doing, as the screen shows it. */
export type OrderPhase =
  | { phase: "none" }
  | { phase: "pending" }
  | { phase: "done"; note?: string }
  | { phase: "failed"; reason: CommandFailReason; note?: string }
  | { phase: "notSent" }
  | { phase: "lostContact" }
  | { phase: "checkMac" };

const POLL_MS = 2000;
/** Without a good answer from the office for this long the owner is told contact was lost. */
const LOST_CONTACT_AFTER_MS = 35_000;
/** An order still claimed this long after it was given is far past a normal window launch. */
const CHECK_MAC_AFTER_MS = 120_000;

interface OrderCheck {
  /** Where the order settled; absent while it is still on its way. */
  next?: OrderPhase;
  /** Whether the office answered, which resets the silence time. */
  answered: boolean;
}

/**
 * Asks the office once how an order is doing.
 * @param orderId - The order.
 * @returns Where it settled, if it did, and whether the office answered.
 */
async function checkOrder(orderId: string): Promise<OrderCheck> {
  try {
    const response = await fetch(`/api/office/commands/${orderId}`);
    if (response.status === 404) {
      return { next: { phase: "notSent" }, answered: false };
    }
    if (!response.ok) return { answered: false };
    const order = orderStatusSchema.parse(await response.json());
    if (order.status === CommandStatus.Done) {
      return {
        next: { phase: "done", ...(order.note ? { note: order.note } : {}) },
        answered: true,
      };
    }
    if (order.status === CommandStatus.Failed) {
      return {
        next: {
          phase: "failed",
          reason: order.reason ?? CommandFailReason.LaunchFailed,
          ...(order.note ? { note: order.note } : {}),
        },
        answered: true,
      };
    }
    // Judged by the database clock, never the browser's.
    if (
      order.status === CommandStatus.Pending &&
      order.ageMs > NOT_SENT_AFTER_MS
    ) {
      return { next: { phase: "notSent" }, answered: true };
    }
    if (
      order.status === CommandStatus.Claimed &&
      order.ageMs > CHECK_MAC_AFTER_MS
    ) {
      return { next: { phase: "checkMac" }, answered: true };
    }
    return { answered: true };
  } catch {
    // A lost answer is retried; only the silence time ends the wait.
    return { answered: false };
  }
}

/**
 * Follows one order until it is done, failed or clearly never picked up.
 * @param orderId - The order to follow; null follows nothing.
 * @param onDone - Called once when the order is done.
 * @returns The order's phase.
 */
export function useOrderStatus(
  orderId: string | null,
  onDone?: () => void,
): OrderPhase {
  // Read at call time so a new callback never restarts the polling.
  const onDoneRef = useRef(onDone);
  onDoneRef.current = onDone;
  const [seen, setSeen] = useState<{ id: string; phase: OrderPhase } | null>(
    null,
  );
  useEffect(() => {
    if (!orderId) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let lastAnswerAt = Date.now();
    const show = (phase: OrderPhase) => {
      if (!stopped) setSeen({ id: orderId, phase });
    };
    const check = async () => {
      const answer = await checkOrder(orderId);
      if (answer.answered) lastAnswerAt = Date.now();
      let next = answer.next;
      if (!next && Date.now() - lastAnswerAt > LOST_CONTACT_AFTER_MS) {
        next = { phase: "lostContact" };
      }
      if (next) {
        show(next);
        if (next.phase === "done" && !stopped) onDoneRef.current?.();
        return;
      }
      show({ phase: "pending" });
      if (!stopped) timer = setTimeout(check, POLL_MS);
    };
    void check();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [orderId]);
  if (!orderId) return { phase: "none" };
  // An answer for an older order never shows under a newer one.
  return seen?.id === orderId ? seen.phase : { phase: "pending" };
}

/**
 * Follows many orders with one poll, so a Wake all of many sleepers does not start a poll per button.
 * @param orderIds - The orders to follow.
 * @returns Each order's phase; one not yet answered is pending.
 */
export function useOrderPhases(
  orderIds: readonly string[],
): ReadonlyMap<string, OrderPhase> {
  const [settled, setSettled] = useState<ReadonlyMap<string, OrderPhase>>(
    new Map(),
  );
  // A string key, so a new array with the same orders never restarts the poll
  const key = [...orderIds].sort().join(",");
  useEffect(() => {
    const waiting = key ? key.split(",") : [];
    if (waiting.length === 0) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const lastAnswerAt = new Map(waiting.map((id) => [id, Date.now()]));
    const check = async () => {
      const open = waiting.filter((id) => lastAnswerAt.has(id));
      const answers = await Promise.all(
        open.map(async (id) => [id, await checkOrder(id)] as const),
      );
      if (stopped) return;
      const ended = new Map<string, OrderPhase>();
      for (const [id, answer] of answers) {
        if (answer.answered) lastAnswerAt.set(id, Date.now());
        const silent =
          Date.now() - (lastAnswerAt.get(id) ?? 0) > LOST_CONTACT_AFTER_MS;
        const next =
          answer.next ?? (silent ? { phase: "lostContact" as const } : null);
        if (next) {
          ended.set(id, next);
          lastAnswerAt.delete(id);
        }
      }
      if (ended.size > 0) {
        setSettled((current) => new Map([...current, ...ended]));
      }
      if (lastAnswerAt.size > 0) timer = setTimeout(check, POLL_MS);
    };
    void check();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [key]);
  return new Map(
    orderIds.map((id) => [id, settled.get(id) ?? { phase: "pending" }]),
  );
}
