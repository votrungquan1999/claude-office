import type { ReactNode } from "react";
import type { BoardGroups } from "@/shared/board";
import type { SessionDto } from "@/shared/session";
import type { BoardFoldState } from "./useBoardFolds";

interface NeedsYouSectionsProps {
  groups: Pick<BoardGroups, "needsYou" | "others">;
  /** Whether the first answer is in; before it no count or empty line shows. */
  answered: boolean;
  viewedKey: string;
  viewedName: string;
  folds: BoardFoldState;
  /** Draws one desk's row, opened by the given handler. */
  row: (session: SessionDto, select: (key: string) => void) => ReactNode;
  /** Opens a desk of the viewed company. */
  onSelect: (key: string) => void;
  /** Opens another company's desk in its own company. */
  onSelectOther: (key: string, homeKey: string) => void;
  /** Test id of another company's name in its heading. */
  otherNameTestId: string;
  /** The phone's wider side padding. */
  phone?: boolean;
}

interface CompanySectionProps {
  companyKey: string;
  name: string;
  /** Null before the first answer. */
  count: number | null;
  open: boolean;
  onToggle: () => void;
  nameTestId?: string;
  padding: string;
  /** A touch-sized heading, for the phone. */
  tall: boolean;
  children: ReactNode;
}

/**
 * One company's part of the Needs you lane: a heading button with its name and count that folds the rows below it.
 * @param props - The company, its count, the fold and the rows.
 * @returns The section.
 */
function CompanySection({
  companyKey,
  name,
  count,
  open,
  onToggle,
  nameTestId,
  padding,
  tall,
  children,
}: CompanySectionProps) {
  return (
    <section
      aria-label={name}
      data-testid="needs-you-company"
      data-company-key={companyKey}
    >
      <button
        type="button"
        aria-expanded={open}
        onClick={onToggle}
        className={`flex w-full items-center gap-8 py-6 text-left text-xs hover:bg-btn-hover ${padding} ${tall ? "min-h-44" : ""}`}
      >
        <span aria-hidden="true">{open ? "▼" : "▶"}</span>
        <span
          data-testid={nameTestId}
          className="min-w-0 font-bold break-words"
        >
          {name}
        </span>
        {count !== null && (
          <>
            {" "}
            <span className="shrink-0 bg-border px-6">{count}</span>
          </>
        )}
      </button>
      {open && children}
    </section>
  );
}

/**
 * The Needs you lane's rows in company sections: the viewed company first, then each other company, each folding to its heading.
 * @param props - The groups, the folds and the row drawer.
 * @returns The sections.
 */
export function NeedsYouSections({
  groups,
  answered,
  viewedKey,
  viewedName,
  folds,
  row,
  onSelect,
  onSelectOther,
  otherNameTestId,
  phone = false,
}: NeedsYouSectionsProps) {
  const padding = phone ? "px-12" : "px-8";
  return (
    <>
      <CompanySection
        companyKey={viewedKey}
        name={viewedName}
        count={answered ? groups.needsYou.length : null}
        open={folds.isOpen(viewedKey)}
        onToggle={() => folds.toggle(viewedKey)}
        padding={padding}
        tall={phone}
      >
        {groups.needsYou.length === 0 ? (
          answered && (
            <p className={`py-8 text-xs text-text-muted ${padding}`}>
              Nobody needs you
            </p>
          )
        ) : (
          <ul>{groups.needsYou.map((session) => row(session, onSelect))}</ul>
        )}
      </CompanySection>
      {groups.others.map((group) => (
        <CompanySection
          key={group.companyKey}
          companyKey={group.companyKey}
          name={group.companyName}
          count={group.rows.length}
          open={folds.isOpen(group.companyKey)}
          onToggle={() => folds.toggle(group.companyKey)}
          nameTestId={otherNameTestId}
          padding={padding}
          tall={phone}
        >
          <ul>
            {group.rows.map((session) =>
              row(session, (key) => onSelectOther(key, group.companyKey)),
            )}
          </ul>
        </CompanySection>
      ))}
    </>
  );
}
