import type { ReactNode } from "react";

interface PageFrameProps {
  /** Where the link at the top leads, and what it says. */
  back: { href: string; label: string };
  children: ReactNode;
  /** Stays at the bottom of the screen while the page scrolls. */
  bar?: ReactNode;
}

/**
 * The frame of the improvements pages: one column, narrow enough for long texts, that scrolls by itself.
 * @param props - The way back, the content and an optional bar.
 * @returns The page's main part.
 */
export function PageFrame({ back, children, bar }: PageFrameProps) {
  return (
    <main
      className={`reading-page pixel-scrollbar h-dvh overflow-y-auto text-xs leading-[1.55] ${bar ? "scroll-pb-[200px]" : ""}`}
    >
      <div className="mx-auto flex max-w-[868px] flex-col gap-40 px-16 pt-[calc(16px+var(--safe-top))] pb-56">
        <div className="flex flex-col gap-12">
          <a
            href={back.href}
            className="flex min-h-[44px] items-center self-start text-link underline underline-offset-4"
          >
            {back.label}
          </a>
          {children}
        </div>
      </div>
      {bar}
    </main>
  );
}
