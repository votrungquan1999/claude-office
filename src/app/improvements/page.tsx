import { headers } from "next/headers";
import { redirect } from "next/navigation";
import type { ReactNode } from "react";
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
import { CleanupList } from "./CleanupList";
import { LocalTime } from "./LocalTime";
import { OwnerAnswer } from "./OwnerAnswer";
import { RunNowButton } from "./RunNowButton";
import { TextChange } from "./TextChange";

/** What the page says after the owner's answer to a proposal. */
const OUTCOME = {
  yes: "You said yes. The Mac changes the file within 5 minutes while it is on.",
  no: "You said no. The file stays as it is.",
};

/** The same for a proposal that no file on the Mac holds, with the place it names. */
function outcomeElsewhere(where?: string) {
  const place = where ? ` at ${where.replace(/\.$/, "")}` : "";
  return {
    yes: `You said yes. No file changes by itself: tell a Claude session to make this change${place}.`,
    no: "You said no. Nothing changes.",
  };
}

const TOKEN_FORMAT = new Intl.NumberFormat("en-US", { notation: "compact" });

/** A Mac that has run at least once. */
interface MacRow {
  machineId: string;
  machineName: string;
  improveRun: ImproveRun;
  improveRequested?: boolean;
}

/** Reads what the page shows, newest first. */
async function readPage() {
  const db = await getDb();
  const [items, macs, folders] = await Promise.all([
    db
      .collection<ImprovementDocument>("improvements")
      .find({}, { projection: { _id: 0 } })
      .sort({ createdAt: -1, itemId: 1 })
      .toArray(),
    db
      .collection<MacRow>("machines")
      .find({ improveRun: { $exists: true } })
      .sort({ machineName: 1, machineId: 1 })
      .toArray(),
    db.collection<FolderDto>("folders").find({}).toArray(),
  ]);
  return { items, macs, folders };
}

/** A titled part of the page. */
function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section aria-label={title} className="flex flex-col gap-12">
      <h2 className="text-lg font-bold">{title}</h2>
      {children}
    </section>
  );
}

