import type { ImprovementDocument } from "@/shared/improvements";
import { Words } from "./Fact";
import { TextChange } from "./TextChange";

/**
 * A change that needs nothing from the owner: its title and cause, with the words folded below.
 * @param props - The change, and a line that says what came of it.
 * @returns A list row.
 */
export function ChangeRow({
  item,
  note,
}: {
  item: ImprovementDocument;
  note?: string;
}) {
  return (
    <li className="border-t-2 border-border/60 first:border-t-0">
      <details className="group">
        <summary className="flex cursor-pointer list-none items-start gap-16 px-20 py-12 hover:bg-bg-thumb [&::-webkit-details-marker]:hidden">
          <span className="min-w-0 flex-1 wrap-anywhere">
            <span className="block font-bold">{item.title}</span>
            <span className="block text-text-soft">{item.cause}</span>
            {note && (
              <span className="block text-text-soft italic">{note}</span>
            )}
          </span>
          <span className="shrink-0 text-link underline underline-offset-4">
            <span className="group-open:hidden">Read</span>
            <span className="hidden group-open:inline">Close</span>
          </span>
        </summary>
        <div className="px-20 pb-16">
          <Words>
            <TextChange oldText={item.oldText} newText={item.newText} />
          </Words>
        </div>
      </details>
    </li>
  );
}
