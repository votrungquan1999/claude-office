"use client";

import { type ReactNode, useState } from "react";
import { CleanupAction, type ImprovementDocument } from "@/shared/improvements";
import { PageFrame } from "../PageFrame";
import { TextChange } from "../TextChange";
import { AnswerBar } from "./AnswerBar";
import { RuleRow } from "./RuleRow";
import { useLineComments } from "./use-line-comments";

const NUMBER_FORMAT = new Intl.NumberFormat("en-US");

interface RulesListProps {
  item: ImprovementDocument;
  /** Its rules, in their order. */
  rules: ImprovementDocument[];
}

/** One part of the list, shown alone. */
interface Part {
  name: string;
  about: string;
  count: number;
  content: ReactNode;
}

/** Puts rules with the same key together, the largest group first. */
function grouped(
  rules: ImprovementDocument[],
  keyOf: (rule: ImprovementDocument) => string,
): [string, ImprovementDocument[]][] {
  return [...Map.groupBy(rules, keyOf)].sort(
    ([, a], [, b]) => b.length - a.length,
  );
}

/** A framed list. */
function Rows({ children }: { children: ReactNode }) {
  return <ul className="border-2 border-border bg-bg">{children}</ul>;
}

/** Rules under what they have in common. */
function Group({
  title,
  about,
  text,
  children,
}: {
  title: string;
  about: string;
  text?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section aria-label={title} className="flex flex-col gap-8">
      <h2 className="text-base leading-[1.35] font-bold text-pretty wrap-anywhere">
        {title}
      </h2>
      {text}
      <p className="text-2xs text-text-soft">{about}</p>
      <Rows>{children}</Rows>
    </section>
  );
}

