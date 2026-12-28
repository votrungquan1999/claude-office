"use client";

import { useState } from "react";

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
      <p role="status" className="text-xs">
        A new run starts within 5 minutes while the Mac is on. Reload this page
        later to see what came of it.
      </p>
    );
  }
  return (
    <>
      <button
        type="button"
        disabled={phase === "sending"}
        onClick={ask}
        className="min-h-[44px] self-start border-2 border-border bg-btn-bg px-16 hover:bg-btn-hover disabled:opacity-50"
      >
        Run now
      </button>
      {phase === "failed" && (
        <p role="alert" className="text-xs font-bold">
          That did not work. Reload the page and try again.
        </p>
      )}
    </>
  );
}
