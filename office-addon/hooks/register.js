/** How often a conversation looks for its leader's request. */
const LOOK_MS = 2000;

/** Set while a look or a compaction runs; a compaction waits for the end of the turn, which can take long. */
let busy = false;

/**
 * Leaves the mark that this conversation has the add-on, and compacts it when its leader asked for that.
 * The files are the ones leader-cli/compact.mjs reads and writes.
 * @param {object} $ - Claude Code, as it hands itself to a plugin.
 */
async function look($) {
  // Asked at each look: after /clear the same window has another conversation.
  const id = await $.session.id();
  const file = `${await $.env.get("HOME")}/.claude-office/addon/${id}`;
  if (!(await $.fs.exists(`${file}.loaded`))) {
    await $.fs.write(`${file}.loaded`, "");
  }
  if (!(await $.fs.exists(`${file}.compact`))) return;
  const keep = await $.fs.read(`${file}.compact`);
  let result;
  try {
    const before = (await $.session.usage()).context.tokens;
    // Unlike $.session.compact(), this waits until the conversation is free.
    const { text } = await $.command.run({ command: "compact", args: keep });
    result = { before, said: text };
  } catch (error) {
    result = { error: String(error?.message ?? error) };
  }
  await $.fs.write(`${file}.result`, JSON.stringify(result));
  // Removed last, so a request that a closing window cut off is still there to be told.
  await $.fs.remove(`${file}.compact`);
}

/**
 * Looks for the leader's request for as long as the session runs.
 * @param {(event: string, hook: ($: object, event: {isInteractive: boolean}, next: (event: object) => unknown) => unknown) => void} on - Adds a hook.
 */
export function register(on) {
  on("session.start", ($, event, next) => {
    const tick = async () => {
      if (busy) return;
      busy = true;
      try {
        await look($);
      } catch {
        // The next look tries again.
      } finally {
        busy = false;
      }
    };
    // A `claude -p` run has nobody to lead it.
    if (event.isInteractive) {
      void tick();
      $.clock.every(LOOK_MS, tick);
    }
    return next(event);
  });
}