/** What the list comes to in each company. */
function Numbers({ item }: { item: ImprovementDocument }) {
  const cell = "border-b-2 border-border/60 py-8 pr-12 text-left font-normal";
  const change = (before: number, after: number) =>
    `${NUMBER_FORMAT.format(before)} to ${NUMBER_FORMAT.format(after)}`;
  return (
    <details>
      <summary className="min-h-[44px] cursor-pointer text-link underline underline-offset-4">
        The numbers per company
      </summary>
      <table className="w-full max-w-[620px] border-collapse">
        <thead className="text-2xs text-text-soft">
          <tr>
            {["Company", "Rules", "Words"].map((name) => (
              <th key={name} scope="col" className={cell}>
                {name}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {item.list?.summary.scopes.map((scope) => (
            <tr key={scope.scope}>
              <th scope="row" className={`${cell} wrap-anywhere`}>
                {scope.scope}
              </th>
              <td className={cell}>
                {change(scope.rulesBefore, scope.rulesAfter)}
              </td>
              <td className={cell}>
                {change(scope.wordsBefore, scope.wordsAfter)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </details>
  );
}

/**
 * The prepared list that shortens the rules: its parts one at a time, a comment for each rule, and one answer for all of it.
 * @param props - The list and its rules.
 * @returns The page.
 */
export function RulesList({ item, rules }: RulesListProps) {
  const [shown, setShown] = useState<string>();
  const comments = useLineComments(rules);
  const scopes = item.list?.summary.scopes ?? [];
  const copies = item.list?.doubleCopies ?? [];
  const byId = new Map(rules.map((rule) => [rule.line?.id, rule]));
  const count = (many: ImprovementDocument[]) =>
    many.length === 1 ? "1 rule" : `${many.length} rules`;
  const of = (action: CleanupAction) =>
    rules.filter((rule) => rule.line?.action === action);

  /** What the list does with a rule, for a part that holds rules of every kind. */
  const fateOf = ({ line, newText }: ImprovementDocument) => {
    if (line?.action === CleanupAction.Goes) return "Removed";
    if (line?.action === CleanupAction.Merged) {
      return `Merged into: ${byId.get(line.into ?? "")?.title ?? "another rule"}`;
    }
    return newText === undefined ? "Stays unchanged" : "Stays, in new words";
  };

  const row = (rule: ImprovementDocument, facts: string[], note?: string) => {
    const { line } = rule;
    const everywhere = !line || line.scopes.length >= scopes.length;
    return (
      <RuleRow
        key={rule.itemId}
        rule={rule}
        note={note}
        facts={
          everywhere ? facts : [...facts, `Only in ${line.scopes.join(", ")}`]
        }
        comment={comments.commentOn(rule)}
        onOpen={() => comments.open(rule)}
        onType={(text) => comments.type(rule, text)}
        onSave={() => void comments.save(rule)}
      />
    );
  };

  const looks = rules.filter((rule) => rule.line?.look);
  const goes = of(CleanupAction.Goes);
  const merged = of(CleanupAction.Merged);
  const stays = of(CleanupAction.Stays);
  const reworded = stays.filter((rule) => rule.newText !== undefined);
  const unchanged = stays.filter((rule) => rule.newText === undefined);
  const parts: Part[] = [
    {
      name: "Worth a look",
      about:
        "Start here. These change what a rule means, or you may see them differently.",
      count: looks.length,
      content: (
        <Rows>
          {looks.map((rule) => row(rule, [fateOf(rule)], rule.line?.look))}
        </Rows>
      ),
    },
    {
      name: "Removed",
      about: "Sorted by reason. These words go away.",
      count: goes.length,
      content: grouped(goes, (rule) => rule.cause).map(([reason, group]) => (
        <Group key={reason} title={reason} about={count(group)}>
          {group.map((rule) => row(rule, []))}
        </Group>
      )),
    },
    {
      name: "Merged",
      about:
        "Sorted by the rule that stays. The rules under it become part of it.",
      count: merged.length,
      content: grouped(merged, (rule) => rule.line?.into ?? "").map(
        ([into, group]) => {
          const kept = byId.get(into);
          return (
            <Group
              key={into}
              title={kept?.title ?? "Another rule"}
              text={
                kept && <TextChange newText={kept.newText ?? kept.oldText} />
              }
              about={`Takes in ${count(group)}`}
            >
              {group.map((rule) => row(rule, [rule.cause]))}
            </Group>
          );
        },
      ),
    },
    {
      name: "New words",
      about:
        "These rules stay, shorter or clearer. A small change is marked in the text; otherwise the new words come first and the old ones below.",
      count: reworded.length,
      content: <Rows>{reworded.map((rule) => row(rule, [rule.cause]))}</Rows>,
    },
    {
      name: "Unchanged",
      about: "These rules stay exactly as they are.",
      count: unchanged.length,
      content: <Rows>{unchanged.map((rule) => row(rule, [rule.cause]))}</Rows>,
    },
    {
      name: "Loaded twice",
      about: "Copies of the same rules that a session reads a second time.",
      count: copies.length,
      content: (
        <Rows>
          {copies.map((copy) => (
            <li
              key={copy.what}
              className="flex flex-col gap-4 border-t-2 border-border/60 px-20 py-16 first:border-t-0 wrap-anywhere"
            >
              <h3 className="font-bold">{copy.what}</h3>
              <p>{copy.action}</p>
              <p className="text-text-soft">{copy.why}</p>
            </li>
          ))}
        </Rows>
      ),
    },
  ].filter((part) => part.count > 0);
  const current = parts.find((part) => part.name === shown) ?? parts.at(0);

  return (
    <PageFrame
      back={{ href: "/improvements", label: "Back to Improvements" }}
      bar={
        <AnswerBar
          item={item}
          comments={comments.stored}
          failed={comments.failed}
        />
      }
    >
      <div className="flex flex-col gap-24">
        <header className="flex flex-col gap-12">
          <h1 className="font-pixel text-2xl">Rules clean-up</h1>
          <p className="max-w-[64ch]">
            Every session reads these rules before it starts. You give one
            answer for the whole list, and you can comment on any line.
          </p>
          <Numbers item={item} />
        </header>
        <nav aria-label="Parts of the list" className="flex flex-wrap gap-8">
          {parts.map(({ name, count }) => (
            <button
              key={name}
              type="button"
              aria-pressed={name === current?.name}
              onClick={() => setShown(name)}
              className={`min-h-[48px] cursor-pointer border-2 px-12 ${name === current?.name ? "border-accent-bright bg-active-bg" : "border-border bg-bg hover:bg-btn-hover"}`}
            >
              {name} <span className="font-bold">{count}</span>
            </button>
          ))}
        </nav>
        {/* The other parts stay in the page, so a half-written comment is not lost. */}
        {parts.map(({ name, about, content }) => (
          <div
            key={name}
            hidden={name !== current?.name}
            className="flex-col gap-24 not-[[hidden]]:flex"
          >
            <p className="max-w-[66ch] text-text-soft">{about}</p>
            {content}
          </div>
        ))}
      </div>
    </PageFrame>
  );
}
