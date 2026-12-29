import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { getDb } from "@/db/mongo";
import { requireOwner } from "@/lib/require-owner";
import type { FolderDto } from "@/shared/folders";
import {
  ImprovementDecision,
  type ImprovementDocument,
  ImprovementKind,
  ImprovementState,
  type ImproveRun,
  ImproveRunState,
} from "@/shared/improvements";
import { ChangeRow } from "./ChangeRow";
import { CleanupCard } from "./CleanupCard";
import { Fact, Words } from "./Fact";
import { LocalTime } from "./LocalTime";
import { PageFrame } from "./PageFrame";
import { ProposalCard } from "./ProposalCard";
import { RunNowButton } from "./RunNowButton";
import { readCleanup, readImprovements } from "./read-improvements";
import { TextChange } from "./TextChange";
import { WaitingList } from "./WaitingList";

/** A Mac that has run at least once. */
interface MacRow {
  machineId: string;
  machineName: string;
  improveRun: ImproveRun;
  improveRequested?: boolean;
}

/** Reads what the page shows. */
async function readPage() {
  const db = await getDb();
  const [items, cleanup, looks, macs, folders] = await Promise.all([
    readImprovements([ImprovementKind.Proposal, ImprovementKind.Notes]),
    readCleanup(),
    db
      .collection<ImprovementDocument>("improvements")
      .find(
        { "line.look": { $exists: true } },
        { projection: { "line.listId": 1 } },
      )
      .toArray(),
    db
      .collection<MacRow>("machines")
      .find({ improveRun: { $exists: true } })
      .sort({ machineName: 1, machineId: 1 })
      .toArray(),
    db.collection<FolderDto>("folders").find({}).toArray(),
  ]);
  return {
    items,
    cleanup,
    looks: looks.filter((rule) => rule.line?.listId === cleanup?.itemId).length,
    macs,
    folders,
  };
}

/** How a Mac's last run went, in one line. */
function LastRun({ run }: { run: ImproveRun }) {
  if (run.state === ImproveRunState.Running) {
    return (
      <p className="text-text-soft">
        A run started on <LocalTime at={run.startedAt} /> and still works.
      </p>
    );
  }
  if (run.state === ImproveRunState.Failed) {
    return (
      <p className="font-bold text-warning wrap-anywhere">
        Last run: <LocalTime at={run.startedAt} />, failed. {run.problem}
      </p>
    );
  }
  return (
    <p className="text-text-soft">
      Last run: <LocalTime at={run.startedAt} />, went well. The next one starts
      by itself a day later, while the Mac is on.
    </p>
  );
}

/** What a run looked at and left as it is, folded: its lines as a list, and any other text as it stands. */
function LeftAlone({ text, macName }: { text: string; macName?: string }) {
  const lines = text.split("\n").filter((line) => line.trim());
  return (
    <details>
      <summary className="min-h-[44px] cursor-pointer text-link underline underline-offset-4">
        What the last run looked at and left as it is
        {macName && ` on ${macName}`}
      </summary>
      <ul className="flex max-w-[72ch] flex-col gap-8 pt-8 wrap-anywhere">
        {lines.map((line) => {
          const point = /^\s*[-*]\s+/.exec(line);
          return (
            <li key={line} className={point ? "ml-20 list-disc" : ""}>
              {line.slice(point?.[0].length ?? 0)}
            </li>
          );
        })}
      </ul>
    </details>
  );
}

/**
 * Where the owner reads what the daily run found in their corrections, answers its proposals and starts a run.
 * @returns The page.
 */
