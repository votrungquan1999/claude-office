import { CleanupAction, type ImprovementDocument } from "@/shared/improvements";
import { CleanupRule } from "./CleanupRule";
import { OwnerAnswer } from "./OwnerAnswer";

const NUMBER_FORMAT = new Intl.NumberFormat("en-US");

/** What the page says after the owner's answer; the Mac never carries this list out by itself. */
const OUTCOME = {
  yes: "You said yes. No file changes by itself: tell a Claude session to carry this list out with your comments.",
  no: "You said no. The rules stay as they are.",
};

/** The groups of rules, the ones that change most first. */
const GROUPS: {
  title: string;
  holds: (rule: ImprovementDocument) => boolean;
}[] = [
  {
    title: "Removed",
    holds: (rule) => rule.line?.action === CleanupAction.Goes,
  },
  {
    title: "Merged into another rule",
    holds: (rule) => rule.line?.action === CleanupAction.Merged,
  },
  {
    title: "Kept, in new words",
    holds: (rule) =>
      rule.line?.action === CleanupAction.Stays && rule.newText !== undefined,
  },
  {
    title: "Kept as they are",
    holds: (rule) =>
      rule.line?.action === CleanupAction.Stays && rule.newText === undefined,
  },
];

interface CleanupListProps {
  item: ImprovementDocument;
  /** Its rules, in their order. */
  rules: ImprovementDocument[];
}

/**
 * The prepared list that shortens the rules: what it comes to, the copies that load twice, each rule in its group, and one answer for all of it.
 * @param props - The list and its rules.
 * @returns The content of the section.
 */
export function CleanupList({ item, rules }: CleanupListProps) {
  const scopes = item.list?.summary.scopes ?? [];
  const copies = item.list?.doubleCopies ?? [];
  const titles = new Map(rules.map((rule) => [rule.line?.id, rule.title]));
  return (
    <>
      <ul className="flex flex-col gap-4">
        {scopes.map((scope) => (
          <li key={scope.scope}>
            <span className="font-bold">{scope.scope}:</span>{" "}
            {NUMBER_FORMAT.format(scope.rulesBefore)} rules become{" "}
            {NUMBER_FORMAT.format(scope.rulesAfter)},{" "}
            {NUMBER_FORMAT.format(scope.wordsBefore)} words become{" "}
            {NUMBER_FORMAT.format(scope.wordsAfter)}
          </li>
        ))}
      </ul>
      {copies.length > 0 && (
        <details className="border-2 border-border px-10">
          <summary className="cursor-pointer py-10 font-bold">
            Copies that load a second time ({copies.length})
          </summary>
          <ul>
            {copies.map((copy) => (
              <li
                key={copy.what}
                className="flex flex-col gap-4 border-t-2 border-border py-8 wrap-anywhere"
              >
                <p>{copy.what}</p>
                <p className="text-xs">What to do: {copy.action}</p>
                <p className="text-xs text-text-muted">{copy.why}</p>
              </li>
            ))}
          </ul>
        </details>
      )}
      {GROUPS.map(({ title, holds }) => {
        const group = rules.filter(holds);
        if (group.length === 0) return null;
        return (
          <details key={title} className="border-2 border-border px-10">
            <summary className="cursor-pointer py-10 font-bold">
              {title} ({group.length})
            </summary>
            <ul>
              {group.map((rule) => (
                <CleanupRule
                  key={rule.itemId}
                  item={rule}
                  into={
                    rule.line?.into ? titles.get(rule.line.into) : undefined
                  }
                  onlyIn={
                    rule.line && rule.line.scopes.length < scopes.length
                      ? rule.line.scopes.join(", ")
                      : undefined
                  }
                />
              ))}
            </ul>
          </details>
        );
      })}
      <h3 className="font-bold">Your answer to the whole list</h3>
      <OwnerAnswer
        machineId={item.machineId}
        itemId={item.itemId}
        decision={item.decision}
        comment={item.comment}
        outcome={OUTCOME}
      />
    </>
  );
}
