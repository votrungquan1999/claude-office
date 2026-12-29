import type { ReactNode } from "react";

/**
 * One line of a card: what it tells about, and beside it, or below on a phone, the text.
 * @param props - The name and the text.
 * @returns The line.
 */
export function Fact({
  name,
  children,
}: {
  name: string;
  children: ReactNode;
}) {
  return (
    <div className="flex flex-wrap gap-x-20 gap-y-2">
      <p className="w-[112px] shrink-0 text-2xs leading-[28px] font-bold text-text-soft">
        {name}
      </p>
      <div className="min-w-0 max-w-[70ch] flex-[999_1_400px] wrap-anywhere">
        {children}
      </div>
    </div>
  );
}

/**
 * The words of a change in a frame of their own.
 * @param props - The words.
 * @returns The frame.
 */
export function Words({ children }: { children: ReactNode }) {
  return (
    <div className="border-2 border-border/60 bg-bg-dark px-16 py-12">
      {children}
    </div>
  );
}
