import {
  type OrderResponse,
  orderResponseSchema,
  type StartLeaderRequest,
} from "@/shared/commands";
import { type OrderResult, postOrder } from "./post-order";

/** Server refusals that are not already plain sentences. */
const REFUSAL_TEXT: Record<string, string> = {
  unauthorized: "You are signed out. Sign in again.",
  "unknown folder": "The Mac does not know that folder any more.",
  "invalid request": "That company cannot have a leader.",
};

/**
 * Asks the server to start a company's leader.
 * @param request - The Mac and the company folder.
 * @returns The order, or the refusal's text.
 */
export async function postStartLeader(
  request: StartLeaderRequest,
): Promise<OrderResult<OrderResponse>> {
  return postOrder(
    "/api/office/leader",
    request,
    orderResponseSchema,
    REFUSAL_TEXT,
    "Could not start a leader.",
  );
}
