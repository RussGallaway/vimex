# Vimex manual

<!-- man-date: November 4, 2026 -->

## NAME

vimex - a full-screen, Vim-operated interface for Codex

## SYNOPSIS

vimex [PATH] [--cwd PATH] [--machine NAME] [--thread ID] [--model NAME] [--config PATH]

vimex resume [ID] [--cwd PATH]

vimex resume --last [--cwd PATH]

vimex doctor [--config PATH]

vimex upgrade [--version VERSION]

vimex update [--version VERSION]

vimex --demo

vimex --help | --version

From a source checkout, use bun run start followed by these arguments. Published releases provide native bundles and the same command surface.

## DESCRIPTION

Vimex presents Codex conversations in a full-screen terminal. The composer stays fixed while the transcript streams. You can read older output and prepare a response without following new output automatically.

Codex owns execution, permissions, and conversation history. Vimex owns presentation, navigation, drafts, and local display preferences. Live sessions require an installed, authenticated Codex CLI; run codex login separately. The current adapter targets Codex 0.154.0. Source execution requires Bun 1.3.6 or later.

## OPTIONS

--cwd PATH: Working directory; defaults to the launch directory.

--thread ID: Resume an existing Codex thread.

--model NAME: Model for a new thread.

--config PATH: Read an alternate Vimex JSON configuration.

--machine NAME: Select local execution or an SSH machine. Remote --cwd paths are resolved on that machine. Quote tilde paths to prevent your shell expanding them locally.

--demo: Run a local streaming demonstration without Codex credentials.

-h, --help: Print CLI usage without starting a session.

-V, --version: Print the Vimex version.

## CLI COMMANDS

resume ID opens an existing thread. resume --last opens the most recently updated session in the working directory. Bare resume opens the directory-scoped picker using an existing session; it does not create a new thread. An empty directory catalog reports an error.

doctor checks configuration, Codex, Git, terminal status, and installation ownership without starting a conversation.

upgrade and update are aliases. Homebrew installations delegate to brew upgrade; direct installations download and verify an archive before atomically switching the installed bundle. Source installations print update instructions. --version VERSION explicitly selects a release for direct installations; implicit latest updates never downgrade. There are no automatic updates.

## MODES AND COMPOSING

Normal, Insert, Visual, and Command modes follow Vim conventions. Focus and mode are separate: either the composer or transcript can have focus.

i enters Insert. Enter sends by default: it starts a turn when idle and steers the active turn when busy. Tab in the busy composer queues a follow-up prompt for the next turn; active completion menus keep Tab for completion. Shift-Enter inserts a newline when supported by the terminal. Ctrl-Enter steers an active turn or sends when idle. Escape leaves editing or closes an overlay; from Normal mode, it interrupts the active turn. Ctrl-C also interrupts.

Composer Normal and Visual modes support h/j/k/l, w/b/e, W/B/E, 0/^/$, and gg/G. Lowercase word motions distinguish punctuation; uppercase WORD motions use whitespace boundaries. Counts repeat motions. In composer Normal mode, dG deletes the current logical line through the end of the draft, following Neovim; D deletes from the cursor to the end of the current line.

In composer Normal mode, d or c followed by i (inner) or a (around) acts on a text object: w/W for a word/WORD, double or single quotes, parentheses, brackets, or braces. For example, ciw changes the current word and ci" changes text inside double quotes; daw deletes a word with adjacent whitespace. Parentheses also accept b, and braces accept B.

Up/Ctrl-K and Down/Ctrl-J move between the composer and transcript through queued messages. Ctrl-W K/J jump directly to the transcript or composer. These bindings respect local menu and completion navigation.

Tab preserves !shell drafts with a notice because shell commands cannot be queued.

The busySubmit setting defaults to steer; an explicit queue preference is still respected. Sending messages appear in the transcript immediately. Queued messages appear above the composer with a preview of the latest message and a total count. Focus the queue to see a short list and the selected message. Use Ctrl-K/J to move between messages, Ctrl-U/D to scroll the selected message, e to return it to an empty composer draft for editing, or x to remove it after confirmation. Once sending starts, the message can no longer be taken back.

