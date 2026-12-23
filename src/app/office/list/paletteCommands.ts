import { matchEmployee } from "@/shared/employee-search";

/** One office action the Cmd+K palette can run. */
export interface PaletteCommand {
  /** Built from keys, never from names, because names can repeat. */
  id: string;
  /** The name shown and matched. */
  name: string;
  /** Runs the action; the palette is already closed. */
  run: () => void;
}

/** What the commands need from the office. */
export interface PaletteCommandHandlers {
  /** Whether the All companies panel is already open. */
  companiesOpen: boolean;
  onHire: () => void;
  onOpenCompanies: () => void;
  onOpenSettings: () => void;
}

/**
 * The commands the palette offers right now.
 * @param handlers - The office's actions and what is open.
 * @returns Hire, All companies (unless its panel is open) and Settings.
 */
export function buildPaletteCommands(
  handlers: PaletteCommandHandlers,
): PaletteCommand[] {
  return [
    { id: "hire", name: "Hire", run: handlers.onHire },
    ...(handlers.companiesOpen
      ? []
      : [
          {
            id: "all-companies",
            name: "All companies",
            run: handlers.onOpenCompanies,
          },
        ]),
    { id: "settings", name: "Settings", run: handlers.onOpenSettings },
  ];
}

/**
 * The commands whose name a query matches from the start of a word.
 * @param query - What the owner typed.
 * @param commands - Every command on offer.
 * @returns The matching commands in their own order.
 */
export function matchCommands(
  query: string,
  commands: PaletteCommand[],
): PaletteCommand[] {
  // Punctuation alone would otherwise match the "(" of a company's Mac name
  if (!/[\p{L}\p{N}]/u.test(query)) return [];
  return commands.filter((command) => {
    const match = matchEmployee(query, { names: [command.name] });
    return match !== null && !match.inside;
  });
}
