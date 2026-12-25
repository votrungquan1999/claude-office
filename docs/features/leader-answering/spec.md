# The leader answers employees' questions

A company in the office can have a leader: a Claude Code session the owner talks to, which answers the permission prompts and multiple-choice questions of the employees handed to it and brings the owner only what is theirs to decide.

This file is the living spec of the leader. The office itself is described in [../office-v1/spec.md](../office-v1/spec.md); how to install and remove the leader's hook is in [SETUP.md](../../../SETUP.md#the-leaders-waiting-hook).

The leader is planned in three parts. Only the first one, answering, is built, as ten behaviors. The second (plans, forms, next instructions, suggested rules) and the third (the leader on the office page, the copy in the cloud) are not built; see [Not built yet](#not-built-yet).

## Sections

- [What it is](#what-it-is)
- [Words used here](#words-used-here)
- [Behaviors](#behaviors)
- [Commands](#commands)
- [What stays on the Mac](#what-stays-on-the-mac)
- [How the pieces fit](#how-the-pieces-fit)
- [Timings and limits](#timings-and-limits)
- [Decisions worth knowing](#decisions-worth-knowing)
- [Accepted limits](#accepted-limits)
- [Not built yet](#not-built-yet)
- [Open items](#open-items)
- [Key files](#key-files)
- [Quality record](#quality-record)

## What it is

- **One leader per company:** the owner starts it on the Mac with `npm run leader -- <company folder>`. It opens in its own Terminal window, in auto mode, under the name "<company> leader", and works in a `leader` folder inside the company folder.
- **Employees join by hand:** the leader answers only for sessions the owner handed over in its chat, by name or all at once.
- **It answers what it is sure about:** permission prompts and multiple-choice questions it rates as not severe. Everything else goes to the owner, with the leader's own guess.
- **The owner can answer in two places:** in the leader's chat or at the employee. A question that is the owner's stays open until one of them answers it. The employee waits; the leader does not, and goes on with the others.
- **Trouble never costs a question:** when the leader is missing, closed, not listening or too slow, the normal prompt is there for the owner, as in a session without a leader.
- **The office page does not know about leaders:** a leader is shown like any other session.

## Words used here

- **Employee and company:** an employee is one Claude Code session; a company is one folder on one Mac with everything inside it.
- **Prompt:** the question as Claude Code shows it at the employee.
- **The waiting script:** `hooks/claude-office-wait.mjs`. Claude Code runs it just before it asks something. It holds a question by waiting for an answer, and lets go by ending without output, which leaves only the normal prompt.
- **The list:** the small SQLite file on the Mac that holds the companies, leaders, employees, questions, news and log.
- **Listening and busy:** the leader hears new questions through the background command `lead wait`. It listens while that command runs, and is busy while it works on a turn.
- **Undecided:** the leader has neither answered the question nor left it to the owner.
- **Helper:** a sub-agent of a session.
- **Not severe, medium, severe:** how bad a wrong answer would be. Not severe is easy to undo; medium is costly to change later or changes what the owner asked for; severe cannot be undone, is seen by other people, or touches live systems, money or private data.
- **Small visible choice:** a multiple-choice question about wording, layout or names.

## Behaviors

### Starting a leader

- `npm run leader -- <company folder>` opens the leader's window with Remote Control and sends a first message: which folder is the company, to read its instructions first, and which rights are on or off. The three rights that do nothing yet are marked "not built yet". The reply repeats the folder and says that it must be the one the office shows as the company, because the Mac cannot check that.
- The first start adds three entries to `~/.claude/settings.json`, after a backup of its own; a later start changes them only when they are out of date. `npm run setup` must have run on the Mac before.
- Every start writes `leader/CLAUDE.md` (the instructions) anew, also when somebody changed it. `leader/rules.md` (the owner's rules) and `leader/review.md` (the review list) are created only when missing.
- In a folder Claude does not trust yet, or when the Mac cannot tell, the window opens all the same and the reply says that Claude may first ask there whether to trust the folder; the leader starts working only after that.
- A start is refused in one sentence, with no leader started, when:
  - the folder does not exist, or is a leader's own folder;
  - the company's leader is running (the reply gives its link when it has one), or its window was opened less than a minute ago;
  - the company's last leader has a closed window; the reply names `--wake` and `--replace`;
  - a leader of a folder inside or around this one is running;
  - `leader/CLAUDE.md` exists, was not written by the office, and no leader of this company worked there before;
  - `leader` is a plain file, or the folder cannot be written;
  - the office is not set up on this Mac, or the settings file has `disableAllHooks` on or cannot be changed safely.
- **`--replace`** starts a new leader when the last one's window is closed. It has the same employees, rules file and rights. If the old one is opened again later, it is an ordinary session, unless the company has no other leader by then.
- **`--wake`** opens the last leader's conversation again in auto mode, under its name, with a first message that says it is still the leader and which rights are on. It is refused when there is no leader to wake, when it runs, or when it has no saved conversation (then `--replace`).
- Of two starts or wakes at the same moment, one opens a window and the other is refused as "just starting". When the window cannot be opened, the new leader is marked gone, or the woken leader's record is put back.
- **Not for the owner:** `--trial <folder>` puts the settings entries and the list into that folder, for checks with real sessions. The Mac's own settings and list stay as they are.

### Handing employees over and taking them back

- **"Take over <name>":** a running session joins when it was started in the company folder or a folder inside it. It is found by its link, its id, the beginning of its id (at least 4 characters) or its name; capitals and accents do not matter. A whole name goes before a part of a name.
- A name that fits several sessions takes nobody; the reply lists them with folder, start time, short id and link. A session of that name outside the company does not block the one inside. A name that fits nobody gets the list of sessions the leader can see in the company.
- An employee of another company is not moved. A leader, a `claude -p` run and an Agent SDK program are never employees.
- **"Take over everyone":** all running sessions of the company join, also ones the owner works in, but not a leader or another company's employee; the reply names who joined and who was left out. Sleeping sessions are not included, because the Mac's files list only running ones.
- A prompt that is already open at the hand-over stays the owner's.
- An employee, and the leader itself, stays the same through `/clear` (also several in a row) and through sleeping and waking in a new process. Another conversation opened in the window with `/resume` is not the employee until it is handed over too.
- **"Give back <name>":** the employee leaves the leader. A question the leader had not decided is then open only at the employee; one that was already the owner's stays open in both places.

### Answering a permission prompt

- When an employee stops on a permission prompt, the leader gets the question: its number, the employee's name as it is now, the folder, whether a helper asks, and the whole command or tool input. The employee's text is quoted line by line, so nothing in it can pass for the owner or for an order.
- The leader answers yes or no, always with a reason, a level and how sure it is. A yes covers this one request, never "don't ask again", and carries no words. A no needs words that the employee reads.
- Several prompts can be open at once, also at one employee; each gets its own answer.
- After a no that was not given at the employee (the leader's, the owner's in the chat, a rule's, or one that never arrived), a yes to the same tool with exactly the same input from that employee is no longer the leader's to give alone: it needs the owner's words or a rule. A no is still the leader's to give. This holds after `/clear` too, and only for permission prompts.
- The leader's own prompts always go to the owner.

### Answering a multiple-choice question

- The leader sees every question of the prompt with its options and their explanations, and gives one pick per question. A question that allows several choices takes several labels. A text that is not an option is passed on as an own answer, and the reply says so.
- An answer that leaves out a question of the prompt, or that could be read in two ways, is refused and the prompt stays open.
- For a small visible choice with exactly one option marked "(Recommended)", the leader's instructions tell it to take that option and mark it as small. The choice goes on `review.md`, one line per question (the question, the choice, the employee), at the moment the answer is handed in. An answer that never arrived is not on it. If the file cannot be written, the reply tells the leader to tell the owner about the choice itself.

### A question that is the owner's

- The leader leaves a question to the owner with a level and its own guess in its own words; without a guess, or with a copy of the question, it is refused. With several questions in one prompt it gives a guess for each and names which one is the owner's; the whole prompt then stays open.
- The reply is the text for the owner: who asks, in which folder, the link (or that the session has to be opened on the Mac), the question, the guess, and the suggestions for the other questions.
- The employee waits without a time limit from us. The leader cannot answer the question by itself any more; it can only change its guess or raise the level.
- **A helper's question** stays in the leader's chat, and the text says that it may not show at the employee. After "show it at the employee" the script lets go and the prompt appears there; this chat can then no longer deliver an answer. It works for any held question.

### The owner answers in the leader's chat

- The leader passes the answer on with the owner's words and where they were said, or with a whole line of `rules.md`. The record keeps which one it was.
- What an answer needs depends on the level:
  - **Not severe:** the leader's own judgment. Once the question is the owner's, or for a yes to a permission request that already got a no (see above), the owner's words or a rule.
  - **Medium:** the owner's words or a rule.
  - **Severe:** the owner's words. A rule never counts.
- The level that counts is the higher of the one named before and the one named now, so a refused answer cannot be repeated with a lower level.
- The answer covers all questions of the prompt at once. A permission yes with a condition is passed on as a no with those words.
- The command says how it went: handed in (and whether the employee's conversation already shows the result), stored but not arrived yet, or not delivered, with the place where the owner can answer instead. When the list cannot be written, it says that nothing was handed in.

### The owner answers at the employee

- A prompt that shows at the employee can be answered there at any time, also while the leader is thinking, and that answer counts. The script finds the prompt's own call in the employee's conversation file (a helper's in the helper's file) and closes the question when its result is there. Esc counts as settled too.
- With several prompts open, only the settled one closes. Two equal calls in one message stay held until both have a result, because nothing tells them apart. In any doubt the question stays open.
- A later answer of the leader is refused; it is told that the question was closed at the employee and not to bring it up again.
- For a question the leader takes to be the owner's, it reads once that it was settled, with its next questions or before the next reply of a `lead` command. This never wakes it.

### When something is wrong with the leader

- **At once only at the employee, without output from the script:** no leader, a leader that is closed, at a prompt of its own, or neither listening nor busy (looked at again for 2 seconds first); the right switched off; 30 questions already held on the Mac; a list that is missing, locked, unreadable or from a newer version; input the script does not know; two questions with the same text in one prompt; an employee in the `dontAsk` mode (Claude Code refuses there by itself); no usable Node; and every plan and form.
- **After 10 minutes,** counted by the clock from the moment the employee asked, or when the leader could not hear for 30 seconds, an undecided question becomes the owner's. The leader is told, and its own judgment no longer counts. A helper's question is let go to the employee instead, because nobody would see it otherwise.
- **The leader closes:** every question it held is let go, also those of the owner, and stays open at the employee. A leader woken in a new process keeps them if it is back before a script looks.
- **The employee closes, or starts another conversation:** the question is closed, and the leader is told if it knew of it.
- **The waiting script ends early:** the leader's next command notices, closes the question and says that the prompt may still be open at the employee.
- **The list is deleted, moved or replaced, or cannot be reached for 20 looks in a row:** the script lets go.

### The leader keeps listening

- `lead wait` prints new questions and news, always with all of the owner's rules, and ends, which wakes the leader. Only one runs at a time, and it ends by itself when its leader closes, is replaced or is woken elsewhere.
- At the end of each turn the leader is sent back to work when nobody listens or a question is undecided. A listening command that is just starting gets 3 seconds, and an undecided question may wait while a helper of the leader is still running.
- After two refusals in a row, the third time the leader may stop. Its chat then says that it stopped listening, its undecided questions become the owner's without a guess (a helper's question is let go to the employee instead), and the owner's next message there makes it listen again. The count starts over when the problem is solved or after 30 minutes.
- What was printed counts as handled only when the same process listens again in the same conversation. After a crash, a wake or `/clear` it is shown once more, marked as seen before. An undecided question is repeated once when the leader listens again.
- `lead status` shows everything a leader needs after its memory was shortened: its employees (those that do not run are marked, and only counted when there are more than five), the rights, each open question with its text and whose it is, and the rules.

### Switching the leader's rights

- A company has five switches: questions, permissions, plans, forms and next instructions. All are on at first; the last three can be switched but do nothing yet.
- The leader changes one only with the owner's words, which are kept in the log. The switches belong to the company, so every later leader finds them as they were left.
- When a switch goes off, new prompts of that kind stay at the employee, an undecided one is let go, and an answer to it is refused. What the owner already holds stays held and takes the owner's words, but no rule. Switching on again counts only for new prompts.

### Asking what the leader decided

- `lead log` lists the small choices since the owner last asked, one line per question, and counts the other decisions and the older ones. Only this plain form moves "since the owner last asked".
- `lead log --all` shows each decision of that same period in full, as often as asked, and counts newer ones. `--today`, `--last <n>` and `--id <number>` show other periods or one question. Long texts are cut at 200 characters, except with `--id`.
- In full means: the question, the answer with the words of a no, the reason, the level, how sure the leader was, when, and who decided it: the leader, a rule (with its text), the owner in the chat (with their words and where they said them), closed at the employee (the answer is not known), or nobody (with why it ended and the leader's guess).
- An answer that did not arrive is shown as such and never as a small choice; one without a result in the conversation is marked as not confirmed.
- The list covers the whole company, also the decisions of earlier leaders, for one year. A prompt that never reached the leader is not in it.

## Commands

The owner runs one command in a shell:

- `npm run leader -- <company folder> [--wake | --replace]`

The leader runs the others in its chat, as `node <repo>/leader-cli/lead.mjs <command>`; the full path is in its instructions. Each one is refused in a session that is not the company's leader.

- `take-over <name | link | id>`, `take-over --all`, `give-back <name | link | id>`
- `wait`, `status`
- `answer <number> yes | no "<text>" | choose "<pick>" ... --why <reason> --level <level> --sure <0-100>`, with `--small`, `--owner <words> --where chat|employee` or `--rule <line>`
- `leave <number> --level <level> --guess <guess>`, with `--mine <numbers>` for a prompt of several questions
- `show-at-employee <number>`
- `rights`, `rights <questions|permissions|plans|forms|next> <on|off> --owner <words>`
- `log`, with `--all`, `--today`, `--last <n>` or `--id <number>`

## What stays on the Mac

- The list is `~/.claude-office/leader/leader.db`, in a folder only the user can open. It holds the whole input of every held question (so also the text of commands), the answers, the owner's words and the log. The leader's code sends none of it to the office's database or any other server.
- Questions, news and log lines are removed after one year, at a start and whenever the leader starts to listen. Companies, leaders and employees are kept.
- The privacy guarantees of the office are unchanged: the office's own hook and agent handle a leader and its employees like any other session.
- The leader is a Claude session, so what it reads becomes part of its conversation with Claude, like the input of any session.
- `leader/rules.md` and `leader/review.md` are ordinary files in the company folder. In a git repo the `leader` folder shows as a new folder.

## How the pieces fit

- **Settings entries:** three command hooks run the waiting script: `PermissionRequest` (permission prompts and multiple-choice questions), `Stop` (the end of a turn) and `Elicitation` (forms; does nothing yet). The command first tests in the shell whether the list exists, so on a Mac without one Node does not start.
- **The waiting script** is one process per open question. It decides from the input alone whether a prompt may be held, finds the employee and its leader in the list, stores the question and looks at it every half second until it is answered or let go. Every failure ends with exit 0 and no output.
- **The leader's commands** (`leader-cli/`) read and write the same list. Before each command, rows follow their sessions, questions with a dead script or a passed deadline are settled, and handed-in answers are checked for their result.
- **One deciding write:** an answer is stored by a single update that checks again whose question it is, its level, the right and the time left, so the leader, the owner and the clock can never all win.
- **Who is who:** a session is known by its process (id and start time) and its conversation, compared with Claude Code's own session files. The note Claude Code writes at the top of a conversation started with `/clear` tells it apart from `/resume`.
- **The start command** reuses the window opening of a hire (`agent/terminal-launch.ts`) and the hook installer (`agent/setup/install-hooks.ts`).
- **What is code and what is instruction:** code enforces the levels, the owner's words, the rights, the deadline and the single answer. How severe a question is, what counts as small, whether a rule fits and whether the owner really said the quoted words rest on `leader-cli/instructions.md` alone.

## Timings and limits

- The leader's time per question: 10 minutes. A leader that cannot hear: 30 seconds. A leader that runs but does not listen when a prompt opens: looked at again for 2 seconds.
- Held questions: at most 30 on a Mac, one Node process each (about 54 MB, measured on one Mac).
- Limits in the settings: one week for a prompt, 610 seconds for a form, 60 seconds for the end of a turn.
- With a list on the Mac, each prompt and end of turn of a session without a leader costs about 80 ms (measured on one Mac).
- The script looks at the list every 0.5 seconds and at its leader every 2 seconds. It reads its input for at most 3 seconds and 2 MB. After a stop signal it looks up to 1 second for the result Esc writes.
- `answer` waits up to 3 seconds for the hand-in and then up to 5 seconds for the result; later commands look for a missing result for one hour.
- A leader whose process is not seen yet counts as starting for 60 seconds.

## Decisions worth knowing

- **The leader is a normal Claude Code session:** the owner talks to it on the Mac, on claude.ai or on the phone, with no chat built into the office.
- **Questions go through a list, not through messages:** the script writes the question and waits, so nothing gets lost while the leader is busy, and every decision is recorded.
- **An employee that needs an answer waits, the leader does not:** closing the question and asking again in plain text was rejected.
- **Always the owner's:** merging, deploying, every push and pull request, money and posting outside. Only the leader's instructions enforce this; the owner rejected a technical lock.
- **All rights on from the start:** the owner wants the fewest questions; each right has its own switch, and switches belong to the company so that a new leader cannot bring one back.
- **Rules may answer medium questions, never severe ones:** fewer questions for the owner, without a standing yes to anything that cannot be undone.
- **Nobody checks a quoted yes:** the owner chose to answer everything from the leader's chat over clicking for each command.
- **No undo for small choices:** the owner reviews them afterwards; if they disagree, the leader notes it and tells the employee when the owner says so.
- **After 10 minutes the leader's own decision no longer counts:** a late one could surprise the owner while they answer.
- **The conversation file alone closes a question:** the session status was wrong for a helper's question in a real test.
- **A closed leader is not replaced silently:** the Mac cannot tell asleep from gone, and the old chat would stop being the leader without a word.
- **The hook is added at the first leader start,** after a backup, not by `npm run setup`; a Mac without a leader is left alone.
- **A `leader` folder of somebody else stops the start:** no file is lost. The office's own file carries a mark and is replaced each time, so a leader always has the current instructions.
- **The list is a local SQLite file:** it comes with Node, and no session needs the network or the database login to ask or answer.

## Accepted limits

- **The leader's judgment is not checked.** A push hidden in a chain of commands and rated not severe would go through on the leader's yes; no code reads the command. The `--small` mark is likewise not compared with the "(Recommended)" option.
- **An earlier no is recognised only for exactly the same input.** For one that is nearly the same, the instructions tell the leader to leave it to the owner.
- **An employee can change `rules.md`,** because the file lies in the company folder. A rule never answers a severe question, and the log shows the rule behind each decision.
- **Another session of the same user could pretend to be the leader** or change the list; nothing technical stops that.
- **Prompts without the `PermissionRequest` event never reach the leader,** such as the network access of sandboxed commands or the question whether to trust a folder. What auto mode allows by itself does not reach it either.
- **Questions written as plain text** at the end of a turn stay with the owner.
- **The office page:** a desk can show Needs permission for a short time while the leader is about to answer, a listening leader can stand under Needs you, and a helper's held prompt does not show.
- **The Wake button of the office page** opens a leader without a first message, so the owner has to write it one before it listens.
- **Two equal calls in one message:** if one of them never gets a result, the question stays held until the leader or the owner answers it in the chat or it is let go.
- **An answer whose command runs longer than an hour** stays "not confirmed" in the log.
- **Removing the hook is by hand,** as described in SETUP.md; the entries stay after the last leader closes.

## Not built yet

The second part, the leader keeps work going:

- Approving a plan or asking for changes. Every plan goes to the owner.
- Filling in or declining a form of a connected tool. Every form goes to the owner.
- Hearing that an employee finished a turn, and giving it the next instruction.
- Suggesting a rule after a new answer of the owner. The owner can already ask for a rule or write one into `rules.md`.

The third part, the leader in the office page:

- Showing who a company's leader is, and starting or waking it from the page.
- A mark while the leader is thinking about a question, and a helper's held question under Needs you.
- Employees hired from the office joining the leader by themselves.
- A copy of questions and decisions in the cloud database, kept for one year, with passwords, keys and tokens removed before it leaves the Mac. It changes the privacy guarantees of the office, which have to be rewritten with it.

Outside these three parts: hiring by the leader, handing over to a fresh leader when its conversation gets long, hourly reports and pushes to the phone, a separate rating of how severe a question is, and a limit on what a leader spends.

## Open items

- The ten behaviors are one commit each on the branch `feat/leader-answering`, after commit 181bfc7 (the last one holds the decision list). There is no pull request yet.
- No leader has been started with the Mac's own settings and list. The first real start is the check that the settings file is changed as intended and that the script is found through the `~/.claude/claude-office` link.
- Not seen with real sessions: a leader started in a folder Claude does not trust yet, a prompt in auto mode that no rule forces, a prompt for a tool of a connected service, what claude.ai and the phone show while the leader is thinking, waits of many hours, and a Mac that sleeps while a question is open.
- Two choices for the owner before the third part: whether the leader's own card leaves out the folder name (it would say "leader" twice), and what the page shows for a helper's question that waits in the leader's chat.

## Key files

- `hooks/claude-office-wait.mjs`: the waiting script and the end-of-turn check.
- `leader-cli/lead.mjs`: the leader's commands; `questions.mjs` (holding, answering, leaving, listening), `members.mjs` (hand-over, give-back, following sessions), `conversation.mjs` (which prompt was settled at the employee), `listening.mjs` (the end of a leader's turn), `news.mjs`, `status.mjs`, `rights.mjs`, `rules.mjs`, `log.mjs`, `sessions.mjs` (processes and Claude Code's session files), `db.mjs` (the list).
- `leader-cli/instructions.md`: the leader's instructions, written to `leader/CLAUDE.md` at every start.
- `agent/leader/start.ts`, `agent/leader/prepare.ts`: the start command, the leader's folder and its first message.
- `agent/setup/hook-entries.ts`, `agent/setup/install-hooks.ts`: the settings entries; `agent/setup/index.ts` keeps them current where they exist.
- `agent/terminal-launch.ts`: the windows of hires, wakes and leaders.
- `agent/test/leader-*.test.ts`: the tests, which run the real script and commands against a fake home folder; `leader-world.ts`, `run-leader.ts`, `run-hook.ts`, `fake-conversation.ts` and `claude-contract.ts` are their helpers.
- `SETUP.md` (section "The leader's waiting hook"), `README.md`.

## Quality record

- 13 leader test files with 323 tests, run on the last of those commits in four groups: 322 passed. One test in `leader-owner-answer.test.ts` (naming a lower level after a refusal) failed once on a busy Mac and passed in three of three runs alone.
- Conformance check of the ten behaviors: all valid, eight of them with caveats; the ones that needed a change were fixed.
- An adversarial pass over a catalog of 77 risks led to fixes such as employees with the same name, small choices missing from the review list and hooks switched off in the settings. What rests on the leader's instructions alone was left as it is (see [Accepted limits](#accepted-limits)).
- Mutation pass: 27 mutants, 20 killed, 7 survived. Six of the survivors have tests now; one is left, a leader that goes away in the instant between the script's look and its write, which cannot be reached without a test hook in the code.
- Two rounds with a real leader and up to four real employees (Claude Code 2.1.352, in trial folders). Confirmed: starting, waking, taking over, permissions and choices, a severe question left to the owner, the owner's answer in the chat and at the employee, helpers' questions, several prompts at once, plan mode and `dontAsk`, rights off and on, `/clear`, a leader closed with a question open, a leader that stops listening, and another tool's script that refuses while the leader is asked (the refusal wins). An answer took about 5 to 13 seconds.
- The first round found three faults, which the second round confirmed as fixed: an owner's answer missed when an employee makes two calls in one message, a wrong text after Esc, and answered questions the leader went on naming. The second round found one more, fixed afterwards: `lead status` listed employees whose window was closed without a mark.
