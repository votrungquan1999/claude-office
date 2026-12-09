import { useState } from "react";
import { useEscape } from "./useEscape";

/** Commands the owner types in a conversation; Claude Code's Remote Control has no button for them. */
const COMMANDS = [
  {
    title: "MCP servers dropped?",
    lines: [
      { command: "/mcp reconnect all", what: "reconnects every server" },
      { command: "/mcp reconnect <name>", what: "reconnects one server" },
    ],
  },
];

/**
 * A ? button that opens a fixed list of commands the owner can type in a conversation.
 * @returns The button and, once opened, the list.
 */
export function HelpPopup() {
  const [open, setOpen] = useState(false);

  useEscape(() => setOpen(false), open);

  return (
    <>
      <button
        type="button"
        aria-label="Show help"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen(true)}
        className="flex size-44 shrink-0 items-center justify-center self-center rounded-full border-2 border-border text-sm leading-none font-bold hover:bg-btn-hover"
      >
        ?
      </button>
      {open && (
        <div className="fixed inset-0 z-[80] flex items-center justify-center p-12 pt-[calc(12px+var(--safe-top))]">
          {/* A click outside the popup lands on this layer; the keyboard closes with Escape or the × button. */}
          <button
            type="button"
            data-testid="help-backdrop"
            aria-label="Dismiss"
            tabIndex={-1}
            onClick={() => setOpen(false)}
            className="absolute inset-0 cursor-default bg-black/50"
          />
          <div
            role="dialog"
            aria-label="Help"
            className="relative flex max-h-full w-[420px] max-w-full flex-col gap-8 border-2 border-border bg-bg p-12 text-sm shadow-[6px_6px_0_var(--color-bg-dark)]"
          >
            <div className="flex shrink-0 items-center justify-between gap-8">
              <h3 className="text-xs font-bold uppercase">Help</h3>
              <button
                type="button"
                aria-label="Close help"
                // Focus moves into the popup when it opens.
                // biome-ignore lint/a11y/noAutofocus: a dialog moves focus into itself
                autoFocus
                onClick={() => setOpen(false)}
                className="shrink-0 px-8 text-lg leading-none hover:bg-btn-hover"
              >
                ×
              </button>
            </div>
            {COMMANDS.map(({ title, lines }) => (
              <section key={title} className="flex flex-col gap-4">
                <h4 className="font-bold">{title}</h4>
                <p className="text-xs text-text-muted">
                  Type it in the conversation:
                </p>
                <ul className="flex flex-col gap-4">
                  {lines.map(({ command, what }) => (
                    <li key={command} className="flex flex-col">
                      <code className="select-all bg-bg-dark px-4 py-2 font-mono text-xs break-all">
                        {command}
                      </code>
                      <span className="text-xs text-text-muted">{what}</span>
                    </li>
                  ))}
                </ul>
              </section>
            ))}
          </div>
        </div>
      )}
    </>
  );
}
