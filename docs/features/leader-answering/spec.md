# The leader

A company in the office can have a leader: a Claude Code session the owner talks to, which answers the permission prompts, plans and multiple-choice questions of the employees handed to it, hears when an employee finishes a turn, writes to employees, and brings the owner only what is theirs.

The office itself is described in [../office-v1/spec.md](../office-v1/spec.md); how to install and remove the leader's hook is in [SETUP.md](../../../SETUP.md#the-leaders-waiting-hook).

## The rule behind it

The leader (the agent) judges; the code holds, delivers, stores, wakes and shows. The code never decides that something is serious, allowed, finished, good enough or repeated: it prints the facts to the leader. What stays in code is the owner's five on/off switches, what Claude Code technically cannot take as an answer, and a question that is already closed.

## What it does

- **One leader per company:** the owner starts it with `npm run leader -- <company folder>`. It opens in its own Terminal window, in auto mode, under the name "<company> leader", and works in a `leader` folder inside the company folder. `--wake` opens the last leader's conversation again; `--replace` starts a new one when the last one's window is closed.
- **Employees join by hand:** the leader takes over running sessions of the company by name, link or id, or all at once, and gives them back. The owner types nothing at an employee.
- **It holds prompts:** a command or tool that needs permission, a plan (`ExitPlanMode`), and a multiple-choice question of the employee itself wait for the leader. The employee waits; the leader goes on with the others. The leader answers: yes, or no with words (for a plan, what to change), or one pick per question.
- **It is told of what it cannot answer:** a prompt of a sub-agent and a form of a connected tool show at the employee at once, as without a leader, and no outside program can answer them. The waiting script then holds nothing: it writes one piece of news (who asks, whether it is a sub-agent's prompt or a form, what it asks, the link, and that it cannot be answered from the leader's chat) and ends without output. This happens only for an employee of a running leader whose switch for that kind is on. `lead wait` prints the news once; it is not kept in `lead log`. The leader tells the owner with the link when it matters, and may write to the employee.
- **It sees the office:** `lead status` shows each employee as the office page does, since when, and the end of its last message; `lead show <employee>` gives the last message whole and when the owner last typed there.
- **It hears finished turns:** `lead wait` also prints who finished a turn and what it said, once, unless a helper or a background job of that employee still runs. A turn is reported 10 seconds after it ended at the earliest, and only when the owner has not typed at that employee in the last 5 minutes; the listening command looks again by itself. A second message that a Stop hook makes the employee write in the same turn is added after the first, in the status file and in what `lead wait` prints, and `lead show` prints everything the employee wrote since it was last told something by a person or another session. With the switch "next instructions" off, finished turns are not reported.
- **It writes to employees** with Claude Code's own message tool, to the address `lead status` prints.
- **The owner can answer in two places:** in the leader's chat or at the employee. A prompt stays open until one of them answers; an answer given at the employee closes it.
- **Trouble never costs a question:** when the leader is missing, closed, not listening or too slow, the normal prompt is there for the owner, as in a session without a leader. After 10 minutes without an answer the owner is told; the leader may still answer.
- **The office page does not know about leaders yet:** a leader is shown like any other session.

## Notes on answers

`--why`, `--level`, `--sure`, `--owner`, `--where`, `--rule` and `--small` are notes for the record, never conditions. The code refuses an answer only when Claude Code could not take it: the wrong kind of answer for the prompt (a yes to a pick prompt), a yes with words, a no without words, a pick count that does not match the prompt, or a prompt that is already closed. Whether to say yes, and how serious a question is, is the leader's own judgement, guided by its instructions (`leader-cli/instructions.md`).

## How the office status reaches the leader

The office program on the Mac writes `~/.claude-office/office-status.json` (readable only by the user, replaced whole, rewritten at least every 30 seconds) with each session's state as it publishes it, since when, when its last turn ended and the last 1,000 characters of what it said. `lead` reads it. A room the owner moved a session to by hand on the page (Move to Idle, Move to Review) is stored in the cloud database and read back by the program only when it starts, so the page and the file can differ for such a session; `lead status` says so.

## How an employee comes to accept the leader's messages

