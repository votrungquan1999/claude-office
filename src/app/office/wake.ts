import {
  type OrderResponse,
  orderResponseSchema,
  type WakeAllRequest,
  type WakeAllResponse,
  type WakeRequest,
  wakeAllResponseSchema,
} from "@/shared/commands";
import { type OrderResult, postOrder } from "./post-order";

/** Server refusals that are not already plain sentences. */
const REFUSAL_TEXT: Record<string, string> = {
  unauthorized: "You are signed out. Sign in again.",
  "invalid request": "That employee cannot be woken.",
  "that employee cannot be woken":
    "That employee is running or already waking; it cannot be woken now.",
  "a wake for this employee is already on its way":
    "That employee is already being woken.",
};

/** What the wake request came to: the order to follow, or why it was refused. */
export type WakeResult = OrderResult<OrderResponse>;

/**
 * Sends one wake to the server.
 * @param request - The Mac and the session to wake.
 * @returns The order, or the refusal's text.
 */
export async function postWake(request: WakeRequest): Promise<WakeResult> {
  return postOrder(
    "/api/office/wake",
    request,
    orderResponseSchema,
    REFUSAL_TEXT,
    "Could not wake.",
  );
}

/**
 * Sends one Wake all to the server: one request carrying every conversation to wake.
 * @param request - The conversations.
 * @returns The orders written and the conversations refused, or the refusal's text.
 */
export async function postWakeAll(
  request: WakeAllRequest,
): Promise<OrderResult<WakeAllResponse>> {
  return postOrder(
    "/api/office/wake-all",
    request,
    wakeAllResponseSchema,
    REFUSAL_TEXT,
    "Could not wake.",
  );
}

/**
 * A Wake all refusal of one conversation in the words the card shows.
 * @param error - The server's reason.
 * @returns The sentence.
 */
export function wakeRefusalText(error: string): string {
  return REFUSAL_TEXT[error] ?? error;
}