Space e expands or collapses the composer. Expanded drafts can scroll internally. Space r opens rename with the old name shown as a hint and an empty replacement ready to type.

## TRANSCRIPT NAVIGATION

h/j/k/l move the text cursor; w/b/e move by word and W/B/E by whitespace-delimited WORD. 0 and $ move to line boundaries. gg goes to the start. In Normal mode, G or t resumes following the tail; in Visual mode, G extends the selection to the end without attaching to new output. :tail and :follow resume following.

Ctrl-E/Y scroll down/up one row; Ctrl-D/U scroll half a viewport; Ctrl-F/B scroll a viewport in the transcript. Ctrl-E/Y/D/U also scroll the transcript while the composer keeps focus. Mouse-wheel scrolling preserves focus. Scrolling upward detaches tail following; scrolling back to the bottom resumes it automatically.

With transcript focus, half-page and full-page scrolling move the cursor with the viewport, keeping its screen row where possible. Ctrl-E/Y keep it on the same text until it would leave the viewport, then move it to a visible row. With composer focus, scrolling preserves the editing cursor and draft.

{ and } move by semantic block, keeping collapsed tool cards and compact tool groups closed as one stop each. Expanded tools retain paragraph navigation. Block jumps move through visible content before scrolling at the viewport edge, and continue from the updated cursor immediately after keyboard scrolling. [[ and ]] move by message. / and ? search from Normal mode in either pane; n/N repeat the search.

s opens Flash in Normal mode. Ctrl-G opens Flash from either pane, including composer Insert. Type visible text and then a label to jump. Escape cancels.

Ctrl-O moves backward through jumps and session visits; Ctrl-I moves forward. Legacy terminals may send Tab for Ctrl-I. ma through mz set local marks; backtick or apostrophe followed by the letter returns to the mark. Both forms currently restore the exact position.

In either pane, v starts character selection and V starts line selection. Press the same key again to leave Visual mode, or the other key to change the selection shape. Move to extend; o swaps endpoints. In the transcript, y copies rendered text and Y copies Markdown source. In the composer, y yanks, d/x delete, c changes the selection, and p/P in Normal mode paste the register. Visual D/X delete whole selected lines, and Y yanks whole selected lines; y/Y return the cursor to the start of the copied range. r from the transcript quotes the selection or current block into the draft. gx opens the link under the cursor; [u and ]u navigate links. Web links open in the local browser. File links open a preview on the active machine, with supported :line or #Lline destinations.

Left-click a transcript link to open it. Drag across its text to select and copy normally; a drag does not open the link. Hovering a link or placing the transcript cursor on one exposes its destination and Open, Copy link, and Copy text controls in the bottom line. Copy link copies the destination, while Copy text copies the displayed label. Both update the system clipboard and Vimex paste register without changing the editing mode or draft. The Links button opens a mouse-accessible picker with the same actions even when passive hover is unavailable. These controls use the left mouse button and do not require Herdr right-click passthrough. Modifier-click remains available to the host terminal. File previews read bounded text files up to 2 MiB, and show the machine and path; Escape or Close dismisses them. For example, ./src/app.ts:123 or ./src/app.ts#L123 opens line 123 relative to the session working directory on the active machine.

Collapsed tool rows remain closed during word and line-boundary motions. A Visual selection confined to one collapsed tool highlights its visible summary; y copies that summary to the clipboard and Vim register. Expand the tool first to select its details. Cross-item selections and Y source copies retain logical transcript text semantics.

Drag across transcript text with the left mouse button and release to copy immediately to the system clipboard and Vim register. No Visual mode or y is needed. Click the composer to enter Insert mode; middle-click or right-click it to insert the current Vim register at the editing cursor, without submitting. Use your terminal's Paste command for clipboard contents copied from another app.

