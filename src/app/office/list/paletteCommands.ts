import { matchEmployee, queryWords } from "@/shared/employee-search";

/** One office action the Cmd+K palette can run. */
export interface PaletteCommand {
  /** Built from keys, never from names, because names can repeat. */
  id: string;
  /** The name shown and matched. */
  name: string;
  /** What matching reads when the shown name carries an addition, such as a Mac's name. */
  plainName?: string;
  /** A number shown after the name; never matched. */
  count?: number;
  /** A grey word at the right of the row; never matched. */
  note?: string;
  /** Runs the action; the palette is already closed. */
  run: () => void;
}

/** A company as the commands see it. */
export interface PaletteCompany {
  key: string;
  name: string;
  machineId: string;
  machineName: string;
}

/** What the commands need from the office. */
export interface PaletteCommandHandlers {
  /** Every company of every Mac, in tab order, with the viewed one. */
  companies: PaletteCompany[];
  /** The company on screen, which has no command of its own. */
  viewedCompanyKey: string | null;
  onSelectCompany: (key: string) => void;
  /** The viewed company's sleepers Wake all may wake, with its name; absent when there are none. */
  wakeAll?: { count: number; company: string; run: () => void };
  /** Whether the All companies panel is already open. */
  companiesOpen: boolean;
  onHire: () => void;
  onOpenCompanies: () => void;
  onOpenSettings: () => void;
}

/**
 * The commands the palette offers right now.
 * @param handlers - The office's actions and what is open.
 * @returns Wake all (when a desk can be woken), Hire, All companies (unless its panel is open), Settings, then one command per company that is not on screen.
 */
export function buildPaletteCommands(
  handlers: PaletteCommandHandlers,
): PaletteCommand[] {
  return [
    ...(handlers.wakeAll
      ? [
          {
            id: "wake-all",
            name: "Wake all",
            count: handlers.wakeAll.count,
            note: handlers.wakeAll.company,
            run: handlers.wakeAll.run,
          },
        ]
      : []),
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
    ...handlers.companies
      .filter((company) => company.key !== handlers.viewedCompanyKey)
      .map((company) => ({
        id: `company:${company.key}`,
        name: companyLabel(company, handlers.companies),
        plainName: company.name,
        note: "company",
        run: () => handlers.onSelectCompany(company.key),
      })),
  ];
}

/**
 * A company's name as ⌘K shows it: with its Mac's name when a company of another Mac has the same name, the company on screen counted, so a label never changes when the owner switches.
 * @param company - The company to label.
 * @param all - Every company of every Mac.
 * @returns "personal", or "personal (Air)" when another Mac has a "personal" too.
 */
function companyLabel(
  company: PaletteCompany,
  all: PaletteCompany[],
): string {
  const shared = all.some(
    (other) =>
      other.name === company.name && other.machineId !== company.machineId,
  );
  return shared ? `${company.name} (${company.machineName})` : company.name;
}

/**
 * Every company of every Mac as the commands see it.
 * @param macs - The Macs with their companies, in tab order.
 * @returns The companies in that order, each with its Mac's name.
 */
export function paletteCompanies(
  macs: Array<{
    machineId: string;
    machineName: string;
    companies: Array<{ company: { key: string; name: string } }>;
  }>,
): PaletteCompany[] {
  return macs.flatMap(({ machineId, machineName, companies }) =>
    companies.map(({ company }) => ({
      key: company.key,
      name: company.name,
      machineId,
      machineName,
    })),
  );
}

/** How well typed text fits a command's name; lower is better. */
enum NameFit {
  /** The text is the whole name. */
  Full = 0,
  /** The text starts the name. */
  Starts = 1,
  /** The text starts a later word of the name. */
  LaterWord = 2,
}

/** The commands a query finds, split around the desks. */
export interface PlacedCommands {
  /** Names the text is or starts, best first. */
  above: PaletteCommand[];
  /** Names the text only starts a later word of. */
  below: PaletteCommand[];
}

/**
 * The words of a text with punctuation read as spaces, accents and capitals ignored.
 * @param text - A typed text or a command name.
 * @returns Its words.
 */
function wordsOf(text: string): string[] {
  return queryWords(text.replace(/[^\p{L}\p{N}]+/gu, " "));
}

/**
 * How well a query fits the start of a command name.
 * @param typed - The typed words.
 * @param name - The command's name words.
 * @returns Full or Starts when the typed words are the name's first words (the last may be a prefix); null otherwise.
 */
function fitAtStart(typed: string[], name: string[]): NameFit | null {
  if (typed.length === 0 || typed.length > name.length) return null;
  const last = typed.length - 1;
  const leading = typed.slice(0, last).every((word, at) => word === name[at]);
  if (!leading || !name[last].startsWith(typed[last])) return null;
  return typed.length === name.length && typed[last] === name[last]
    ? NameFit.Full
    : NameFit.Starts;
}

/**
 * Finds the commands a query matches from the start of a word and says where each goes.
 * @param query - What the owner typed.
 * @param commands - Every command on offer.
 * @returns The commands above the desks and those below every desk group, each in rank order then list order.
 */
export function placeCommands(
  query: string,
  commands: PaletteCommand[],
): PlacedCommands {
  // Punctuation alone finds no command, even one with a bracket in its name
  if (!/[\p{L}\p{N}]/u.test(query)) return { above: [], below: [] };
  const typed = wordsOf(query);
  const fitted = commands.flatMap((command) => {
    const names = [command.name, command.plainName ?? command.name];
    const fits = names.flatMap((name) => {
      const fit = fitAtStart(typed, wordsOf(name));
      return fit === null ? [] : [fit];
    });
    if (fits.length > 0) return [{ command, fit: Math.min(...fits) }];
    const match = matchEmployee(query, { names });
    return match && !match.inside ? [{ command, fit: NameFit.LaterWord }] : [];
  });
  // The sort is stable, so equal fits keep the list order
  fitted.sort((a, b) => a.fit - b.fit);
  const commandsOf = (later: boolean) =>
    fitted
      .filter((hit) => (hit.fit === NameFit.LaterWord) === later)
      .map((hit) => hit.command);
  return { above: commandsOf(false), below: commandsOf(true) };
}