/** A Mac's last run in one line, with what it left as it is folded below. */
function LastRun({ run }: { run: ImproveRun }) {
  if (run.state === ImproveRunState.Running) {
    return (
      <p>
        A run started on <LocalTime at={run.startedAt} /> and still works.
      </p>
    );
  }
  return (
    <>
      <p>
        Last run: <LocalTime at={run.startedAt} />.{" "}
        {run.state === ImproveRunState.Good
          ? "It ended well."
          : `It failed: ${run.problem}`}{" "}
        {run.tokens !== null &&
          `It used ${TOKEN_FORMAT.format(run.tokens)} tokens.`}
      </p>
      {run.leftAlone && (
        <details>
          <summary className="cursor-pointer py-8">
            What it looked at and left as it is
          </summary>
          <p className="whitespace-pre-wrap wrap-anywhere">{run.leftAlone}</p>
        </details>
      )}
    </>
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
  const { items, macs, folders } = await readPage();

  const proposals = items.filter(
    (item) => item.kind === ImprovementKind.Proposal,
  );
  const notChanged = proposals.filter(
    (item) =>
      item.state === ImprovementState.NotMade ||
      // The Mac makes no change that has no file, so the yes still needs somebody.
      (item.state === ImprovementState.Open &&
        item.decision === ImprovementDecision.Yes &&
        !item.file),
  );
  const finished = proposals.filter(
    (item) =>
      !notChanged.includes(item) &&
      (item.state === ImprovementState.Made ||
        item.decision === ImprovementDecision.No),
  );
  const waiting = proposals.filter(
    (item) => !notChanged.includes(item) && !finished.includes(item),
  );
  const notes = Map.groupBy(
    items.filter((item) => item.kind === ImprovementKind.Notes),
    (item) => `${item.machineId} ${item.company}`,
  );
  const cleanup = items.find((item) => item.kind === ImprovementKind.Cleanup);
  const rules = items
    .filter((item) => cleanup && item.line?.listId === cleanup.itemId)
    .sort((a, b) => (a.line?.place ?? 0) - (b.line?.place ?? 0));

  /** The company as the office calls it, with its Mac when there are several. */
  const whereOf = ({ machineId, company }: ImprovementDocument) => {
    const folder = folders.find(
      (known) => known.machineId === machineId && known.path === company,
    );
    const mac = macs.find((known) => known.machineId === machineId);
    return [
      company
        ? (folder?.displayName ?? company.split("/").at(-1))
        : "More than one company",
      macs.length > 1 && mac?.machineName,
    ]
      .filter(Boolean)
      .join(" · ");
  };

  const card = "flex flex-col gap-8 border-2 border-border bg-bg p-12";

  /** A proposal in full, with the answer while it can still be changed, else why it was not made. */
  const proposalCard = (item: ImprovementDocument) => (
    <li key={item.itemId} className={card}>
      <h3 className="font-bold">{item.title}</h3>
      <p className="text-xs text-text-muted">
        {whereOf(item)} · <LocalTime at={item.createdAt} />
      </p>
      {item.state === ImprovementState.NotMade && (
        <p>You said yes, but it was not made: {item.note}</p>
      )}
      <p>What caused it: {item.cause}</p>
      <TextChange
        file={item.file}
        where={item.where}
        oldText={item.oldText}
        newText={item.newText}
      />
      {item.state === ImprovementState.Open ? (
        <OwnerAnswer
          machineId={item.machineId}
          itemId={item.itemId}
          decision={item.decision}
          comment={item.comment}
          outcome={item.file ? OUTCOME : outcomeElsewhere(item.where)}
        />
      ) : (
        item.comment && <p>Your comment: {item.comment}</p>
      )}
    </li>
  );

  return (
    <main className="pixel-scrollbar h-dvh overflow-y-auto text-sm leading-snug">
      <div className="mx-auto flex max-w-[760px] flex-col gap-32 px-12 pt-[calc(16px+var(--safe-top))] pb-32">
        <header className="flex flex-col gap-12">
          <a
            href="/"
            className="flex min-h-[44px] items-center self-start border-2 border-border bg-btn-bg px-12 hover:bg-btn-hover"
          >
            Back to the office
          </a>
          <h1 className="text-xl font-bold">Improvements</h1>
          <p>
            Once a day Claude looks for where you had to correct a leader or an
            employee, and for what caused it. It changes the leaders' own notes
            by itself. Everything else waits here for your yes.
          </p>
          {macs.length === 0 && (
            <p className="text-text-muted">
              No run yet. The first one starts by itself on a Mac that has a
              leader.
            </p>
          )}
          {macs.map((mac) => (
            <div key={mac.machineId} className={card}>
              {macs.length > 1 && (
                <h2 className="font-bold">{mac.machineName}</h2>
              )}
              <LastRun run={mac.improveRun} />
              {mac.improveRun.state !== ImproveRunState.Running && (
                <RunNowButton
                  machineId={mac.machineId}
                  asked={mac.improveRequested === true}
                />
              )}
            </div>
          ))}
        </header>

        <Section title="Needs your yes">
          {waiting.length === 0 ? (
            <p className="text-text-muted">Nothing waits for you.</p>
          ) : (
            <>
              <p className="text-text-muted">
                After a Yes the Mac puts the new words in the place of the old
                ones, in the file named here. It does not commit or push. When
                no file is named, no file changes by itself. After a No nothing
                changes. The next run reads your answer and your comment.
              </p>
              <ul className="flex flex-col gap-16">
                {waiting.map(proposalCard)}
              </ul>
            </>
          )}
        </Section>

        {notChanged.length > 0 && (
          <Section title="Not changed after your yes">
            <ul className="flex flex-col gap-16">
              {notChanged.map(proposalCard)}
            </ul>
          </Section>
        )}

        <Section title="Changed in the leaders' notes">
          {notes.size === 0 && (
            <p className="text-text-muted">No notes were changed yet.</p>
          )}
          {[...notes].map(([key, changes]) => (
            <div key={key} className={card}>
              <h3 className="font-bold">{whereOf(changes[0])}</h3>
              <ul>
                {changes.map((item) => (
                  <li key={item.itemId} className="border-t-2 border-border">
                    <details>
                      <summary className="cursor-pointer py-8 hover:bg-btn-hover">
                        <span className="font-bold">{item.title}</span>
                        <span className="block pl-24 text-xs text-text-muted">
                          <LocalTime at={item.createdAt} />
                          {item.note && ` · Not made: ${item.note}`}
                        </span>
                      </summary>
                      <div className="flex flex-col gap-8 pb-12">
                        <p>What caused it: {item.cause}</p>
                        <TextChange
                          oldText={item.oldText}
                          newText={item.newText}
                        />
                      </div>
                    </details>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </Section>

        {cleanup && (
          <Section title="Rules clean-up">
            <p className="text-text-muted">
              A proposal to shorten the rules that every Claude session loads.
              Open a group and then a rule to see its words and to comment on
              it.
            </p>
            <CleanupList item={cleanup} rules={rules} />
          </Section>
        )}

        {finished.length > 0 && (
          <details>
            <summary className="cursor-pointer py-8 text-lg font-bold">
              Finished
            </summary>
            <ul className="flex flex-col gap-16 pt-8">
              {finished.map((item) => (
                <li key={item.itemId} className={card}>
                  <h3 className="font-bold">{item.title}</h3>
                  <p className="text-xs text-text-muted">
                    {whereOf(item)} · <LocalTime at={item.createdAt} />
                  </p>
                  {item.state === ImprovementState.Made && (
                    <p>You said yes, and the file is changed.</p>
                  )}
                  <details>
                    <summary className="cursor-pointer py-8">
                      The cause and the words
                    </summary>
                    <div className="flex flex-col gap-8">
                      <p>What caused it: {item.cause}</p>
                      <TextChange
                        file={item.file}
                        where={item.where}
                        oldText={item.oldText}
                        newText={item.newText}
                      />
                    </div>
                  </details>
                  {item.state === ImprovementState.Open ? (
                    <OwnerAnswer
                      machineId={item.machineId}
                      itemId={item.itemId}
                      decision={item.decision}
                      comment={item.comment}
                      outcome={
                        item.file ? OUTCOME : outcomeElsewhere(item.where)
                      }
                    />
                  ) : (
                    item.comment && <p>Your comment: {item.comment}</p>
                  )}
                </li>
              ))}
            </ul>
          </details>
        )}
      </div>
    </main>
  );
}
