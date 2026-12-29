import {
  ImprovementDecision,
  type ImprovementDocument,
} from "@/shared/improvements";
import { PRIMARY_BUTTON, QUIET_BUTTON } from "./button-styles";
import { Fact } from "./Fact";

const RULES_PAGE = "/improvements/rules";

/** A number of rules as a bar beside the number. */
function RuleBar({
  share,
  text,
  color,
}: {
  share: number;
  text: string;
  color: string;
}) {
  return (
    <div className="flex items-center gap-12">
      <div className="max-w-[380px] flex-1" aria-hidden="true">
        <div className={`h-20 ${color}`} style={{ width: `${share * 100}%` }} />
      </div>
      <span className="w-[116px] shrink-0 whitespace-nowrap">{text}</span>
    </div>
  );
}

/**
 * The rules clean-up among the things that wait: what it comes to and the way to its list, or one line once it is answered.
 * @param props - The list, and how many of its lines are marked as worth a look.
 * @returns A list item.
 */
export function CleanupCard({
  item,
  looks,
}: {
  item: ImprovementDocument;
  looks: number;
}) {
  if (item.decision) {
    return (
      <li className="flex flex-wrap items-center gap-x-20 gap-y-4 border-2 border-border bg-bg px-20 py-12">
        <div className="min-w-0 flex-[999_1_380px]">
          <h3 className="font-bold">
            You said {item.decision}: {item.title}
          </h3>
          <p className="text-text-soft">
            {item.decision === ImprovementDecision.Yes
              ? "Nothing changes by itself: tell a Claude session to carry the list out."
              : "The rules stay as they are."}
          </p>
        </div>
        <a
          href={RULES_PAGE}
          className={`${QUIET_BUTTON} inline-flex items-center`}
        >
          Open the list
        </a>
      </li>
    );
  }
  const scope = item.list?.summary.scopes.at(0);
  return (
    <li className="flex flex-col gap-16 border-2 border-border bg-bg p-20">
      <div>
        <p className="text-2xs text-text-soft">
          Rules that every session loads
        </p>
        <h3 className="text-base leading-[1.35] font-bold">{item.title}</h3>
      </div>
      <Fact name="Why">{item.cause}</Fact>
      {scope && (
        <Fact name="Change">
          <div className="flex flex-col gap-8">
            <RuleBar
              share={1}
              text={`${scope.rulesBefore} rules now`}
              color="bg-pill-offline"
            />
            <RuleBar
              share={scope.rulesAfter / Math.max(1, scope.rulesBefore)}
              text={`${scope.rulesAfter} after`}
              color="bg-status-success"
            />
            <p className="text-2xs text-text-soft">Counted in {scope.scope}.</p>
          </div>
        </Fact>
      )}
      <div className="flex flex-wrap items-center gap-x-16 gap-y-8">
        <a
          href={RULES_PAGE}
          className={`${PRIMARY_BUTTON} inline-flex items-center`}
        >
          Read the list
        </a>
        {looks > 0 && (
          <p className="flex-[1_1_240px] text-text-soft">
            {looks === 1 ? "1 line is" : `${looks} lines are`} worth a look
            before you answer.
          </p>
        )}
      </div>
    </li>
  );
}
