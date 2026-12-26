import { withoutLeaderLine } from "./leader-hire.mjs";

const MAX_NAME_LENGTH = 60;

/** The name of a desk whose first message was only a paste. */
export const PASTED_TEXT_NAME = "Pasted text";

// A paste block: the close tag repeats the open tag's attributes (`</pasted_content id="d1">`), so an inner tag with another id stays in the body; an unclosed block runs to the end.
// The hook's body-less placeholder `<pasted_content/>` is tried first so it never swallows the typed words after it; it has no capture groups.
const PASTE_BLOCK =
  /<pasted_content\s*\/>|<pasted_content\b([^>]*)>([\s\S]*?)(?:<\/pasted_content\1>|$)/g;

// A real slash command is "/word" alone or followed by arguments; "/Users/x" or "/ is" are ordinary text.
const SLASH_COMMAND = /^\/[\w:-]+(\s|$)/;
// A leading "<tag …>…</tag>" block; Claude Code injects these as user turns under ever-new tag names.
const LEADING_BLOCK = /^<([A-Za-z][\w:.-]*)(?:\s[^>]*)?>[\s\S]*?<\/\1>\s*/;
// An injected block that never closes (cut off); other "<tag>" text is something the owner typed.
const SYSTEM_TAG =
  /^<(command-[\w-]+|local-command-[\w-]+|system-reminder|ide[_-][\w-]+|bash-(input|stdout|stderr)|task-notification|browser_instruction)[\s>]/;
const INTERRUPT = /^\[Request interrupted by user/;

/** How much of the first message is kept as the session's original request. */
export const REQUEST_MAX = 2000;

export interface DeskNameInputs {
  cardTitle?: string;
  /** Claude Code's name for the session: the owner's /rename, a hook's name, its own, or a folder placeholder. */
  registryName?: string;
  /** Only names a desk Claude Code has not named, such as one whose window has not registered yet. */
  firstMessage?: string;
}

/**
 * The name shown on a desk.
 * @param inputs - Every source the name can come from; blank ones count as absent.
 * @returns The first available of card title, registry name, first message.
 */
export function resolveDeskName(inputs: DeskNameInputs): string | undefined {
  const candidates = [
    inputs.cardTitle,
    inputs.registryName,
    inputs.firstMessage,
  ];
  return candidates.find((name) => name?.trim());
}

/**
 * Tells whether a prompt is a paste with no typed words.
 * @param prompt - What the owner sent, with paste blocks in it.
 * @returns True when the prompt holds a paste block and nothing else.
 */
export function isPasteOnly(prompt: string): boolean {
  return (
    prompt.includes("<pasted_content") &&
    !prompt.replace(PASTE_BLOCK, " ").trim()
  );
}

/**
 * The typed text of a prompt, minus paste blocks and leading injected blocks.
 * @param prompt - What the owner typed.
 * @returns The text with its line breaks; undefined when it is a command, shell input, an injected block, an interrupt notice or empty.
 */
function typedText(prompt: string): string | undefined {
  let text = prompt.replace(PASTE_BLOCK, " ").trim();
  while (LEADING_BLOCK.test(text)) text = text.replace(LEADING_BLOCK, "");
  // Commands, bash-mode shell input ("!"), injected blocks and interrupt notices are not a description of the task.
  if (
    !text ||
    text.startsWith("!") ||
    SLASH_COMMAND.test(text) ||
    SYSTEM_TAG.test(text) ||
    INTERRUPT.test(text)
  ) {
    return undefined;
  }
  return text;
}

/**
 * A prompt turned into a desk name.
 * @param prompt - What the owner typed.
 * @returns The prompt, minus paste blocks, leading injected blocks and the line that says it is the leader's, cut short on one line; "Pasted text" when it was only a paste; undefined when it is a command or nothing is left.
 */
export function firstRealMessage(prompt: string): string | undefined {
  if (isPasteOnly(prompt)) return PASTED_TEXT_NAME;
  const text = typedText(withoutLeaderLine(prompt));
  return text === undefined ? undefined : cutName(text.replace(/\s+/g, " "));
}

/**
 * The original request a first message holds, for the details card.
 * @param prompt - The whole first message, with its paste blocks.
 * @returns The message as sent, typed words and pasted text in order without the paste tags, line breaks kept, cut to 2,000 characters; undefined when it is a command, shell input or nothing is left.
 */
export function requestOf(prompt: string): string | undefined {
  // A paste-only message is judged by its pasted text, so pasted "/word" or "!x" is not mistaken for a command.
  let text = isPasteOnly(prompt) ? prompt : typedText(prompt) && prompt.trim();
  if (!text) return undefined;
  // Injected blocks lead the message, ahead of any paste.
  while (!isPasteOnly(text) && LEADING_BLOCK.test(text)) {
    text = text.replace(LEADING_BLOCK, "");
  }
  const tidy = text
    .replace(PASTE_BLOCK, (_block, _attributes, body) => body ?? "")
    .trim()
    .replace(/[^\S\n]+/g, " ")
    .replace(/ ?\n ?/g, "\n")
    .replace(/\n{3,}/g, "\n\n");
  return Array.from(tidy).slice(0, REQUEST_MAX).join("") || undefined;
}

/**
 * Cuts a one-line name to the desk's length.
 * @param text - A name already on one line.
 * @returns The name, or its first 59 characters and an ellipsis; counted in code points so an emoji is never cut in half.
 */
export function cutName(text: string): string {
  const letters = Array.from(text);
  if (letters.length <= MAX_NAME_LENGTH) return text;
  return `${letters.slice(0, MAX_NAME_LENGTH - 1).join("")}…`;
}
