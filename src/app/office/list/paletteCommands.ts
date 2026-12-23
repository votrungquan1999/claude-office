import { matchEmployee, queryWords } from "@/shared/employee-search";
import {
  SHOW_ALL,
  TagFilterKind,
  type TagFilterSelection,
} from "@/shared/tag-filter";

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

/** A company's tag filter as the commands see it. */
export interface PaletteTags {
  /** False when the company has no tags, so there is nothing to pick. */
  show: boolean;
  /** One per tag, with how its chip reads and its plain name. */
  chips: Array<{ key: string; name: string; label: string }>;
  /** Employees with no tag. */
  noTagCount: number;
  /** The pick in force. */
  selection: TagFilterSelection;
}

/** A board list a command can open. */
export type PaletteList = "idle" | "asleep" | "wentHome";

/** The list commands, in the order they are offered. */
const LIST_COMMANDS: Array<{ id: PaletteList; name: string }> = [
  { id: "idle", name: "Idle list" },
  { id: "asleep", name: "Asleep list" },
  { id: "wentHome", name: "Went home list" },
];

/** What the commands need from the office. */
export interface PaletteCommandHandlers {
  tags: PaletteTags;
  onSelectTag: (selection: TagFilterSelection) => void;
  /** Every company of every Mac, in tab order, with the viewed one. */
  companies: PaletteCompany[];
  /** The company on screen, which no command switches to. */
  viewedCompanyKey: string | null;
  onSelectCompany: (key: string) => void;
  /** The tag filter of every company that is not on screen, in tab order. */
  otherCompanyTags: Array<{ company: PaletteCompany; tags: PaletteTags }>;
  /** Opens that company with the tag picked. */
  onSelectCompanyTag: (
    companyKey: string,
    selection: TagFilterSelection,
  ) => void;
  /** The viewed company's sleepers Wake all may wake, with its name; absent when there are none. */
  wakeAll?: { count: number; company: string; run: () => void };
  /** Whole companies Wake all may wake, in tab order: each other company with sleepers, and the viewed one while a tag filter hides some. */
  wakeAllIn: Array<{
    company: PaletteCompany;
    count: number;
    run: () => void;
  }>;
  /** Whether the All companies panel is already open. */
  companiesOpen: boolean;
  onHire: () => void;
  onOpenCompanies: () => void;
  onOpenSettings: () => void;
  /** What this device shows now, and how to swap it for the other. */
  view: { current: "board" | "office"; onSwap: () => void };
  /** Opens a board list; from the pixel office it shows the board with the list open. */
  onOpenList: (id: PaletteList) => void;
  /** Whether the employee list on the right is open, and how to fold or open it. */
  employeeList: { open: boolean; onSet: (open: boolean) => void };
}

/**
 * The commands the palette offers right now.
 * @param handlers - The office's actions and what is open.
 * @returns Wake all (when a desk can be woken), Wake all in each company of `wakeAllIn`, Hire, All companies (unless its panel is open), Settings, the swap between the board and the pixel office, Idle list, Asleep list and Went home list, Fold the list or Open the list, one command per company that is not on screen, the viewed company's tags (each one not picked, No tag and Tag filter off when they would change what is shown), then every other company's tags.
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
    ...handlers.wakeAllIn.map(({ company, count, run }) => ({
      id: `wake-all-in:${company.key}`,
      name: `Wake all in ${companyLabel(company, handlers.companies)}`,
      plainName: `Wake all in ${company.name}`,
      count,
      run,
    })),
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
    handlers.view.current === "board"
      ? { id: "view", name: "Pixel office on", run: handlers.view.onSwap }
      : {
          id: "view",
          name: "Pixel office off",
          note: "shows the board",
          run: handlers.view.onSwap,
        },
    ...LIST_COMMANDS.map(({ id, name }) => ({
      id: `list:${id}`,
      name,
      // In the pixel office the list opens on the board
      ...(handlers.view.current === "office" ? { note: "on the board" } : {}),
      run: () => handlers.onOpenList(id),
    })),
    handlers.employeeList.open
      ? {
          id: "list-fold",
          name: "Fold the list",
          run: () => handlers.employeeList.onSet(false),
        }
      : {
          id: "list-open",
          name: "Open the list",
          run: () => handlers.employeeList.onSet(true),
        },
    ...handlers.companies
      .filter((company) => company.key !== handlers.viewedCompanyKey)
      .map((company) => ({
        id: `company:${company.key}`,
        name: companyLabel(company, handlers.companies),
        plainName: company.name,
        note: "company",
        run: () => handlers.onSelectCompany(company.key),
      })),
    ...tagCommands(handlers),
    ...handlers.otherCompanyTags.flatMap(({ company, tags }) =>
      otherCompanyTagCommands(handlers, company, tags),
    ),
  ];
}

/**
 * The tag commands of a company that is not on screen: each opens it with the tag picked.
 * @param handlers - The office's actions and every company.
 * @param company - The company the tags belong to.
 * @param tags - Its tag filter, with nothing picked.
 * @returns A command per tag, and No tag when some of its employees have none; none for a company without tags.
 */