Inside Herdr, Vimex receives mouse drags because it requests mouse reporting for scrolling. Vimex performs release-to-copy through its clipboard adapter; Herdr also supports forwarding terminal clipboard writes (OSC 52) to its foreground client. Herdr retains its right-click menu, so use middle-click for Vimex register paste or your terminal's Paste command for the system clipboard. Remote clipboard forwarding depends on the terminal's clipboard support.

In composer Insert mode, Ctrl-V attaches an image from the host clipboard. Dropping a PNG, JPEG, GIF, or WebP file into the composer attaches its pasted path and inserts an inline [Image 1] marker at the cursor. You can type around the marker; Backspace or Delete beside it removes the image. Image-only messages are supported. Queued and failed messages retain their images in their message positions. The clipboard belongs to the machine running Vimex; over SSH, a dropped file path must be accessible on that machine.

Enter or za toggles the current fold. zo/zc open/close it. zR/zM open/close all folds, including diffs. Shift-Tab opens or closes all tool blocks from either pane without changing file diffs; its choice also applies to new tools. Tool calls start collapsed; file diffs start expanded.

## SESSIONS AND AGENTS

Space s or :sessions opens the picker and refreshes its session list, initially scoped to the current directory. Tab toggles all directories. The picker lists parent sessions; child agents remain available through agent navigation or an exact thread ID. j/k or arrows navigate; i or / enters search. Escape leaves search, then closes the picker. :sessions ID opens an exact thread.

:copy or /copy copies a shell command that resumes the focused session by thread ID. It includes the working directory and, when applicable, the remote machine and custom config path. Paste it into another terminal to resume, or save it for later. Send the first message in a new draft to create a resumable session. From a temporary side chat, focus the parent to copy its resume command. Use :yank, :copy text, or :copy markdown to copy transcript content.

:rename NAME renames the focused session. Until renamed, the title is a short, single-line excerpt of the first message. :favorite toggles its favorite state; :favorite on/off sets it explicitly. :new [PATH] starts a session. :cwd opens a directory browser on the active machine. Enter opens a child directory; b goes up; u uses the displayed directory; p edits the path with Tab completion; / filters; Escape leaves editing or closes the browser. :cwd PATH changes directly, accepting relative paths, ~, and quoted paths with spaces. The destination is validated before changing settings; invalid paths preserve the previous working directory. Wait for current work to finish before changing directories. The same commands are available with / in the composer.

Headers show PARENT for an original conversation with children or a side chat, CHILD for a delegated conversation, and SIDE for a side conversation. Standalone conversations have no role badge. Child breadcrumbs show Back to parent; side breadcrumbs show Focus parent.

Child assignments appear as compact foldable rows named for the child agent. Enter expands the assignment and any reported result; gc in transcript Normal mode opens that child's transcript, or a chooser scoped to the row when it has multiple children. Codex children that do not accept direct input can be read, with instructions sent through their parent. While a wait call is active, the parent activity reads Waiting for agents; its completion returns to Working without marking the children finished. Messages and follow-ups remain separate events.

ga opens the agent roster for the current root conversation, grouped into Running and Finished. It includes nested spawned children and excludes /side conversations. h hides or shows finished agents; Enter opens the selected transcript. [a and ]a cycle the immediate family. Backslash returns to the immediate parent. Ctrl-O/I also navigate session and agent visits.

f or :fork opens confirmation to fork through the selected completed turn.

## SIDE CHATS

/side or :side opens a fork alongside the parent without sending a message. An optional question starts the side conversation. Codex inherits parent context, but the visible side transcript contains only new side messages.

Ctrl-H focuses main; Ctrl-L focuses side. Ctrl-W h/l are alternatives. Ctrl-W w cycles panes. Ctrl-W | maximizes/restores; Ctrl-W = restores the split. Narrow terminals stack panes; short terminals show one pane at a time.

:side close or Ctrl-W c hides the pane while its agent continues. /side reopens the same conversation. :side quit or Ctrl-W q stops and retires it; the next /side creates a fresh fork.

