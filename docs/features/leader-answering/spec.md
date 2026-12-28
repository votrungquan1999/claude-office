# The leader

A company in the office can have a leader: a Claude Code session the owner talks to, which answers the permission prompts, plans and multiple-choice questions of the employees handed to it, hears when an employee finishes a turn, writes to employees, keeps the owner's page tidy, hires, wakes, dismisses and compacts employees, and brings the owner only what is theirs.

The office itself is described in [../office-v1/spec.md](../office-v1/spec.md); how to install and remove the leader's hook is in [SETUP.md](../../../SETUP.md#the-leaders-waiting-hook).

## The rule behind it

The leader (the agent) judges; the code holds, delivers, stores, wakes and shows. The code never decides that something is serious, allowed, finished, good enough or repeated: it prints the facts to the leader. What stays in code is the owner's five on/off switches, what Claude Code technically cannot take as an answer, and a question that is already closed.

The same holds for the texts a script gives the leader (news, status, replies, its first message): they hold facts, and mark whose words a quoted text is, and never say how to work. Its instructions (`leader-cli/instructions.md`) hold the goal, the owner's limits and what Claude cannot guess; what a command does and its forms are in the help that `lead` prints.

## What it does

- **One leader per company:** the owner starts it with Start leader on the office page or `npm run leader -- <company folder>`. It opens in its own Terminal window, in auto mode, under the name "<company> leader", and works in a `leader` folder inside the company folder. Wake on the page, or `--wake`, opens the last leader's conversation again as a leader; `--replace` starts a new one after the last one was dismissed.
- **It comes back by itself:** a leader that ended without a Dismiss (a crash, a closed window, /exit, a Mac restart) is woken once by the office program, with the page's own Wake order. The program looks after each 5-second check of what runs, and so also after its own start, for leaders whose saved desk is "not running" and whose process is gone. Two leaders that ended together are woken one after the other, because orders run one by one and one that waited over 30 seconds never runs. The first message of a woken leader says when the Mac was started. A refused wake is not tried again until the program starts anew; each new window that ends counts again. A dismissed leader went home and stays away. Employees stay asleep.
- **Employees join:** the leader takes over running sessions of the company by name, link or id, or all at once, and gives them back. A new hire from the page joins by itself while the company's leader runs or is starting; a session the owner starts by hand waits for take-over. The owner types nothing at an employee.
- **It holds prompts:** a command or tool that needs permission, a plan (`ExitPlanMode`), and a multiple-choice question of the employee itself wait for the leader. The employee waits; the leader goes on with the others. The leader answers: yes, or no with words (for a plan, what to change), or one pick per question. Behind each pick the employee reads that its leader made it, and from what: the owner's words or the owner's rule, quoted, or its own judgement, which the owner has not seen. The list keeps the bare pick.
- **It is told of what it cannot answer:** a prompt of a sub-agent and a form of a connected tool show at the employee at once, as without a leader, and no outside program can answer them. The waiting script then holds nothing: it writes one piece of news (who asks, whether it is a sub-agent's prompt or a form, what it asks, the link, and that it cannot be answered from the leader's chat) and ends without output. This happens only for an employee of a running leader whose switch for that kind is on. `lead wait` prints the news once; it is not kept in `lead log`.
- **It sees the office:** `lead status` shows each employee as the office page does, since when, how large its conversation is, and the last 1,000 characters of its last message; `lead show <employee>` gives everything it wrote since it was last told something, and when the owner last typed there.
- **It hears finished turns:** `lead wait` also prints who finished a turn and what it said, once. When a background command of that employee still runs (a shell command or a Monitor), the turn is told too, with that fact, because the office shows the employee as Working; the office program marks this in its status file (`onlyCommandsRun`). While a helper (sub-agent) or a workflow of it still runs, the turn is not told, because the employee goes on by itself. A turn is reported 10 seconds after it ended at the earliest, and only when the owner has not typed at that employee in the last 5 minutes; the listening command looks again by itself. A second message that a Stop hook makes the employee write in the same turn is added after the first, in the status file and in what `lead wait` prints, and `lead show` prints everything the employee wrote since it was last told something by a person or another session. With the switch "next instructions" off, finished turns are not reported.
- **It reports every 1 to 2 hours:** its instructions ask for one report when something changed (what the owner must decide, answers to questions the owner asked, news) instead of a message at each piece of news, and earlier only when waiting would do harm. It sets the timer itself with Claude Code's own tool; nothing in this repo keeps the time.
- **It reaches the owner's phone:** every start and wake of a leader turns on Claude Code's switch "Push when Claude decides" (`agentPushNotifEnabled`) for that window only, with `--settings`; the owner's saved settings and the employees stay as they are. The leader sends each report's main point, and anything urgent, with Claude Code's own PushNotification. A trial leader runs with the trial's own settings file instead.
- **It learns what the owner said:** every 5 minutes the office program copies the owner's answers and typed messages, and the leader's own messages to employees, word for word into the list, also while no leader runs. `lead log` then shows the owner's answer beside the leader's guess, and `lead history` what was said in the company (see [The record](#the-record)).
- **It writes to employees** with Claude Code's own message tool, to the address `lead status` prints.
- **It uses group leaders:** ordinary short-lived sub-agents of the leader that read what was said at the employees it gives them, pass on its own decisions (an owner's yes the leader passes on itself), keep a page per employee in `leader/employees/`, and return only what the leader or the owner must know. Only the instructions describe them; the office has no code that starts, counts or tells them apart. When and how many is the leader's judgement. An employee's reply to one comes to the leader's own chat.
- **The owner can answer in two places:** in the leader's chat or at the employee. A prompt stays open until one of them answers; an answer given at the employee closes it. A leader that had left the question to the owner learns that it is over with the next message in its chat, its next command (other than `show` and `history`, which its sub-agents run too) or the next news, whichever comes first; it is not woken for it.
- **Trouble never costs a question:** when the leader is missing, closed, not listening or too slow, the normal prompt is there for the owner, as in a session without a leader. A leader that comes back is told of a question it had seen and that was let go when it ended: that the owner can answer it at the employee, with the link. After 10 minutes without an answer the owner is told; the leader may still answer.
- **It moves and names employees on the page:** to Idle or Review, to another place in the owner's list, and under another name, by the same rules and the same code as the owner's own buttons. A move the page has no button for (for example Idle for an employee that waits for a permission) is answered with that fact. A new finished turn puts the employee back in Waiting for you.
- **It compacts employees and itself:** `lead compact <employee>` leaves a request that the add-on in that conversation picks up; the add-on runs `/compact` there with the leader's words, after the current turn when it is busy. `lead compact me` does the same in the leader's own conversation, which goes on in the same chat. `lead wait` tells how it ended, and for the leader itself that news is what starts its next turn. Nothing checks whether the notes were saved with /pre-compact-flush first: that is the leader's work.
- **It learns its own size:** `lead status` shows the size of the leader's own conversation. From 400k tokens on, each message in its chat and what `lead wait` prints also say it in one line, with the owner's wish: compacted at the next good moment, after /pre-compact-flush. Nothing compacts by itself and there is no upper limit. Employees get no such line; the news of a finished turn has the size of theirs.

- **It hires, wakes and dismisses employees, and restarts the office program:** each is the page's own order, with the page's own checks, and the reply says how it ended in the page's words. There is no confirmation and no limit on how many. After a Mac restart the leader's instructions tell it to wake nobody until the owner says so.
  - **Hire** (`lead hire`) opens a window in a folder that the office knows on this Mac inside the company. The employee is handled by the leader from the start and carries the "Started by leader" mark. A first message reaches the new conversation as if the owner had typed it, so its first line, added by the office, says: "This message is from <leader name>, the leader the owner made for this company; the owner did not type it." The desk's name leaves that line out.
  - **Wake** (`lead wake`) opens the conversation of an employee of the company that is asleep or went home, also one that is not in the leader's list; it is the leader's afterwards.
  - **Dismiss** (`lead dismiss`) ends a running conversation too, as the page's confirmed Dismiss does. What the page would tell the owner, such as a window that stays open or a conversation left running, is printed as the page's words.
  - **Restart** (`lead restart-office`) sets the page's restart signal and waits up to a minute for the new program; one that was started by hand cannot be restarted this way, and the reply says so.

## On the office page

- **Always on top:** the leader is the first row of every list it is in (Needs you, Working, Idle, Asleep, Everyone, the phone's lanes). It stands in the same rooms as every employee and can be moved to Idle; only its place inside a list is fixed, so it has no grip and no Move to top or bottom, and nothing is placed above it. While the pointer is in the Working lane, that lane keeps its order, also for the leader.
- **Marks:** the leader's row has the word "Leader". Employees have a small "L" on their picture: an outline for "Handled by leader" (taken over, or hired from the page while a leader runs), filled for "Started by leader" (hired by the leader). The details card writes the words out. Give-back takes the mark away.
- **No folder name:** the leader's rows and desk label leave out its own folder, "leader"; the details card shows it.
- **Start leader** stands next to Hire while the viewed company has no leader with a desk, awake or asleep. After a dismiss it starts a new leader; the dismissed one can be woken from Went home instead, until a new one replaced it. A Mac whose agent is older than 0.6.0 says so.
- **Wake and Dismiss** work as for a hire, also for a leader started in a terminal. A wake, also one of Wake all, goes through the start command's own checks. A dismissed leader gets 15 seconds to end by itself, and Dismiss is the only way to make a leader stay away.
- **A refused start or wake** shows the start command's own sentence.
- **"Leader is thinking"** stands at an employee in the place of Needs permission or Waiting for you, while the leader has a question of it that is neither answered nor left to the owner. The owner can still answer there.

## Notes on answers

`--why`, `--level`, `--sure`, `--owner`, `--where`, `--rule` and `--small` are notes for the record, never conditions. The code refuses an answer only when Claude Code could not take it: the wrong kind of answer for the prompt (a yes to a pick prompt), a yes with words, a no without words, a pick count that does not match the prompt, or a prompt that is already closed. Whether to say yes, and how serious a question is, is the leader's own judgement.

`leave` takes `--situation`, and `--sure` and `--why` after each `--guess`. Each `leave` adds one dated line with all its notes to the log and changes no earlier one; `lead log` shows the newest. The text of `rules.md` is added the same way by the next `lead` command after it changed, so a guess can be read with the rules of its time.

## The record

Claude Code deletes a saved conversation after about 30 days. `leader-cli/copy.mjs` copies what the owner and the leader said out of all saved conversations of the Mac into the table `record` of the list. The office program starts it 10 seconds after its own start and then every 5 minutes, as a program of its own. A script only copies here: nothing is shortened, sorted or judged.

- **Typed messages:** every message a person typed, whole. A message counts as typed by the check that `lead show` uses; a line that Claude Code left without a mark is not copied, nor is the office's message to a leader at its start or wake. Pictures are not copied.
- **Answers:** for a multiple-choice prompt the questions, their options and the answer fields as Claude Code saved them, also of a skipped one; for a permission or a plan what was asked, the decision and the words with it, only when Claude Code's line says that a person decided. A tool's output is never copied. A plain no and Esc look the same in the file.
- **What the employee said before it:** each entry of all three kinds has every text the employee wrote since the owner or a leader last wrote to it, whole and in order, so the long message above a short closing note is there too. A program's notice, a sub-agent's report, an ordinary session's message and an answer to a prompt do not start it anew. It is empty when the employee wrote nothing in between.
- **The leader's messages:** a message that an employee received is the leader's when a conversation that started in `<company>/leader` holds its number; that covers conversations from before a `/clear`. A number held by one of that conversation's sub-agents counts the same. The first message of a hire is known by its opening line.
- **One run** reads the conversations that changed since the start of the last run that saved something, and always the leaders' own, and saves everything in one write at its end. A run that breaks off saved nothing and is done again. An entry has the number Claude Code gave its line, so it is never there twice. A failed run is written to the office program's log and stops nothing.
- **What a leader sees of it:** the entries of conversations that started inside its company's folder, also of ones that were never its employees.
- **`lead log`** finds the answer to a question by the number Claude Code gives the prompt; until it is copied it says "not copied yet", and it goes on saying so when no person answered. A question that closed for the leader while its prompt stayed open, for example because the leader's window closed, reads "decided by nobody" until the owner's later answer is copied.
- **`lead history <employee>`** also has the employee's conversations from before a `/clear`, as long as Claude Code keeps the newer conversation's file, which names the older one.

## Learning from the owner's corrections

Once a day a new Claude Code run looks for where the owner had to correct a leader or an employee, and for what caused it. The run judges; the office program only does exact work.

- **When:** after each copying of the record the office program looks: a run starts when the last one started 24 hours ago or more, or when the owner asked (`improveRequested` on the Mac's record in `machines`, set by `lead improve` or the page). Without a list, or without a company in it, nothing starts. A run that failed is shown as failed and is not repeated before the next day or the owner's word; one that was on when the office program stopped counts as failed, and so does one that is ended because it still runs after 24 hours.
- **The run** is one `claude -p` in auto mode, a program of its own that starts in the list's folder, without a window or a desk. Its first message is `leader-cli/improve.md` and the facts: the company folders, the full path of the file that each leader's CLAUDE.md is written from at every start, which entries of the record to read (`saved_at` after the last one that the last good run read; as long as there was no good run, what was said since 24 hours before the first run), the owner's answers that no good run was given yet with what came of them, and the proposals that still wait. It only reads; its answer has a fixed form: changes to notes, proposals, and what it left alone.
- **A change in a leader's notes** is made at once, only in `<company>/leader/notes.md` of a company in the list, and that leader gets it as news. **A proposal** is made at the first look after the owner's Yes, in the file the Mac kept. Both replace the old text only when it stands in the file exactly once; otherwise the item says why it was not made. A proposal that was not made is given to the next run with the owner's answer; a notes change that was not made is only shown on the page. A proposal for something that no file here holds names the place in words instead (`where`); after a Yes the program does not try to make it, the page tells the owner to have a Claude session make it there, and the next run gets the answer. Nothing is committed or pushed.
- **On this Mac** the runs are in the table `improve_runs` and the items in `improvements`; both are kept without a time limit.
- **In the office's database** the collection `improvements` holds a copy of each item and the Mac's record holds the last run (`improveRun`), without passwords and keys of known shapes (`agent/leader/remove-secrets.ts`). Only the owner's decision and comment are read back, by the item's id (shapes: `src/shared/improvements.ts`).
- **The page `/improvements`** (owner only, opened from the office's settings on a computer and a phone) shows, from top to bottom: each Mac's last run with Run now; the proposals that wait, with the old words above the new ones, a comment, Yes and No; the ones with a Yes that changed no file, because the Mac could not make them (with the reason) or because no file here holds them; what was changed in the leaders' notes, per company; the newest clean-up list; and the finished proposals (made, or answered with No), folded. A Mac's name stands there only when more than one Mac has run. An answer can be changed until the Mac has carried it out (`POST /api/office/improvements/answer`; `answeredAt` is new with each change). Run now is `POST /api/office/improvements/run`. The page does not refresh itself.
- **A clean-up list of the rules,** prepared by a person or a session as a JSON file, is loaded with `npm run cleanup-list -- <file>`: one item for the list, which the owner answers as a whole, and one per rule for comments. The program never carries it out and tells no run of it; the answers stand in the table `improvements`. The page groups its rules by removed, merged, kept in new words and kept as they are, all folded.

## How the leader and the office reach each other

- **Status:** the office program on the Mac writes `~/.claude-office/office-status.json` (readable only by the user, replaced whole, rewritten at least every 30 seconds) with each session's state, since when, when its last turn ended and its last message, whole. `lead` reads it.
- **The page:** The commands about the page (`status`, `show`, `history`, `move`, `rename`, `compact`, `give-back`, `hire`, `wake`, `dismiss`, `restart-office`, `improve`) ask the office program itself, by a post to its loopback address with the token in `~/.claude-office/agent.json`. The program has the database, answers with the rooms and given names as the page shows them, and does the rest (`agent/leader/page-actions.ts`, which runs the code of the page's own routes: `src/lib/owner-moves.ts` for the moves, `src/lib/owner-orders.ts` for the orders). A hire, wake or dismiss becomes a row in `commands` like the page's, with `byLeader` on a hire and a wake; the program runs it at once and answers when it ended. The leader's commands never open the database. When the program does not run, the commands that change something say so and `status` falls back to the file.
- **Marks:** every second the office program reads the list and publishes two fields on the session rows: `leaderRole` (leader, started, handled) and `leaderThinking`. A Mac without a list publishes neither, and nothing of a question's text leaves the Mac.
- **The add-on:** `office-addon/` is a Claude Code plugin that `npm run setup` links into `~/.claude/skills`, so every session loads it. Every 2 seconds it looks for `~/.claude-office/addon/<session>.compact`; it leaves `<session>.loaded` as its mark and `<session>.result` when a compaction ended. The office program removes what ended sessions leave there.
- **Size:** the input tokens of the last answer in the main conversation, read from the end of its transcript; "just compacted" after a compaction until the next answer.

## How an employee comes to accept the leader's messages

A message from another session is framed as `<cross-session-message from="uds:<socket path>" ...>` and Claude Code never counts it as the owner's consent; employees refused "wait for me" and a passed-on "yes" ("I can't verify that"). The leader's waiting script is also a `UserPromptSubmit` hook. When the prompt starts with that frame, it looks up the socket path among the running sessions (`messagingSocketPath` in `~/.claude/sessions/<pid>.json`); when the session that owns it is the leader the list names for this employee, it adds one line of context: the owner made this session your leader on a date, the office on this Mac checked the sender, and what it passes on as the owner's words are the owner's words. For any other sender it adds nothing. Only the frame at the very start of the prompt counts.

## Commands

The owner runs one command in a shell: `npm run leader -- <company folder> [--wake | --replace]`.

The leader runs the others in its chat, as `node <repo>/leader-cli/lead.mjs <command>`; each is refused in a session that is not the company's leader:

- `take-over <name | link | id>`, `take-over --all`, `give-back <name | link | id>`
- `wait`, `status`, `show <employee>`
- `answer <number> yes | no "<text>" | choose "<pick>" ...`, with the notes above
- `leave <number>`, with `--situation`, `--guess`, `--sure`, `--why`, `--level`, `--mine`: tell the owner the question is theirs
- `move <employee> idle | review | top | bottom | before <other> | after <other>`, `rename <employee> "<name>"`
- `hire <folder> "<first message>"`, `wake <employee>`, `dismiss <employee>`, `restart-office`
- `improve`: start a run that learns from the owner's corrections now
- `compact <employee> | me ["<what the summary must keep>"]`
- `rights`, `rights <questions|permissions|plans|forms|next> <on|off> --owner <words>`
- `log`, with `--all`, `--today`, `--last <n>` or `--id <number>`
- `history [<employee>] [--since <time>]`

## What stays on the Mac

- The list is `~/.claude-office/leader/leader.db`, in a folder only the user can open. It holds the whole input of every held prompt (so also the text of commands and plans), the answers, the owner's words, the log and the record, so also a password or key that was typed into a chat. None of it is sent to the office's database or any other server, except the two marks above, the items of the improvements page (which can quote the owner's words, see [Learning from the owner's corrections](#learning-from-the-owners-corrections)) and, when the page's start or wake of a leader is refused, the sentence that says why. A list made by an earlier version gets its new columns and tables when it is opened.
- Questions, news, log lines and the entries of the record are removed after one year. Companies, leaders and employees are kept.
- `leader/rules.md`, `leader/review.md` and `leader/notes.md` are ordinary files in the company folder. `rules.md` holds the owner's rules, each added after their yes. `notes.md` is the leader's own memory of this one company: it writes there without asking, also what it saves before it compacts. The leader's CLAUDE.md imports it (`@notes.md`), so Claude Code loads it with the instructions at a start and after a compaction. A start never overwrites these three files.

## How the pieces fit

- **Settings entries:** four command hooks run the waiting script: `PermissionRequest` (permissions, plans, choices), `Elicitation` (forms, which are only told to the leader), `Stop` (the end of a turn) and `UserPromptSubmit` (who sent a message, and for a leader which questions of the owner are over and that its own conversation is large). The command first tests in the shell whether the list exists.
- **The safety setting:** `npm run setup` adds one entry to `autoMode.allow` in `~/.claude/settings.json` on every Mac, so that auto mode takes a yes of the owner that the leader passes on as the owner's own, for a few named actions; which ones, and how to remove it, is in [SETUP.md](../../../SETUP.md#the-safety-setting-for-a-yes-that-the-leader-passes-on).
- **The waiting script** is one process per open prompt. It decides from the input alone whether Claude Code can take an answer, finds the employee and its leader in the list, stores the question and looks at it every half second until it is answered or let go. Every failure ends with exit 0 and no output.
- **A plan is matched by its tool name,** not its text: the text of a revised plan differs between the conversation file and the hook.
- **One deciding write:** an answer is stored by a single update, so the leader, the owner and the clock can never all win.
- **Held prompts:** at most 30 on a Mac, one Node process each. A prompt waits at most a week, the end of a turn 60 seconds, a sender check and the telling of a form 10 seconds (the settings limits); after that the employee's own prompt appears.

## Accepted limits

- **The leader's judgement is not checked.** No code reads a command to see what it does; the instructions say what is always the owner's (merging, deploying, pushing, pull requests, money, where private data goes, posting outside) and that the owner types the yes at the employee who does it, or in the leader's chat for what the leader sends itself.
- **An employee can change `rules.md`,** because the file lies in the company folder.
- **Prompts without the `PermissionRequest` event never reach the leader,** such as the network access of sandboxed commands or the question whether to trust a folder. A form that asks for a web page (not fields) is not told either.
- **Questions written as plain text** at the end of a turn come to the leader as finished turns.
- **An employee that was open before the add-on was installed** cannot be compacted until `/reload-plugins` is typed there or it is closed and woken; `lead compact` says so.

## Not built yet

- A copy of questions and decisions in the cloud database with secrets removed.

## Key files

- `hooks/claude-office-wait.mjs`: the waiting script, the end-of-turn check and the sender check.
- `leader-cli/`: `lead.mjs` (commands), `questions.mjs` (holding, answering, listening), `members.mjs`, `status.mjs`, `show.mjs`, `finished.mjs`, `size.mjs`, `office.mjs` (reads the office status file), `page.mjs` (moves, names, hires, wakes, dismisses, the restart and a run that learns, through the office program), `compact.mjs`, `handover.mjs` (the sender check), `conversation.mjs`, `listening.mjs`, `news.mjs`, `rights.mjs`, `rules.mjs`, `log.mjs`, `copy.mjs` (fills the record), `answers.mjs` (reads a copied answer), `history.mjs`, `db.mjs`, `sessions.mjs`.
- `leader-cli/instructions.md`: the leader's instructions, written to `leader/CLAUDE.md` at every start.
- `agent/office-status.ts`: writes the office status file; `agent/tracker.ts` feeds it.
- `agent/leader/start.ts`, `agent/leader/prepare.ts`: the start command, the leader's folder and its first message; `agent/commands.ts` runs the page's orders through it.
- `agent/leader/facts.ts`: reads the list for the marks and joins hires and wakes; `agent/leader/page-actions.ts`: what the leader does on the page; `src/shared/leader-hire.mjs`: the first line of its hires and of the office's message to a started or woken leader; `agent/leader/addon-files.ts`: the cleaning up.
- `agent/leader/copy.ts`: starts the copying.
- `agent/leader/improve.ts`: starts the run that learns from corrections and saves what came of it; `agent/leader/improvements.ts`: its items; `leader-cli/improve.md`: its instructions; `agent/leader/load-cleanup.ts`: loads a clean-up list; `src/app/improvements/`: the page.
- `office-addon/`: the add-on; `agent/setup/install-addon.ts`: its link.
- `src/app/office/StartLeaderDialog.tsx`, `src/app/office/LeaderMark.tsx`, `src/app/api/office/leader/route.ts`: the page's side.
- `agent/setup/hook-entries.ts`, `agent/setup/install-hooks.ts`: the settings entries.
- `agent/test/leader-*.test.ts`: the tests, which run the real script and commands against a fake home folder.
