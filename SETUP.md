# Set up this Mac for Claude Office

These steps are for Claude to follow on a new Mac. Run them from the repo's folder (the one holding `package.json`). Each step is safe to run again.

## 1. Check Node

Run `node -v`. It must print v24 or newer (the repo's `.nvmrc` says 24). If it is older or missing, stop and tell the owner to install Node 24 or newer (for example `brew install node`); do not install it yourself.

Why: the agent runs TypeScript directly through `tsx` on Node's own loader, which needs a recent Node.

## 2. Install the dependencies

Run `npm install`. Use the plain command, not `--omit=dev`: `tsx` is a dev dependency and the agent needs it at run time.

## 3. Connect this Mac

Run `npm run setup`. It does the following:

- Asks the office for a connect request named after this Mac's computer name, and prints a link and an 8-character code such as `ABCD-2345`.
- Opens the link in the default browser. If no browser opens (SSH, no desktop), the link is still printed; the owner can open it on any device.
- Waits up to 10 minutes for the owner to approve.

Tell the owner, in plain words, to do this:

- Sign in with Google if the page asks.
- Check that the page names this Mac and shows the same code as the terminal. If the code differs, do not click: someone else made that link.
- Click "Connect this Mac".

When approved, the command saves the database connection to `~/.claude-office/config.json` (readable only by this user) and prints "Connected". It never prints the connection string. Running setup again keeps a valid saved connection and skips this step; run `npm run setup -- --reconnect` to ask for a new approval and replace it.

Use `CLAUDE_OFFICE_URL` to point setup at a different office address; the default is `https://office.quanvo.dev`.

If it fails with "too many connect requests", wait a few minutes (open requests expire after 10 minutes) and run it again.

After pulling a new version on a Mac, restart its agent so it runs the new code: `launchctl kickstart -k gui/$(id -u)/dev.quanvo.claude-office.agent`. The hooks run from this checkout through the `~/.claude/claude-office` link, so they update with it; run `npm run setup` again if the checkout moved, or when this file names a new step for a Mac that was set up before (see [The leader's add-on](#the-leaders-add-on)).

## 4. Install the hooks

`npm run setup` does this right after connecting; nothing more to run. It:

- Links `~/.claude/claude-office` to this repo, so hooks keep working through that fixed path.
- Adds one async command hook for each of the 15 events the office reads to `~/.claude/settings.json`, next to any hooks already there (for example claude-usage's). Other tools' hooks, `statusLine`, `env` and `mcpServers` are left exactly as they are; the command never prints `env` values.
- Saves a one-time backup of the original as `~/.claude/settings.json.backup-claude-office` the first time it changes the file. The first change may reformat the file to 2-space JSON; later runs change nothing.

If settings.json is not valid JSON, or a hook list is not an array, setup stops with a message and changes nothing; tell the owner what it printed.

Check it worked: `jq '.hooks | keys' ~/.claude/settings.json` should list `SessionStart`, `SessionEnd`, `UserPromptSubmit`, `PreToolUse`, `PostToolUse`, `PostToolUseFailure`, `PermissionRequest`, `PermissionDenied`, `Notification`, `Stop`, `StopFailure`, `Elicitation`, `ElicitationResult`, `SubagentStart` and `SubagentStop`. Running Claude sessions pick the change up by themselves; if one does not show up in the office, restart that session.

The office's own hooks never slow or block Claude: they are async, always exit 0 and print nothing, even when the agent is not running. The leader's waiting hook below is the one exception.

There is no uninstall command. To remove the office by hand: delete the entries whose command contains `/claude-office/hooks/claude-office-hook.mjs` from `~/.claude/settings.json` (or restore the backup if nothing else changed since), delete the `~/.claude/claude-office` link (`rm ~/.claude/claude-office`; it is a link, so the repo is not touched), and delete `~/.claude/settings.json.backup-claude-office`.

### The leader's waiting hook

Only a Mac that started a leader has this hook. `npm run leader -- <company folder>` adds four command hooks to `~/.claude/settings.json` the first time it runs, after a second backup `~/.claude/settings.json.backup-claude-office-leader`. They are not async and each has a time limit: `PermissionRequest` (one week), `Elicitation` (ten seconds), `Stop` (one minute) and `UserPromptSubmit` (ten seconds). `npm run setup` keeps these entries current where they exist; a Mac that started a leader before `UserPromptSubmit` was added gets that entry at the next `npm run setup`. `npm run setup` must have run once on the Mac first, because they find `hooks/claude-office-wait.mjs` through the `~/.claude/claude-office` link; without it the start is refused and says so. `npm run setup` keeps these entries current, but only where they already exist. The start is also refused, before anything is changed, when `~/.claude/settings.json` has `disableAllHooks` on (no question would reach the leader), when the company folder cannot be written, or when `<company folder>/leader` is a plain file.

- **When a hook may wait:** only for a permission prompt, a plan or a multiple-choice question of an employee that the leader took over, hired or woke, while that company's leader runs and listens, and its right to answer that kind is on. In every other case the script prints nothing, exits 0 and the prompt appears as always. Until the leader or you answer, the employee waits at the prompt, without a limit of its own. You can answer there at any time, also while the leader is thinking, and your answer counts. The leader has 10 minutes for each question, counted by the clock also while the Mac sleeps; after that, or when it has not been listening for 30 seconds, the leader tells you, and it may still answer. A prompt of a sub-agent and a form are never held: they show at the employee at once, and the leader is only told of them, with the link; it cannot answer them.
- **At the end of a leader's turn:** the `Stop` hook sends the leader back to work when nobody listens or a question is undecided, and may wait up to 3 seconds for a listening command that is just starting. After three refusals in a row the leader may stop: its chat says so, its undecided questions are yours, and your next message there makes it listen again. For every other session the hook prints nothing.
- **A message from the leader to an employee:** the `UserPromptSubmit` hook adds one line for the employee when the message comes from the session that is its leader on this Mac: the owner made that session its leader, the office checked the sender, and what the leader passes on as your words are your words. When you write to the leader, it adds which of the questions it left to you are already answered and, from 400k tokens on, how large its own conversation is. For every other message it prints nothing. You type nothing at the employees.
- **Switching a right off:** tell the leader in its chat. Such prompts then come to you at once, also one the leader has not decided yet, and every later leader of the company finds the switch as you left it.
- **Asking what it decided:** ask "what did you decide?" in the leader's chat. You get the small choices since you last asked and a count of the others, and each decision with its reason, who decided and your answer at the employee when you ask for more. The list keeps them for a year, also those of an earlier leader; older rows are removed at every start and whenever the leader's listening command starts. A prompt that never reached the leader is not in it.
- **What is kept of your conversations:** on a Mac that has started a leader, the office agent copies your answers and every message you typed in any Claude Code conversation, with the employee's words before it, and the leader's messages to employees, into the leader's list `~/.claude-office/leader/leader.db`. It looks every 5 minutes, also while no leader runs, and the first time it takes everything Claude Code still has. The file is readable only by you and an entry goes after a year. The copied conversations stay on the Mac; what the daily run below makes of them can quote your words in the office's database. A password you typed into a chat is in it too. A leader's commands show only conversations that started inside its company folder.
- **The daily look at your corrections:** on a Mac that has started a leader, the office agent starts one Claude Code run (`claude -p`, no window, no employee) 24 hours after the start of the last one, or when you ask (`Run now` on the improvements page, or tell a leader to run `lead improve`). The first run reads the 24 hours before it, each later one what was said since the last. It looks for what caused your corrections. A change in a leader's own `notes.md` is made at once; everything else waits for your yes, and is then written into the file on this Mac, never committed or pushed. The run uses tokens of your Claude plan. Its items go to the office's database with passwords and keys of known shapes replaced by `[removed]`; a password in an unusual shape can stay in.
- **When the leader closes:** the script lets go of every prompt it held, and each stays open at its employee. New prompts come to you at once until the leader runs again.
- **The leader comes back by itself:** when it ends without a Dismiss (a crash, a closed window, /exit, a Mac restart once you are logged in), the office agent opens its conversation again in a new window, within seconds. Only Dismiss on the office page makes it stay away. When that one wake is refused, the leader stays asleep until you press Wake or the agent starts again. The window of a leader that crashed stays open beside the new one. Employees are not woken by this.
- **Waking or replacing a leader:** `npm run leader -- <company folder> --wake` opens the closed leader's conversation again; `--replace` starts a new leader with the same employees, rules and rights. Press Dismiss before `--replace`: closing the window is not enough, because the leader comes back and a running leader is not replaced. The office page's Start leader, Wake and Dismiss do the same from the page.
- **On your phone:** the leader sends each report's main point, and anything urgent, as a notification of the Claude app. Install the app with the same account and allow its notifications; nothing needs switching on in Claude Code, and other conversations send nothing new. A leader window that was open before this was added sends them once it was closed and came back.
- **The leader's folder:** every start writes `<company folder>/leader/CLAUDE.md` anew, also when you changed it; if that folder already holds a `CLAUDE.md` that the office did not write, the start is refused and nothing is changed.
- **What an open question costs:** one Node process (about 54 MB, measured) for as long as it is open. At most 30 are held at once on a Mac; a further one appears only at the employee.
- **What it costs when no leader runs:** with no list file the command ends in the shell without starting Node. With a list file, each prompt (and each end of a turn) starts Node, which ends silently after about 80 ms.
- **Hiring, waking and dismissing:** the leader can do these for its company without asking you, by the same orders as the page's buttons, so Terminal windows can open and close while you are away; after a Mac restart it is told to wake nobody until you say so; it can also restart the office agent. The first message of an employee it hires says that it is from the leader.
- **Tokens:** a leader is a Claude session and uses tokens whenever it works, and so does every employee it hires.
- **Known limits:** prompts that Claude Code raises without the `PermissionRequest` event (for example the network access of sandboxed commands, or the question whether to trust a folder) never reach the leader. A listening leader stands in Waiting for you like any session whose turn ended; move it to Idle when you like.
- **Removing it by hand:** delete the entries whose command contains `/hooks/claude-office-wait.mjs` from `~/.claude/settings.json`, delete `~/.claude/settings.json.backup-claude-office-leader`, and delete `~/.claude-office/leader` (the list). A script that is holding a prompt notices the missing list at its next look and lets go, so the prompt stays at its employee.

### The safety setting for a yes that the leader passes on

`npm run setup` also adds one entry to `autoMode.allow` in `~/.claude/settings.json`, on every Mac, after a backup of its own `~/.claude/settings.json.backup-claude-office-approval`. Without it Claude Code's auto mode can refuse an action at the employee although you said yes in the leader's chat, and you have to type the yes again there.

- **What it says:** a yes of yours that this session's leader passes on counts as your own for exactly that action: a push without force to a branch other than the main one, opening a pull request, approving a named pull request that the session did not write, and deploying to a test environment. Never for merging, pushing to the main branch, force pushing or production.
- **What it leaves alone:** Claude Code's built-in list stays (`"$defaults"`), and so does a list you wrote yourself. Claude Code's own check still judges each action, so it may refuse one now and then.
- **Removing it by hand:** delete the entry that starts with `Claude Office leader:` from `autoMode.allow`, and the whole `autoMode` when only `"$defaults"` is left; then delete `~/.claude/settings.json.backup-claude-office-approval`. The next `npm run setup` adds it again.

### The leader's add-on

`npm run setup` also links `~/.claude/skills/office-leader` to the `office-addon` folder of this repo (through `~/.claude/claude-office`). Claude Code loads a plugin it finds there in every session by itself. The add-on does one thing: when the company's leader asks for it, it runs `/compact` in that conversation, also in the leader's own. It looks for one small file every 2 seconds and starts no process.

- **A Mac that was set up before the add-on existed:** `git pull`, `npm run setup`, restart the agent (the command in step 3), then type `/reload-plugins` once in each conversation that is already open. New and woken conversations load it by themselves.
- **Something else at that path:** setup says so and leaves it; move it away and run setup again. Everything but compacting works without the add-on.
- **Check it worked:** `ls ~/.claude-office/addon` shows a `<session id>.loaded` file for each open conversation that has it.
- **Removing it by hand:** `rm ~/.claude/skills/office-leader` (it is a link) and delete `~/.claude-office/addon`.

## 5. Start the agent at login

`npm run setup` does this last; nothing more to run. It writes `~/Library/LaunchAgents/dev.quanvo.claude-office.agent.plist` and loads it, so the agent starts when the owner logs in and macOS restarts it if it stops. The plist runs Homebrew's `node` (`/opt/homebrew/bin/node`, else `/usr/local/bin/node`, else the `node` that ran setup; it must be v24 or newer) with the repo folder reached through `~/.claude/claude-office`, and holds no secrets. Re-running setup reloads the job only when the plist changed. If nobody is logged in at the Mac's desktop (for example over SSH), setup keeps the plist and says so; ask the owner to log in at the desktop and run `npm run setup` again.

The agent also exits by itself after about 5 minutes with no successful database write (for example after the Mac slept with a dead connection); the login job then starts a fresh one. Its log, `~/.claude-office/logs/agent.log`, is emptied at start when it passes 5 MB.

Confirm it is running:

- `launchctl print gui/$(id -u)/dev.quanvo.claude-office.agent | grep -E 'state|pid'` should show `state = running` and a pid.
- `tail ~/.claude-office/logs/agent.log` should show no repeating errors. One line saying it is waiting for `~/.claude-office/config.json` means step 3 did not finish.
- `~/.claude-office/agent.json` exists and its `pid` is alive: `kill -0 $(jq .pid ~/.claude-office/agent.json) && echo alive`.

If the repo lives under `~/Documents`, macOS may ask the owner to let `node` access the Documents folder the first time the agent starts at login. Look in the log for `EPERM` or `Operation not permitted`; if present, tell the owner to open System Settings, Privacy & Security, Files and Folders (or Full Disk Access), allow `node`, and then run `launchctl kickstart gui/$(id -u)/dev.quanvo.claude-office.agent` or log out and in.

The first time the agent controls Terminal (to record a hired window's id and to close it on Dismiss), macOS may ask the owner to let it control Terminal. If it does not, open System Settings, Privacy & Security, Automation and allow it. Until it is allowed, hire windows record no window id and Dismiss leaves them open with a note; windows opened before allowing need closing by hand. Whether the prompt appears when the agent runs under launchd (rather than from a Terminal) has not been observed yet.

Stop it for now: `launchctl bootout gui/$(id -u)/dev.quanvo.claude-office.agent` (it starts again at the next login, or when setup is run again).

Remove it by hand: run that `bootout`, delete `~/Library/LaunchAgents/dev.quanvo.claude-office.agent.plist`, and optionally delete `~/.claude-office/` (config, address file and logs). Then remove the hooks and the link as described in step 4.

## Terminal windows the office opens

When the owner hires an employee from the office, the agent opens a Terminal window on this Mac. Two things to know:

- **Click the window before typing.** The window may not be focused when it opens, so keystrokes can go to the app that was in front. Why: macOS lets a script open a window but does not always give it focus.
- **The trust question defaults to "No, exit".** In a folder Claude Code has not trusted, the window stops at "Do you trust this folder?". Choosing the default ends Claude Code, so pick "Yes" to let the employee start. Why: the office shows that hire as "waiting at the Mac" until Claude Code registers, and after 30 minutes without Claude Code registering it shows "Not running" instead, and can be woken.

The agent only reads `~/.claude.json` to warn about untrusted folders; it never writes to it.

## The Anthropic key is not used

The agent names a desk and sorts a finished turn without an AI model: a desk is named from the first message (cut to 60 characters, or "Pasted text" for a pasted-only message), and every finished turn shows Waiting for you. The daily look at your corrections (see [The leader's waiting hook](#the-leaders-waiting-hook)) is a Claude Code run on your Claude plan. An `anthropicApiKey` left in `~/.claude-office/config.json` is read and ignored, and `npm run setup -- --reconnect` keeps it.

## Card descriptions for search (automatic)

Search also reads a short description of each session: Claude Code's recap when you come back to it, else its AI-Kanban card's description and newest progress note. For the card text the agent needs the AI-Kanban login. It copies it at start from Claude Code's `ai-kanban-dispatch` MCP entry in `~/.claude.json` into `~/.claude-office/config.json` (`kanbanMcpUrl`, `kanbanAuthorization`), so there is nothing to set up.

- **What is sent:** only the card id, to your own AI-Kanban server. The returned text (up to 500 characters) is stored on the session row.
- **Without the entry** nothing is fetched and sessions without a recap have no description.

## Running the web app locally (optional)

Only needed to work on the web app itself; a Mac that just reports sessions never runs it.

- Copy `.env.example` to `.env.local` and fill in the values from [Deploy the web app](README.md#deploy-the-web-app), keeping `BETTER_AUTH_URL=http://localhost:3000`.
- The Google OAuth client must list `http://localhost:3000/api/auth/callback/google` as an authorised redirect URI (next to the production one).
- Run `npm run dev` and open http://localhost:3000. It reads and writes the database in `MONGODB_URI`; use a throwaway database.