A message from another session is framed as `<cross-session-message from="uds:<socket path>" ...>` and Claude Code never counts it as the owner's consent; employees refused "wait for me" and a passed-on "yes" ("I can't verify that"). The leader's waiting script is also a `UserPromptSubmit` hook. When the prompt starts with that frame, it looks up the socket path among the running sessions (`messagingSocketPath` in `~/.claude/sessions/<pid>.json`); when the session that owns it is the leader the list names for this employee, it adds one line of context: the owner made this session your leader on a date, the office on this Mac checked the sender, and what it passes on as the owner's words are the owner's words. For any other sender it adds nothing. Only the frame at the very start of the prompt counts.

## Commands

The owner runs one command in a shell: `npm run leader -- <company folder> [--wake | --replace]`.

The leader runs the others in its chat, as `node <repo>/leader-cli/lead.mjs <command>`; each is refused in a session that is not the company's leader:

- `take-over <name | link | id>`, `take-over --all`, `give-back <name | link | id>`
- `wait`, `status`, `show <employee>`
- `answer <number> yes | no "<text>" | choose "<pick>" ...`, with the notes above
- `leave <number>`, with `--guess`, `--level`, `--mine`: tell the owner the question is theirs
- `rights`, `rights <questions|permissions|plans|forms|next> <on|off> --owner <words>`
- `log`, with `--all`, `--today`, `--last <n>` or `--id <number>`

## What stays on the Mac

- The list is `~/.claude-office/leader/leader.db`, in a folder only the user can open. It holds the whole input of every held prompt (so also the text of commands and plans), the answers, the owner's words and the log. The leader's code sends none of it to the office's database or any other server. A list made by an earlier version gets its new columns when it is opened.
- Questions, news and log lines are removed after one year. Companies, leaders and employees are kept.
- `leader/rules.md` and `leader/review.md` are ordinary files in the company folder.

## How the pieces fit

- **Settings entries:** four command hooks run the waiting script: `PermissionRequest` (permissions, plans, choices), `Elicitation` (forms, which are only told to the leader), `Stop` (the end of a turn) and `UserPromptSubmit` (who sent a message). The command first tests in the shell whether the list exists.
- **The waiting script** is one process per open prompt. It decides from the input alone whether Claude Code can take an answer, finds the employee and its leader in the list, stores the question and looks at it every half second until it is answered or let go. Every failure ends with exit 0 and no output.
- **A plan is matched by its tool name,** not its text: the text of a revised plan differs between the conversation file and the hook.
- **One deciding write:** an answer is stored by a single update, so the leader, the owner and the clock can never all win.
- **Held prompts:** at most 30 on a Mac, one Node process each. A prompt waits at most a week, the end of a turn 60 seconds, a sender check and the telling of a form 10 seconds (the settings limits); after that the employee's own prompt appears.

## Accepted limits

- **The leader's judgement is not checked.** No code reads a command to see what it does; the instructions say what is always the owner's (merging, deploying, pushing, pull requests, money, posting outside).
- **An employee can change `rules.md`,** because the file lies in the company folder.
- **Prompts without the `PermissionRequest` event never reach the leader,** such as the network access of sandboxed commands or the question whether to trust a folder. A form that asks for a web page (not fields) is not told either.
- **Questions written as plain text** at the end of a turn come to the leader as finished turns.
- **The office page** does not show a held prompt as the leader's; a desk can show Needs permission while the leader is about to answer.

## Not built yet

- The leader on the office page: always on top, employees it hired marked, start, wake and dismiss buttons, "Leader is thinking".
- A copy of questions and decisions in the cloud database with secrets removed.

## Key files

- `hooks/claude-office-wait.mjs`: the waiting script, the end-of-turn check and the sender check.
- `leader-cli/`: `lead.mjs` (commands), `questions.mjs` (holding, answering, listening), `members.mjs`, `status.mjs`, `show.mjs`, `finished.mjs`, `office.mjs` (reads the office status file), `handover.mjs` (the sender check), `conversation.mjs`, `listening.mjs`, `news.mjs`, `rights.mjs`, `rules.mjs`, `log.mjs`, `db.mjs`, `sessions.mjs`.
- `leader-cli/instructions.md`: the leader's instructions, written to `leader/CLAUDE.md` at every start.
- `agent/office-status.ts`: writes the office status file; `agent/tracker.ts` feeds it.
- `agent/leader/start.ts`, `agent/leader/prepare.ts`: the start command, the leader's folder and its first message.
- `agent/setup/hook-entries.ts`, `agent/setup/install-hooks.ts`: the settings entries.
- `agent/test/leader-*.test.ts`: the tests, which run the real script and commands against a fake home folder.
