"use client";

import { useState } from "react";
import { PLAIN_BUTTON } from "./button-styles";

type Phase = "idle" | "sending" | "asked" | "failed";

/**
 * Asks a Mac for a new run now.
 * @param props - The Mac and whether it was asked already.
 * @returns The button and what came of it.
 */
export function RunNowButton({
  machineId,
  asked,
}: {
  machineId: string;
  asked: boolean;
}) {
  const [phase, setPhase] = useState<Phase>(asked ? "asked" : "idle");

  async function ask() {
    setPhase("sending");
    const response = await fetch("/api/office/improvements/run", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ machineId }),
    }).catch(() => null);
    setPhase(response?.ok ? "asked" : "failed");
  }

  if (phase === "asked") {
    return (
      <p role="status" className="max-w-[34ch] text-text-soft">
        A new run starts within 5 minutes, while the Mac is on. Reload this page
        later.
      </p>
    );
  }
  return (
    <div className="flex flex-col items-start gap-4">
      <button
        type="button"
        disabled={phase === "sending"}
        onClick={ask}
        className={PLAIN_BUTTON}
      >
        Run now
      </button>
      {phase === "failed" && (
        <p role="alert" className="font-bold">
          That did not work. Reload the page and try again.
        </p>
      )}
    </div>
  );
}