function otherCompanyTagCommands(
  handlers: PaletteCommandHandlers,
  company: PaletteCompany,
  tags: PaletteTags,
): PaletteCommand[] {
  if (!tags.show) return [];
  const of = ` (${companyLabelInside(company, handlers.companies)})`;
  const pick = (selection: TagFilterSelection) => () =>
    handlers.onSelectCompanyTag(company.key, selection);
  return [
    ...tags.chips.map((chip) => ({
      id: `company-tag:${company.key}:${chip.key}`,
      name: `${chip.label}${of}`,
      plainName: chip.name,
      note: "tag",
      run: pick({ kind: TagFilterKind.Tag, key: chip.key }),
    })),
    ...(tags.noTagCount > 0
      ? [
          {
            id: `company-tag-none:${company.key}`,
            name: `No tag${of}`,
            plainName: "No tag",
            note: "tag",
            run: pick({ kind: TagFilterKind.NoTag }),
          },
        ]
      : []),
  ];
}

/**
 * The tag commands of the viewed company; none for a company without tags.
 * @param handlers - The tag filter and what to do with a pick.
 * @returns A command per tag not picked, No tag and Tag filter off when each would change what is shown.
 */
function tagCommands(handlers: PaletteCommandHandlers): PaletteCommand[] {
  const { tags, onSelectTag } = handlers;
  if (!tags.show) return [];
  const { selection } = tags;
  const pick = (next: TagFilterSelection) => () => onSelectTag(next);
  return [
    ...tags.chips
      .filter(
        (chip) =>
          !(selection.kind === TagFilterKind.Tag && selection.key === chip.key),
      )
      .map((chip) => ({
        id: `tag:${chip.key}`,
        name: chip.label,
        plainName: chip.name,
        note: "tag",
        run: pick({ kind: TagFilterKind.Tag, key: chip.key }),
      })),
    ...(tags.noTagCount > 0 && selection.kind !== TagFilterKind.NoTag
      ? [
          {
            id: "tag-none",
            name: "No tag",
            note: "tag",
            run: pick({ kind: TagFilterKind.NoTag }),
          },
        ]
      : []),
    ...(selection.kind === TagFilterKind.All
      ? []
      : [
          {
            id: "tag-off",
            name: "Tag filter off",
            note: "tag",
            run: pick(SHOW_ALL),
          },
        ]),
  ];
}

/**
 * A company's name as ⌘K shows it: with its Mac's name when a company of another Mac has the same name, the company on screen counted, so a label never changes when the owner switches.
 * @param company - The company to label.
 * @param all - Every company of every Mac.
 * @returns "personal", or "personal (Air)" when another Mac has a "personal" too.
 */
function companyLabel(company: PaletteCompany, all: PaletteCompany[]): string {
  return isShared(company, all)
    ? `${company.name} (${company.machineName})`
    : company.name;
}

/**
 * A company's name for inside a bracket: the Mac's name follows after a comma when another Mac has a company of the same name.
 * @param company - The company to label.
 * @param all - Every company of every Mac.
 * @returns "ubet", or "ubet, Air".
 */
function companyLabelInside(
  company: PaletteCompany,
  all: PaletteCompany[],
): string {
  return isShared(company, all)
    ? `${company.name}, ${company.machineName}`
    : company.name;
}

/** Whether a company of another Mac has the same name. */
function isShared(company: PaletteCompany, all: PaletteCompany[]): boolean {
  return all.some(
    (other) =>
      other.name === company.name && other.machineId !== company.machineId,
  );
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
