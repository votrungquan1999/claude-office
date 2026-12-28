import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { errorText } from "../helpers";

const COPY_PROGRAM = fileURLToPath(
  new URL("../../leader-cli/copy.mjs", import.meta.url),
);

/**
 * Copies what was said in this Mac's conversations into the leader's list, soon after the start and then again and again.
 * It is a program of its own, so reading long conversations never holds up the office.
 * @param options - The home folder, when to copy first and how often after that, what to do after each copy, and where a failure is written.
 * @returns Stops the copying; a copy that runs ends by itself.
 */
export function startCopying(options: {
  home: string;
  firstMs: number;
  everyMs: number;
  afterCopy: () => void;
  log: (message: string) => void;
}): () => void {
  const { home, firstMs, everyMs, afterCopy, log } = options;
  const copy = () => {
    execFile(
      process.execPath,
      [COPY_PROGRAM],
      { env: { ...process.env, HOME: home } },
      // A copy that broke off saved nothing, so the next one does the same work again.
      (error) => {
        if (error) log(`copying the conversations failed: ${errorText(error)}`);
        afterCopy();
      },
    );
  };
  const first = setTimeout(copy, firstMs);
  first.unref();
  const timer = setInterval(copy, everyMs);
  timer.unref();
  return () => {
    clearTimeout(first);
    clearInterval(timer);
  };
}
