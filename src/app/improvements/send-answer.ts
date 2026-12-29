import type { AnswerImprovementRequest } from "@/shared/improvements";

/**
 * Stores the owner's answer or comment for the Mac.
 * @param answer - The item, and the parts that changed.
 * @returns Whether it is stored.
 */
export async function sendAnswer(
  answer: AnswerImprovementRequest,
): Promise<boolean> {
  const response = await fetch("/api/office/improvements/answer", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(answer),
    // A comment that is on its way still arrives when the owner leaves the page.
    keepalive: true,
  }).catch(() => null);
  return response?.ok ?? false;
}
