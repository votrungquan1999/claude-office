/**
 * Whether Claude Code's line says that a person decided; its own refusals carry the same `user-rejected`, but name another source.
 * @param {{permissionDecision?: {source?: string}, toolDenialKind?: string}} line - A line with a tool's result, or the answer copied from one.
 * @returns {boolean} True for a yes, a no or Esc of a person.
 */
export function decidedByPerson(line) {
  const source = line.permissionDecision?.source;
  return source
    ? source.startsWith("user_")
    : line.toolDenialKind === "user-rejected";
}

/**
 * Who gave a copied answer, as far as Claude Code's line says it.
 * @param {object} said - The copied answer.
 * @returns {string} Who, in words.
 */
export function whoAnswered(said) {
  if (decidedByPerson(said)) return "the owner";
  const source = said.permissionDecision?.source;
  if (!source) return "somebody (Claude Code does not say who)";
  return source === "hook" ? "a hook, the way the leader answers" : source;
}

/**
 * A copied answer as text: the picks, or the decision with the words that came with it.
 * @param {object} said - The copied answer.
 * @param {string} [question] - The question of a multiple-choice prompt whose pick is wanted; all of them when absent.
 * @returns {string} The answer.
 */
export function answerText(said, question) {
  const pick = (value) => [value].flat().join(", ");
  if (said.answers) {
    if (question !== undefined && question in said.answers) {
      return pick(said.answers[question]);
    }
    // Claude Code names a question that the owner passed over only here.
    const unanswered = said.annotations?.[question]?.unanswered;
    if (unanswered) return `not answered (${unanswered})`;
    return [
      ...Object.entries(said.answers).map(([key, value]) =>
        `${key} ${pick(value)}`.trim(),
      ),
      ...(said.annotations ? [JSON.stringify(said.annotations)] : []),
    ].join("\n");
  }
  const { decision, grantScope } = said.permissionDecision ?? {};
  // Claude Code saves a plain no and Esc in the same form.
  const verdict =
    { accept: "yes", reject: "no" }[decision] ?? decision ?? "no, or Esc";
  return [
    `${verdict}${grantScope ? ` (${grantScope})` : ""}`,
    ...(said.userFeedback ? [said.userFeedback] : []),
  ].join("\n");
}