export default async function ImprovementsPage() {
  if (!(await requireOwner(await headers()))) {
    redirect("/sign-in?next=%2Fimprovements");
  }
  const { items, cleanup, looks, macs, folders } = await readPage();

  /** The company as the office calls it, with its Mac when there are several. */
  const placeOf = ({ machineId, company }: ImprovementDocument) => {
    const folder = folders.find(
      (known) => known.machineId === machineId && known.path === company,
    );
    const mac = macs.find((known) => known.machineId === machineId);
    return [
      company
        ? (folder?.displayName ?? company.split("/").at(-1))
        : "For more than one company",
      macs.length > 1 && mac?.machineName,
    ]
      .filter(Boolean)
      .join(" · ");
  };

  const proposals = items.filter(
    (item) => item.kind === ImprovementKind.Proposal,
  );
  const withState = (state: ImprovementState) =>
    proposals.filter((item) => item.state === state);
  const open = withState(ImprovementState.Open);
  const refused = open.filter(
    (item) => item.decision === ImprovementDecision.No,
  );
  const made = withState(ImprovementState.Made);
  const finished = made.length + refused.length;
  const notes = Map.groupBy(
    items.filter((item) => item.kind === ImprovementKind.Notes),
    (item) => `${item.machineId} ${item.company}`,
  );

  return (
    <PageFrame back={{ href: "/", label: "Back to the office" }}>
      <div className="flex flex-col gap-40">
        <header className="flex flex-col gap-12">
          <h1 className="font-pixel text-2xl">Improvements</h1>
          <p className="max-w-[62ch]">
            Once a day Claude looks at where you had to correct a leader or an
            employee, and fixes the cause.
          </p>
          {macs.length === 0 && (
            <p className="text-text-soft">
              No run yet. The first one starts by itself on a Mac that has a
              leader.
            </p>
          )}
          {macs.map((mac) => (
            <div
              key={mac.machineId}
              className="flex flex-wrap items-center justify-between gap-x-24 gap-y-8"
            >
              <div className="min-w-0 flex-[999_1_400px]">
                {macs.length > 1 && (
                  <h2 className="font-bold">{mac.machineName}</h2>
                )}
                <LastRun run={mac.improveRun} />
              </div>
              {mac.improveRun.state !== ImproveRunState.Running && (
                <RunNowButton
                  machineId={mac.machineId}
                  asked={mac.improveRequested === true}
                />
              )}
            </div>
          ))}
        </header>

        <WaitingList
          proposals={open
            .filter((item) => !refused.includes(item))
            .map((item) => ({ item, place: placeOf(item) }))}
          cleanupWaits={cleanup !== undefined && !cleanup.decision}
        >
          {withState(ImprovementState.NotMade).map((item) => (
            <li
              key={item.itemId}
              className="flex flex-col gap-16 border-2 border-warning bg-bg p-20"
            >
              <div>
                <p className="text-2xs font-bold text-warning">
                  You said yes, but it was not made
                </p>
                <p className="text-2xs text-text-soft">{placeOf(item)}</p>
                <h3 className="text-base leading-[1.35] font-bold text-pretty">
                  {item.title}
                </h3>
              </div>
              <Fact name="Why not">{item.note}</Fact>
              <Fact name="What now">
                <p>Tell a Claude session to make this change by hand.</p>
                <p className="text-2xs text-text-soft">{item.file}</p>
              </Fact>
              <Fact name="Change">
                <Words>
                  <TextChange oldText={item.oldText} newText={item.newText} />
                </Words>
              </Fact>
              {item.comment && <Fact name="You wrote">{item.comment}</Fact>}
            </li>
          ))}
          {cleanup && <CleanupCard item={cleanup} looks={looks} />}
        </WaitingList>

        <section
          aria-label="Already changed for you"
          className="flex flex-col gap-16"
        >
          <div>
            <h2 className="text-lg font-bold">Already changed for you</h2>
            <p className="text-text-soft">
              {notes.size === 0
                ? "No leader's notes were changed yet."
                : "Only the leaders' own notes. Nothing to do here."}
            </p>
          </div>
          {[...notes].map(([key, changes]) => (
            <div key={key} className="border-2 border-border bg-bg">
              <h3 className="border-b-2 border-border/60 px-20 py-12 text-sm font-bold">
                {placeOf(changes[0])}
              </h3>
              <ul>
                {changes.map((item) => (
                  <ChangeRow
                    key={item.itemId}
                    item={item}
                    note={item.note ? `Not made: ${item.note}` : undefined}
                  />
                ))}
              </ul>
            </div>
          ))}
        </section>

        <div className="flex flex-col gap-12">
          {macs.map(
            (mac) =>
              mac.improveRun.leftAlone && (
                <LeftAlone
                  key={mac.machineId}
                  text={mac.improveRun.leftAlone}
                  macName={macs.length > 1 ? mac.machineName : undefined}
                />
              ),
          )}
          {finished > 0 && (
            <details>
              <summary className="min-h-[44px] cursor-pointer text-link underline underline-offset-4">
                Finished proposals ({finished})
              </summary>
              <ul className="flex flex-col gap-12 pt-8">
                {refused.map((item) => (
                  <ProposalCard
                    key={item.itemId}
                    item={item}
                    place={placeOf(item)}
                  />
                ))}
              </ul>
              {made.length > 0 && (
                <ul className="mt-12 border-2 border-border bg-bg">
                  {made.map((item) => (
                    <ChangeRow
                      key={item.itemId}
                      item={item}
                      note={`${placeOf(item)}. You said yes, and the file is changed.${item.comment ? ` Your comment: ${item.comment}` : ""}`}
                    />
                  ))}
                </ul>
              )}
            </details>
          )}
        </div>
      </div>
    </PageFrame>
  );
}
