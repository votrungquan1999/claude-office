# Claude Office (version 0.5.0)

A pixel-art office web app that shows every interactive Claude Code session on every set-up Mac of the owner, viewable from a Mac browser or a phone, and lets the owner hire a new employee on an online Mac. Public repo `votrungquan1999/claude-office`, branch `main`, MIT licence.

This file is the living spec for the whole app (version 0.5.0); its folder is named `office-v1`.

Design background lives in `docs/brainstorm/`. Where it disagrees with this file, this file wins.

## Sections

- [What it is](#what-it-is)
- [Behaviors](#behaviors)
- [Privacy guarantees](#privacy-guarantees)
- [How the pieces fit](#how-the-pieces-fit)
- [Timings and limits](#timings-and-limits)
- [Setting up a Mac](#setting-up-a-mac)
- [Deployment](#deployment)
- [Decisions worth knowing](#decisions-worth-knowing)
- [Accepted limits](#accepted-limits)
- [Not built yet](#not-built-yet)
- [Open items](#open-items)
- [Key files](#key-files)
- [Quality record](#quality-record)

## What it is

- **Office view:** one pixel-art office, 34 by 22 tiles, with five labelled rooms: Working, Needs permission, Waiting for you, Review, Idle. A real phone shows the same five rooms stacked as lists instead (see [Phone](#phone)).
- **Employees:** each session is a character that sits in the room matching its state and moves when the state changes.
- **Labels:** an employee's label is `desk name · Mac / project`, or `Mac / company name` when the session started at its company folder, followed by its repo tags as `#name`. It is shown only while the mouse is over the employee or it is selected (tap or click); permission and waiting bubbles are always shown.
- **Companies:** the folders sessions start in group into companies. A bar above the office has a group per Mac with one tab per company, and an "All companies" button pinned at its right edge with a Settings button beside it; a drawer lists every Mac and company, and is where a company is renamed.
- **Repo filter:** a floating "All repos" pill at the office's top-left narrows the office to the employees who worked in one repo.
- **Details:** clicking or tapping an employee opens a pixel card: a state band (with how long the session has been in that state, and the project and tags), the desk name, a terminal-style box for what it is doing or wants to run, the Remote Control button with a ? beside it, the recent steps, and the Mac and folder. The ? opens a fixed help list of commands to type in the conversation, for what Remote Control has no button for: `/mcp reconnect all` and `/mcp reconnect <name>` when MCP servers dropped (the text is selectable; there is no copy button). The card is 360px wide on a desktop and a bottom sheet on a phone, an iPad or a narrow window.
- **Sleeping:** a conversation that closes for any reason except Dismiss (its window or editor closed, `/exit`, quitting Terminal, a Mac restart) stays at its desk asleep in Waiting for you until the owner wakes or dismisses it (see [Sleeping at the desk](#sleeping-at-the-desk)).
- **Went home:** dismissed sessions, ones `/clear` replaced and ones that never got a prompt leave the office and appear in the list's folded "Went home today" section on a desktop, an iPad, a narrow window and the phone's List view, and in a sheet opened from the bottom bar in the phone's Rooms view.
- **Sign-in:** Google only; one allowed account.
- **Machines:** each Mac runs a small background agent that reports to the shared database; the hosted app reads it.

## Behaviors

### Sign-in

- A signed-out visitor sees only the sign-in page; every page and office API checks the owner.
- Any Google account other than the allowed, verified email is refused, both when the user is created and when a session is created.
- Every page forbids being framed (`X-Frame-Options: DENY`, `frame-ancestors 'none'`).

### Office and rooms

- The pixel office (desktop, iPad and narrow windows; a real phone shows [stacked rooms](#phone) instead) has five named rooms joined by doorways, 48 places in all: Working 24, Needs permission 7, Waiting for you 8, Review 3, Idle 6. Working (wide, left) and Needs permission are on top; Waiting for you, Review and Idle are below, left to right. Review has a purple sign and floor.
- Working: a turn is going, with or without a tool running; there is no separate Thinking state, so the band, row and terminal box say Working between tools too, and rows an older agent stored as `thinking` show as Working. After the turn ended, anything still running keeps the desk here, whoever started it: a sub-agent, or any background job Claude Code lists as running when a turn or a sub-agent's turn ends (a background shell, a Monitor, a background sub-agent, a sub-agent paused on its own job). An answer given while a job still runs stays in Working too (see [Waiting for you, Review or Idle](#waiting-for-you-review-or-idle)).
- Needs permission: a dialog waits for the owner. Other waits for the owner (questions, MCP forms) also go here. The room is a sign-off counter: a whiteboard on the wall with a "SIGN-OFF" label beside it, a counter with a paper on it and the owner's empty chair behind it. Seven standing places in one line along the counter's front row, east of it, fill from the counter outwards; each employee holds a paper, faces the counter and shows a red "!" bubble over its head (a different picture than the "…" of Waiting for you), and stays put. The paper lies on the counter's front row. Employees beyond seven stand still on the lower part of the floor, away from the wall.
- Waiting for you: the turn ended. Every finished turn waits here for the owner: an answer that asks, one that reports, one with no text, an Esc or an API error. Its room is a waiting area: eight benches in two rows face a clock on the wall, a door hangs on the north wall, and each employee sits on a bench with a "…" bubble over its head until it leaves Waiting for you; a sleeping desk (Not running) sits there with a blue "Z" bubble instead. A ninth stands still on the lower part of the floor.
- Review: a result the owner keeps to look at. A finished turn never lands here on its own: only the owner's [Move to Review](#moving-an-idle-employee-to-review) puts an employee here, a wake brings back a conversation that closed in Review, and rows an older agent put here stay until their next turn. It has its own purple Review room, a gallery: paintings of finished work on the wall, a table with a mug on its front row, and three places that fill in this order: one employee stands on the floor beside the paintings, facing the viewer, then two sit at the table. Employees there are calm (not busy), stay put, and show a checkmark bubble until the owner moves them to Idle; a fourth and later ones stand still on the lower part of the floor. The owner clears it by hand: [Move to Idle](#moving-a-review-employee-to-idle).
- Idle: a session that has not finished a turn yet (it started, resumed or was woken and had no turn since), or one the owner moved to Idle. The owner can also move a Working employee to Idle (from its card, its list row, or its phone room tile), such as one waiting on a long watcher: it shows Idle, without Move to Review and with Dismiss still warning that it is working, until the conversation or a sub-agent starts a new turn or tool, which brings it back to Working. The move is named by the time of the last such start (`activityAt`, written by the agent; the move stores the one the owner saw as `idledActivityAt`), a moved Working employee stays Idle across an agent restart until its next step, and one whose window closes rests as Idle. An agent that sends no `activityAt` offers no Move to Idle on Working. A session first seen after its turn ended with an unreadable transcript also shows Idle. The Idle room is a lounge with no desks or computers: three sofas (one faces a coffee table with two mugs), a coffee corner (a small table with a mug), two bookshelves on the wall and plants. Its six places fill in this order: sofa, a reader standing at the bookshelf holding a paper, sofa, a stander at the coffee corner, the facing sofa, a second stander. Idle employees still wander inside the room.
- Several open dialogs keep the employee in Needs permission until the last one is answered.
- A dialog raised by a subagent moves the parent session to Needs permission.
- When the session's own status reports it busy again after a dialog, the dialog counts as approved and the employee leaves Needs permission.
- A compaction Claude Code runs on its own in the middle of a turn keeps the session's state and its time in the room. A `/compact` between turns (the turn had already ended) counts as finished work: the desk goes to Waiting for you with a new time in the room, so an earlier Move to Idle or Move to Review no longer applies.
- A room's places come from the layout: a room that lists its own places (`spots` in the layout, each with a pose, a facing and whether the employee stands) gives its employees those places in list order, and a chair there is not a seat; other rooms keep every chair as a seat. A pose is `type` (typing animation, only at Working seats), `sit` (seated, the typing frame held still), `read` (holding a paper, seated or standing) or `stand` (the standing walk frame). A standing employee is drawn without the sitting offset, and one with no place stands on the floor of its room. A room named in the layout's `stayPutRooms` keeps its employees at their places: they do not get up or wander, though they still walk out when their state moves them to another room. Waiting for you, Needs permission and Review are stay-put; Working and Idle are not. Only Working has computers; outside it the one desk is the sign-off counter.
- An employee takes a free seat in its room; when the room is full it stands on the room's floor, never in a doorway and never in another room.
- Each room's sign shows its name; when a room holds more employees than seats it reads `Needs permission 14 / 8`. Signs scale with the zoom so they do not cover seats at small zooms.
- The busy look and the bubbles (a red "!" over Needs permission employees, "…" over Waiting for you employees and a checkmark over Review employees) change at once when the state changes; the walk to another room waits until the new state has held for 2 seconds, so a short flip does not send the employee walking.
- Every seated employee in the Working room faces a computer screen: the desk in front of an up-facing sitter holds a computer showing its screen side, and the lower row's computers face the down-facing sitters from the other side of their desk. The layout is generated (`npm run layout`), never hand-edited.
- An idle employee wanders only inside its own room, except in a stay-put room, where it does not wander.
- Each session keeps the same character look wherever the office is loaded.
- The camera zoom fits the space beside the list. At 1280x800 and pixel density 1 the 400 px list leaves the office 880 px, so the zoom there is 1 (at density 2 it stays higher). Below about 544 CSS px at 2x pixel density (360 px at 3x) the zoom falls to 1. A real phone does not draw the canvas, so its screen size no longer affects the zoom.

### Waiting for you, Review or Idle

- Every finished turn with nothing left running goes to Waiting for you, whatever the answer says: a Stop with a question, a result or no text; a follow-up Stop a Stop hook started; a turn that stops on any API error (the StopFailure hook); an interrupt (Esc, a tool reporting `is_interrupt`); and a turn whose end only Claude Code's own `idle` status shows. The agent calls no AI model to sort it.
- Running jobs come only from the list Claude Code sends with Stop and SubagentStop (`background_tasks`): the hook forwards just the ids of the running and pending entries, never their descriptions or commands. A SubagentStop's list names the stopping sub-agent itself, so its own id is left out. Each list replaces the last one; an event without a list (an API error's StopFailure, an Esc, Claude Code's idle status) keeps the known ids, so a desk errs towards Working until the next turn end. A job that ends while the conversation is quiet makes Claude Code start a short turn whose end carries the shorter list. The running list is not stored, so after an agent restart a desk whose only work is background jobs shows Waiting for you, in Needs you, until its next turn end, as before.
- At start, a conversation with no stored room that the registry calls idle waits for the owner when its transcript holds a prompt, and shows Idle when it holds none. A stored room is kept, so an earlier Review, Idle or Move to Idle survives a restart.
- The hook still forwards the end of the answer and an API error's name; the agent does not use them and never stores them.
- The text of a shell command never leaves the Mac: the hook keeps only an allowlist of `tool_input` keys, and the agent's schema drops anything else again.
- Tool output, error text and notification text are never stored.
- The end of the assistant's last answer reaches only the local agent and is never stored or published. The original request (pasted parts included, up to 2,000 characters) is stored on the session row. Nothing else leaves the Mac: the agent calls no AI model. Nothing from the answer is stored.
- Free text that is stored: the first message (60 characters), the original request (up to 2,000 characters, kept on the session row and removed with it when the row expires), the description (Claude Code's away summary or the AI-Kanban card's description and newest note, up to 500 characters, kept and removed the same way), Bash and Agent descriptions, search patterns, web queries and domains, file names, the session's name, folder paths and the company names the owner types (up to 100 characters, on the folder record).
- For the description, the agent sends only a card id to the owner's AI-Kanban server; the card text it gets back is stored on the session row. The AI-Kanban login is read from the office config and never logged.
- The folder of each step (`file_dir`) stays on the Mac; only each repo tag's name, key and parent folder name are stored and sent.
- The agent's config, address and desk-name cache files are created readable only by the user.
- The first message of a hire passes through the database: the agent erases it from the order when it claims the order, and an order no Mac claims is deleted with its message after about 10 minutes. On the Mac it lives in a file readable only by the user, which the window's script deletes as soon as it has read it (and which is deleted too if the window could not open, on dismiss, or at the next agent start).

## How the pieces fit

- **Hook:** `hooks/claude-office-hook.mjs` reduces each event and posts it to the loopback agent found through `~/.claude-office/agent.json`.
- **Agent:** TypeScript run with `node --import tsx` under `agent/`; tracks sessions, steps, desk names, start folders, repo tags, the time in each state and the heartbeat, and writes to MongoDB only when something changes.
- **Database:** the `claude-office` database; sessions carry their last 5 steps, full steps live in their own collection, folder records (including the owner's company names) in `folders`, hire orders in `commands`; every write stamps `changedAt` with the server's clock.
- **Web app:** Next.js with better-auth (Google); the office page loads once, then polls the changes API. Companies, projects and the bar, drawer, repo filter and the phone's stacked rooms are computed in the browser.
- **Renderer:** pixel-agents v1.5.0 (commit b1bafd0, MIT) copied into `src/office/` with its licence and credits; characters credit JIK-A-4 MetroCity (CC0).
- **Shared code:** `src/shared/` holds the schemas, step text, desk-name, asks, company, overview and tag rules used by both sides.

## Timings and limits

- Poll about 3 s while visible; changes overlap 5 s; registry check about 5 s; heartbeat about 60 s; Mac offline after about 3 min.
- Agent self-exit after about 5 min without a database write; held-session eviction after 10 min; a waiting or starting desk shows Not running after 30 min without a registry entry or hook.
- Steps, sessions and Mac records expire 7 days after last seen; the agent renews open sessions at most daily. Folder records do not expire.
- Hire orders: the agent polls every 1 s and picks up an order created within the last 30 s; the Terminal opener gets 30 s before the order fails; the dialog polls every 2 s, reports lost contact after 35 s without an answer and "check the Mac" for an order still claimed 2 min after it was given; an unclaimed order expires after 10 min, a claimed one after 1 day; the folder-existence and trust refresh runs at start and every 60 s.
- Connect code life 10 min; at most 5 open codes.
- Dismiss: 5 s SIGTERM grace for the conversation, then SIGKILL with no wait after it; 3 s for all leftover children together; 5 s per call to Terminal (a pending macOS permission prompt blocks about a minute, so each call is cut off); 5 s busy wait, a 3 s sweep of what is left (together), a second 5 s busy wait; 21 s in the worst case plus the calls to Terminal, so the whole dismiss stays under about 30 s so a hire queued behind it is still claimed in time. The agent looks for a new window's terminal device for 10 s after opening it.
- Agent restart: the signal is read before every order claim; the page gives up waiting for a new start time after 60 s.
- Steps API pages default to 50, at most 200.
- Description: one 64 KB transcript tail read per prompt; AI-Kanban card fetch 10 s per request, once per pointer change, retried once only after a 401 with a newly copied login.
- Repo lookup: 3 s per git call, 4 at once, 2000 folders cached.

## Setting up a Mac

- The owner clones the repo and tells Claude to follow `SETUP.md`.
- It checks Node 24+, runs `npm install`, runs `npm run setup` (connect, hooks, LaunchAgent) and gives checks for each step.
- An `anthropicApiKey` in `~/.claude-office/config.json` is read and not used.
- The AI-Kanban login for card descriptions needs no step: the agent copies it from Claude Code's settings at start, and `npm run setup -- --reconnect` keeps it.
- Removal is by hand and documented in `SETUP.md`; there is no uninstall command.
- Macs only; Windows is out of scope.

## Deployment

- The web app runs on any Node host (Vercel works) with a MongoDB database and a Google OAuth client; the environment variables and redirect URIs are in `README.md`, and `.env.example` lists them.
- The allowed Google account is an environment setting of the host.
- Running locally needs the redirect `http://localhost:3000/api/auth/callback/google` and `BETTER_AUTH_URL=http://localhost:3000`.

## Decisions worth knowing

- **Machines write straight to the database:** the one-click connect hands the Mac its connection string; the owner rejected an extra API layer.
- **Hook to agent:** an async command hook posting to loopback, not an http hook, so a stopped agent never shows a hook error.
- **Change cursor:** server-clock `changedAt`, because Mac clocks differ and Vercel cannot hold a change stream.
- **Connect page shows Mac name and code:** a public create route could otherwise be used to phish a connection string through a crafted link.
- **Clicks open a panel:** no accidental navigation, the same on desktop and phone.
- **Subagents:** one "Agent: ..." step on the parent, no extra character; their work still adds tags.
- **Went home end time:** stamped once by the agent, so later re-writes of an ended session do not move it.
- **Visible 5 steps:** the latest-started steps, so parallel tools leave no gaps.
- **Offline Mac:** characters are greyed, not just the label.
- **No restart after sleep:** the write watchdog does not restart the agent merely because the Mac slept.
- **No Thinking state:** a turn between tools is Working, in the room, the band and the row; a separate Thinking word added noise without telling the owner anything to act on. Waiting for you is its own state (not a flag on Idle) so every exhaustive map flags a missed branch.
- **The asked-the-owner rule runs in the agent:** one TypeScript rule serves the live Stop and the transcript seed, rather than a copy in the hook; a false needs-you badge is judged worse than a missed one.
- **Company from the start folder:** the rule "most steps plus also in" picked arbitrary projects, so the company is the start folder and the repos touched became tags.
- **Companies computed in the browser:** a company-mode switch then needs no Mac to republish its sessions; only tags need git, so those are resolved on the Mac.
- **Folder records in their own collection:** a Mac's machine record expires after 7 days and would drop its switches.
- **Default company:** the last pick in this browser, else the first company with live work, so the office never opens empty while an online Mac has live work.
- **Tag key is an unsalted hash:** working folders already reach the web, so salting hides nothing new.
- **Same-named repo tags show `parent/name`:** chosen over a cryptic key prefix; the parent folder's name reveals nothing new.
- **Short-screen details sheet scrolls as a whole:** the steps would otherwise shrink to nothing behind "More steps".
- **Repo filter is a floating pill, not part of the bar:** the bar holds companies only; a filter button on the bar and a repo shelf under it (which costs office height) were rejected.
- **"All companies" is pinned at the bar's edge:** it must not scroll away when there are many companies.
- **Mac groups fold like browser tab groups:** the viewed company stays visible and a badge counts waiting work in the hidden ones, so folding never hides where the owner is or work waiting on them; the fold is remembered per browser.
- **Rename lives on the folder record:** stored per Mac and folder next to company mode so every device sees it, shown at once like a company-mode switch, and the agent never writes it. The pencil sits in the drawer because it is easy to find on a phone.
- **A phone shows stacked rooms, not the pixel office:** the canvas is too small to read there; one room at a time and a list with a map toggle were rejected. Desktop keeps the pixel office.
- **Real phone means touch plus a short side of 500 px or less:** over "everything under 768 px", which would catch iPads and narrow desktop windows. These keep the pixel office.
- **No sideways phone mode:** a sideways phone shows the same stacked rooms with more columns, so there is one layout to keep right.
- **Phone bottom bar:** "Went home N" and "+ Hire" are always reachable without scrolling.
- **Stacked rooms place employees by state at once:** the canvas's 2-second walk delay exists only to time the walk, and the room counts must match the bar's.
- **A new request reopens a folded room:** Needs permission and Waiting for you open again on an arrival, so a fold never hides a new request.
- **Went home is the list's folded bottom section off the phone:** the list fills the right side, so there is no separate Went home button or drawer there; the phone keeps its sheet.
- **List and drawer:** the companies drawer floats over the office; the list is always beside it.
- **Version 0.5.0, no release:** agents on 0.5.0 report the code they loaded and when they started; Dismiss closing windows needs agents on 0.4.0 (`DISMISS_MIN_AGENT_VERSION`), a blank hire needs 0.5.0 (`BLANK_HIRE_MIN_AGENT_VERSION`), and a larger number would overstate how finished the app is.
- **Mutation survivors:** survivors get tests unless they change no visible behavior.
- **Hook install stays in this repo;** moving it to AI-rules is later work.

## Accepted limits

- The first hire or wake after the agent updates to 0.4.0 makes macOS ask "node wants to control Terminal" (the agent records each window at launch); until the owner clicks Allow, no window id is recorded and Dismiss leaves the window open with a note (a conversation on the recorded device is still ended).
- Docker containers an MCP server started are children of the Docker daemon, not of claude, so Dismiss cannot reach them; whether real claude ends its other children on SIGTERM is unchecked, and the sweep only reaches processes still on the window's terminal.
- An away summary pushed out of the transcript's last 64 KB while the agent was down, or written before this feature first ran, is picked up at the owner's next return.
- Hook events sent while an agent restarts (about 10 s) are lost; the new agent's start-up seed restores states from the registry and transcripts, as after any restart. Restart agent also loads uncommitted edits in the checkout.
- That launchd puts the job label in `XPC_SERVICE_NAME` was checked against this Mac's own shell (an app's job label there), not against the running agent job; if it ever did not, every agent would count as started by hand and the button would stay off, never exit an agent by mistake.
- A window that holds other tabs is never closed (the owner closes it); closing only the conversation's tab could not be tested against a real Terminal without changing the owner's Terminal settings.
- A dismiss cut short by an agent restart can read "Not dismissed: the Mac's agent restarted first" although the conversation already ended.
- Window records (`<id>.tty`, `<id>.pid`, `<id>.window` in the launch folder) of a conversation that stops being kept without a Dismiss stay on disk until the next agent start.
- A database outage longer than about 5 minutes loses the steps queued during it.
- A stranger can fill the connect-code cap and block connecting for up to 10 minutes.
- Which hook fires after a manual "No" on a permission dialog is not verified, and whether already-open sessions pick up newly installed hooks is not verified; both are manual checks.
- The assumption that `/clear` keeps the process id is unchecked; the rule built on it is harmless if wrong.
- A registry check that lands between a busy flip and the follow-up Stop can drop a remembered question; the result is a missed badge, which is preferred over a false one.
- A window narrower than about 544 CSS px at 2x (360 px at 3x) sees the pixel office at zoom 1; real phones no longer draw it.
- Folder records ride on every changes answer, so many throwaway folders make the answer grow.
- The tag key is a hash of a guessable path; it hides nothing the start folders do not already show.
- A task-name request that failed for good (not a bad key) keeps the first-message name ("Pasted text" for a paste-only one) and is not asked again.
- The art's original source is not stated by the Pixel Agents repo it was copied from.
- The first GitHub Actions run, and with it the checks badge, is unproven until the next push.
- Wake is offered on a dismissed hire that never started; it fails "conversation not found".
- A hire whose response was lost can be sent twice, giving a duplicate employee.
- In a narrow desktop window the Remote Control link uses the phone layout's same-tab link and navigates the office tab.
- A wake followed by a dismiss within milliseconds can leave the desk in either state.
- A Move to Review and a Move to Idle on the same employee pressed faster than one request takes can reach the server in the other order; the next poll shows the one the server kept.
- While a Move to Idle on an Idle the owner moved to Review waits for its answer, its time counts from the move; the answer shows the Idle's own time again.

- On an offline Mac the phone's room headers still count the employees waiting on the owner, while the company bar shows no needs-you badge for them, because an offline Mac is not counted as waiting on the owner.
- On a phone, changing the company or the repo filter can bring employees into a folded Needs permission or Waiting for you room; they count as arrivals and the room opens again, even though no new request started.
- With the on-screen keyboard up, a phone's bottom sheet (the rename field, the hire dialog) may be partly covered; the page relies on the browser scrolling the field into view, and only a real phone can confirm it.
- In this repo Tailwind's spacing unit is 1 px (`--spacing: 1px` in `src/app/globals.css`): `h-11` is 11 px, not 44 px, so touch targets are written as `min-h-[44px]`. A class written for a 4 px unit renders at a quarter of its size.

## Not built yet

- Non-interactive sessions (`claude -p`, scheduled prompts, Agent SDK runs).
- Messaging sessions, auto-wake, waking departures older than today, stop buttons, controlled updates, teams, push notifications, one-line summaries, per-session cost.
- A session inspector.
- Desk clusters by project inside a room; seats fill in order today.
- Stacked rooms on an iPad or a narrow window (they keep the pixel office), remembering a phone's folded rooms across reloads, renaming a company by double-tap on a touch screen, and a name for "Other".
- An uninstall command.

## Open items

- Each Mac's agent must be updated to 0.3.0 before it can take orders; until then the office greys out hiring for it.
- The company-layout work (bar, rename, Went home, phone rooms) is web-app only: the one change under `agent/` since the previous version is the optional `displayName` field in the `FolderDocument` type in `agent/folders.ts`, which has no runtime effect, so the Macs need neither a pull nor an agent restart for it; deploy the web app.
- Follow `SETUP.md` on the owner's Mac and confirm a live session shows at the deployed office from the Mac and a phone; then pull the new version on each Mac and restart its agent (`launchctl kickstart -k gui/$(id -u)/dev.quanvo.claude-office.agent`); the hooks follow the checkout through the `~/.claude/claude-office` link.
- Turn on private vulnerability reporting in the GitHub repo settings.
- Check on a real phone: the stacked rooms in both orientations, the bottom bar against the home indicator, and the keyboard over the rename field and the hire dialog.
- The README images (`npm run capture`, including the phone screenshot) were not re-taken for the new bar and phone rooms, and `package.json`, the bug-report template and this file say 0.5.0 (the README names no version), the version whose agents report their loaded code; no release was made.
- Check the first GitHub Actions run after the push; the workflow was not run on GitHub.
- Check the host plan's function-call allowance against about 1,200 polls per hour per visible tab.
- Note for later: the claude-usage tool's repo-name backfill is out of scope here.

## Key files

- `src/proxy.ts`, `src/lib/auth.ts`, `src/lib/require-owner.ts`: sign-in gate; `src/lib/require-online-mac.ts`: refuses orders for a Mac that cannot take them.
- `src/office/` (`sceneSync.ts`, `rooms.ts`, `offline.ts`, `wentHome.ts`, `remoteControl.ts`, `constants.ts` for the phone and mobile media queries, `engine/`, `components/` with `StackedRooms.tsx` and `CharacterMugShot.tsx`, `hooks/useIsPhone.ts`, `useIsMobile.ts`, `useHasMouse.ts`, `useMediaQuery.ts`): office rendering, scene sync and the phone's stacked rooms.
- `src/app/office/`: office page (`OfficeView.tsx`), `CompanyStrip.tsx`, `CompanyDrawer.tsx`, `TagFilter.tsx`, `list/` (the list beside the office, its seen and pending-place helpers), `rowText.ts` (state word and context line), `HireDialog.tsx`, `WakeControl.tsx`, `DismissControl.tsx`, `useOrderStatus.ts`, `settings/` (`DesktopSettings.tsx`, `PhoneSettings.tsx`, `MacsSettings.tsx`, `useAgentRestarts.ts`), `RoomSigns.tsx`, `DetailsPanel.tsx`, `StepsList.tsx`, `elapsed.ts`, `WentHomeButton.tsx`, `WentHomeDrawer.tsx`, `PhoneBottomBar.tsx`, `officeStore.ts` (pending switches and names), `reviewSeen.ts` (pending Move to Idle), `collapsedMacs.ts`, `displayName.ts`, `renameRule.ts` (one rule shared by the drawer and tab editors), polling hook, connection status.
- `src/app/api/office/changes`, `src/app/api/office/steps`, `src/app/api/office/folders/company-mode`, `src/app/api/office/folders/display-name`, `src/app/api/office/hire`, `src/app/api/office/wake`, `src/app/api/office/dismiss`, `src/app/api/office/sessions/review-seen`, `src/app/api/office/sessions/to-review`, `src/app/api/office/machines/restart`, `src/app/api/office/commands/[id]`, `src/app/api/connect/`: office and connect APIs.
- `src/shared/`: commands, session, session-state, hook-event, step-text, desk-name, asks, folders, companies, overview, tag-labels, tag-filter and connect schemas and rules.
- `hooks/claude-office-hook.mjs`: the hook.
- `agent/`: `session-state.ts`, `tracker.ts`, `steps.ts`, `writer.ts`, `reconcile.ts`, `agent-code.ts` (loaded commit), `transcript.ts`, `folders.ts`, `trust.ts`, `repo-resolver.ts`, `task-namer.ts`, `commands.ts`, `terminal-launch.ts`, `kept.ts`, `config.ts`, `heartbeat.ts`, `write-watchdog.ts`, `kanban-watch.ts`, `kanban-cards.ts` (card descriptions), `description.ts`, `start-agent.ts`, `main.ts`.
- `agent/orders.ts` (per-kind order schemas), `agent/registry.ts` (print-run and `sdk-` hiding rule).
- `src/lib/insert-order.ts`, `src/app/office/hire.ts`, `wake.ts`, `dismiss.ts`, `post-order.ts`, `order-outcome.ts`: order creation and outcome on the web side; `src/db/indexes.ts`: the orders TTL index.
- `agent/setup/`: connect, hook install, launchd install.
- `scripts/generate-office-layout.ts` (`npm run layout`), `scripts/capture-readme-images.ts` (`npm run capture`), `public/assets/office-layout.json`.
- `README.md`, `CONTRIBUTING.md`, `SETUP.md`, `THIRD_PARTY_NOTICES.md`, `.github/`, `docs/images/`, `e2e/`.

## Quality record

- Version 0.1.0 was built as 17 behaviors; version 0.2.0 is 18 behaviors, one commit each on `main` after commit 0a05830.
- At the end of the 0.2.0 run: 330 unit tests, 53 of 53 Playwright specs, type-check and lint clean.
- Conformance check of the 18 behaviors: all 18 valid; the caveats were test gaps and the sideways sheet scroll, and were fixed.
- Seven quality gates ran after groups of behaviors; each found fixes that were folded into the owning commit and re-checked.
- Adversarial pass over a catalog of 57 risks: 48 survive, 0 break, 9 silent misbehaviors and 1 side finding; all were fixed except two accepted as they are (a busy-to-idle race between Stops, and zoom 1 on very narrow phones).
- Mutation pass: 30 mutants over the state logic, company tree, repo tags, paste rule, tag labels and the desk namer; 23 killed, 7 survived; six have killing tests and one (a freed paste head after a cached failure) is accepted as unobservable memory hygiene.
- The company-layout run (bar, rename, Went home, phone rooms; called 0.4.0 in its notes) was 20 behaviors, one commit each on `main` after commit cb1a19d. At its end: 581 unit tests in 103 files (re-run at the final commit), 108 Playwright specs in 21 files (recorded at the tested tip, which has the same tree as the final commit), lint and type-check clean. Playwright is not part of CI.
- Six quality gates ran after groups of those behaviors; their fixes were folded into the owning commits, and every one of the 20 commits type-checks and passes the unit tests on its own.
- Conformance check: all 20 behaviors valid, with caveats that were fixed. Adversarial pass over 68 risks: 57 hold; seven were fixed (a pending name that never settled, an iPad Went home button over the details sheet, the Escape order for a card opened last, Escape on Save or Cancel closing the drawer, a truncated drawer name, a double-click rename resetting the repo filter, and the companies drawer covering "Connection lost"); four were accepted (see Accepted limits).
- Mutation pass: 30 mutants, 25 killed, 5 survived (four false greens and the stacked room order, which only a Playwright spec pinned); all got killing tests.
- The 0.1.0 record: 17 behaviors, 177 unit tests and 21 Playwright specs at the end, a mutation pass of 28 mutants with 24 killed and 4 survivors that got tests.
