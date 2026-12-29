"use client";

import { type ReactNode, useState } from "react";
import type { ImprovementDocument } from "@/shared/improvements";
import { ProposalCard } from "./ProposalCard";

interface WaitingListProps {
  /** The proposals the owner can answer, each with its company. */
  proposals: { item: ImprovementDocument; place: string }[];
  /** Whether the rules clean-up waits for an answer too. */
  cleanupWaits: boolean;
  /** List items that follow the proposals. */
  children: ReactNode;
}

/**
 * What needs the owner, with the number that still waits; an answered proposal keeps its place until the page is loaded again.
 * @param props - The proposals and what follows them.
 * @returns The section.
 */
export function WaitingList({
  proposals,
  cleanupWaits,
  children,
}: WaitingListProps) {
  const [answered, setAnswered] = useState<string[]>([]);
  const waiting =
    proposals.filter(
      ({ item }) => !item.decision && !answered.includes(item.itemId),
    ).length + (cleanupWaits ? 1 : 0);
  return (
    <section aria-label="Waiting for you" className="flex flex-col gap-16">
      <h2 className="flex items-center gap-12 text-lg font-bold">
        Waiting for you
        {waiting > 0 && (
          <span className="bg-room-waiting-for-you px-10 text-sm text-bg-dark">
            {waiting}
          </span>
        )}
      </h2>
      {waiting === 0 && (
        <div className="border-2 border-border bg-bg px-20 py-16">
          <p className="text-base font-bold">Nothing needs your answer.</p>
          <p className="text-text-soft">
            New proposals appear here after the next run.
          </p>
        </div>
      )}
      <ul className="flex flex-col gap-20">
        {proposals.map(({ item, place }) => (
          <ProposalCard
            key={item.itemId}
            item={item}
            place={place}
            onAnswered={() => setAnswered((known) => [...known, item.itemId])}
          />
        ))}
        {children}
      </ul>
    </section>
  );
}