:side refresh sends a bounded snapshot of recent parent activity. :side quote appends selected side text or the current block to the parent draft without sending it.

## COMMANDS AND MODEL SETTINGS

: enters Command mode in the bottom bar. Tab completes; arrows choose; Ctrl-P/N recalls history; Enter executes; Escape cancels. A leading / in an Insert-mode composer opens slash commands. Use // to send a literal slash-leading message.

:model opens a model and reasoning-effort picker. :model MODEL EFFORT sets both directly. :thinking [LEVEL] shows or sets reasoning effort.

:theme NAME sets UI colors. :syntax theme follows that palette; :syntax NAME chooses syntax colors separately. Choices include ember-tide, charcoal, charcoal-transparent, charcoal-ink, charcoal-ink-transparent, charcoal-copper, charcoal-copper-transparent, charcoal-signal, charcoal-signal-transparent, lichen, lichen-transparent, dusk, dusk-transparent, clay, clay-transparent, nord, gruvbox-material, kanagawa, tokyo-night, catppuccin-mocha, rose-pine-dawn, everforest, solarized-light, solarized-dark, one-dark, and dracula.

:approvals and :questions open pending agent requests. /ps or :ps lists running background terminals in this conversation, including child agents. Each row shows its owning session, app-server process ID, command, directory, and available resource use. Use j/k to select, Enter or Escape to close, x to stop the selected terminal, and r to refresh. /stop PROCESS_ID or :stop PROCESS_ID stops one terminal from the most recent list. Bare /stop or :stop stops all listed background terminals. :restart reconnects the Codex server and restores sessions and drafts; uncertain submissions require explicit retry. It does not reload Vimex's own program code. :q exits.

:help shows the compact reference. :help COMMAND shows command usage. :manual, :man, :help manual, and /manual open this guide offline. In the manual, j/k scroll, Ctrl-D/U move half a page, gg/G go to the start/end, and Escape closes it without changing the draft.

:performance export (or :perf export) saves a local performance trace from recent Vimex interactions and shows its path. It records timings and workload counts for submission and navigation, without conversation text or tool output. Export does not send the trace anywhere. Version 2 traces group navigation inputs into bursts when adjacent inputs are at most 120 ms apart, and report the first frame after a burst's first and last observed state publication. Burst counts describe retained marks; each burst indicates whether older marks were evicted or more results may arrive after export. The audit section counts paired events, while buffer counters show records evicted by age or capacity.

Submit timing starts when Workbench dispatches the action, after UI key processing. request_sent means the app-server request was successfully written to stdin. The next thread activity or content is a best-effort observation and may not belong to that submission. Navigation burst association remains a best-effort observation for actions within 250 ms of the last input. frame_callback_start is observed before OpenTUI draws the frame; next_renderer_frame follows its native render call. If navigation publishes state during an already-running frame, frame_already_running_at_publication records that case so it is not counted as time waiting for the callback. Renderer frame IDs pair these marks. They do not measure when the terminal physically displays a frame or prove content is visible. A callback start can lack a matching frame if rendering is skipped.

## GOALS AND COMPACTION

:goal or /goal shows the current goal. :goal OBJECTIVE sets one; :goal --budget TOKENS OBJECTIVE sets an explicit token budget. pause, resume, complete, and clear manage its lifecycle. Use :goal set pause to set the literal objective 'pause'. Codex owns continuation; pausing a goal does not interrupt an already running turn.

:compact or /compact asks Codex to compact context while idle. The Compacting indicator follows server events; messages submitted during compaction are queued and sent automatically when compaction finishes. Steering waits for compaction too, then targets the active turn or starts a new turn if none remains.

## MACHINES

