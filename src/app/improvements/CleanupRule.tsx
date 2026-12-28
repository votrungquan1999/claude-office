"use client";

import { useState } from "react";
import type { ImprovementDocument } from "@/shared/improvements";
import { OwnerAnswer } from "./OwnerAnswer";
import { TextChange } from "./TextChange";

interface CleanupRuleProps {
  item: Omit<ImprovementDocument, "_id">;
  /** The title of the rule it is merged into. */
  into?: string;
  /** Where the rule holds, when that is not everywhere. */
  onlyIn?: string;
}

/**
 * One rule of the clean-up list: its title and the reason, with its words and a comment field folded below.
 * @param props - The rule and where it goes.
 * @returns A list row.
 */
export function CleanupRule({ item, into, onlyIn }: CleanupRuleProps) {
  const [comment, setComment] = useState(item.comment);
  return (
    <li className="border-t-2 border-border">
      <details>
        <summary className="cursor-pointer py-8 hover:bg-btn-hover">
          <span className="font-bold">{item.title}</span>
          {into && (
            <span className="block pl-24 text-xs">Goes into: {into}</span>
          )}
          <span className="block pl-24 text-xs text-text-muted">
            {item.cause}
          </span>
          {comment && (
            <span className="block pl-24 text-xs text-approve wrap-anywhere">
              Your comment: {comment}
            </span>
          )}
        </summary>
        <div className="flex flex-col gap-8 pb-12 pl-24">
          {onlyIn && (
            <p className="text-xs text-text-muted">Only in: {onlyIn}</p>
          )}
          <TextChange
            file={item.line?.source}
            oldText={item.oldText}
            newText={item.newText}
          />
          <OwnerAnswer
            machineId={item.machineId}
            itemId={item.itemId}
            comment={item.comment}
            onSaved={setComment}
          />
        </div>
      </details>
    </li>
  );
}