Space m (leader then m), :machine in command mode, or /machine in the composer opens the machine manager. Machine management and switching commands work with either : or /; both routes and the modal share saved settings. :machine NAME switches to that machine's sessions without transferring the current session. :handoff NAME (or /handoff NAME) opens the destination picker for native history and Git state. Source compatibility is checked first. Enter browses folders; u or Ctrl+Enter explicitly chooses a clean matching worktree. Browse paths with p and Tab, favorite with Ctrl+F, or press n for a new isolated worktree. Full paths, readiness, favorites, and recent destinations help selection. Progress and retryable errors stay in the picker. The machine manager h shortcut starts handoff. :handoff NAME --cwd PATH uses an explicit existing worktree root; --isolated creates a detached worktree. Both forms also work as slash commands. Existing destinations must be clean, including nonignored untracked files. Matching branches advance only by fast-forward; no pull or automatic merge is performed. Ignored dependencies/configuration remain unless they collide. Source files remain intact, so commit before leaving if returning to that same prepared checkout. Supported paginated history includes its native ancestors, retained on the destination after verification. Subagent trees sharing the source working directory retain their original native thread IDs and parent/child relationships. Every transferred agent must be idle. Returning trees can extend an older archived copy only when its history matches exactly; divergent or active copies are refused. Local images, persisted goals, separate agent workspaces, and agent references owned by another parent are refused before transfer; no summary substitutes for native history.

Typing, navigation, scrolling, clipboard, and optimistic message rendering stay local. Daemon proxy connections use WebSocket framing over the control socket. Reconnect replaces only the proxy connection and rehydrates server state without replaying uncertain submissions or restarting the daemon. Closing Vimex detaches the proxy; it does not intentionally stop the daemon.

The bottom status line shows the active machine name. The machine manager provides search, favorite-first rows, inline rename, add, and removal confirmation. Enter switches to the selected machine. Ctrl+F toggles its favorite; Ctrl+R renames it. Favorites persist across restarts, including local. :machine favorite ID also toggles a favorite. :machine add ID SSH-HOST saves an existing SSH connection. :machine rename ID LABEL changes its display label while preserving its ID and saved views. :machine remove ID forgets a connection; switch away first. Removal does not delete the VM or its sessions. The built-in local connection cannot be renamed or removed.

Configure machines as name-to-settings objects with sshHost, optional label, optional cwd, and optional codexExecutable. localTransport is auto, daemon, or stdio. Auto uses daemon for the default codex executable and stdio for a custom executable. See docs/configuration.md for setup and transfer limits.

## SLEEP PREVENTION

On macOS, Vimex automatically prevents idle system sleep during connected local agent turns and pending submissions. Display sleep remains allowed. The awake status indicates active, automatic-idle, disabled, or failed sleep prevention. :caffeinate or /caffeinate toggles this preference; on, off, and toggle are accepted. Completion, disconnect, switching machines, and exit release the assertion. Remote work does not hold local sleep prevention; detached local work is not monitored after switching away. The caffeinate boolean configuration option defaults to true. Other operating systems do not run the macOS utility.

## FILES AND ENVIRONMENT

$XDG_CONFIG_HOME/vimex/config.json stores configuration, defaulting to ~/.config/vimex/config.json. --config overrides this path. Unknown configuration keys are rejected.

$XDG_STATE_HOME/vimex stores local drafts, view state, marks, favorites, and side associations, defaulting to ~/.local/state/vimex. Codex remains the source of truth for conversation history.

codexExecutable selects the Codex executable. NO_COLOR requests reduced color. Optional Herdr integration activates in a recognized Herdr pane.

## TROUBLESHOOTING

If Codex is unavailable, check PATH, codexExecutable, and codex login. If the server disconnects, use :restart. To load a newer Vimex build, exit and relaunch Vimex itself.

Terminals may conflate Ctrl-I with Tab or Ctrl-H with Backspace. Vimex recognizes legacy BS as Ctrl-H for side navigation; DEL remains Backspace. Ctrl-W h is an alternative. Modified Enter requires terminal support.

## SEE ALSO

codex(1), bun(1)

Repository guides: docs/install.md, docs/configuration.md, docs/keys.md, docs/themes.md, docs/side-chats.md, docs/goals.md, and docs/troubleshooting.md.
