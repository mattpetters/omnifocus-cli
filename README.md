# OmniFocus CLI

[![npm version](https://img.shields.io/npm/v/@stephendolan/omnifocus-cli.svg)](https://www.npmjs.com/package/@stephendolan/omnifocus-cli)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)

A command-line interface for OmniFocus on macOS.

> **Fork notice:** this is a fork of [stephendolan/omnifocus-cli](https://github.com/stephendolan/omnifocus-cli) that adds `of tui`, an interactive terminal UI for OmniFocus inspired by [linear-tui](https://github.com/k1-c/linear-tui). Its layout follows the OmniFocus 4 app (perspectives sidebar, outline, inspector), built around keyboard-driven terminal work. See [Terminal UI](#terminal-ui-of-tui).

## Installation

Upstream release (does not include this fork's changes):

```bash
bun install -g @stephendolan/omnifocus-cli
```

This fork, from source: see [Development](#development).

Requires macOS with OmniFocus installed. The built CLI runs under Node (>= 22.12); [Bun](https://bun.sh) is the dev toolchain.

## Quick Start

```bash
of inbox count                              # Check inbox
of task list --flagged                      # Flagged tasks
of task create "Buy groceries"              # Quick capture
of task update "Buy groceries" --complete   # Mark done
```

## Terminal UI (`of tui`)

```bash
of tui
```

`of tui` opens a full-screen OmniFocus in the terminal: the perspectives sidebar on the left, the outline in the middle, and an inspector with every field of the selected item on the right. It reads the whole database in one call and computes each view locally, so moving around never waits on OmniFocus; edits go to OmniFocus in the background, and simple ones (complete, flag, rename, dates, tags, notes) show on screen before OmniFocus answers. It rereads the database every minute and on `Ctrl+R`, so changes made in OmniFocus or synced from other devices show up.

Press `?` for every shortcut and `Ctrl+K` (or `:`) for the command palette, which lists every command with its key and also opens any task, project, tag, folder, or perspective by name.

### Perspectives

| Key | Perspective |
|-----|-------------|
| `1` … `7` | Inbox, Forecast, Flagged, Projects, Tags, Nearby, Review |
| `8`, `9` | Your custom perspectives, in OmniFocus's order |
| `g i` `g f` `g l` `g p` `g t` `g r` `g n` | Inbox, Forecast, Flagged, Projects, Tags, Review, Nearby |
| `g v` | Pick any perspective |
| `g s` | Search the whole database |

- **Forecast** groups items into Past (overdue), Today, the next six days, and Future, following your OmniFocus settings for planned dates, deferred items, flagged items, and the Forecast tag.
- **Review** lists projects due for review; `R` marks the project reviewed.
- **Custom perspectives** are evaluated from their filter rules, so opening one never changes the OmniFocus window. [Omni's documented rules](https://omni-automation.com/omnifocus/perspective.html) are supported; a rule the TUI does not know shows a warning and matches nothing. Each perspective's own grouping and sort (read from its settings file) are followed, including Completed and Changed.
- **Nearby** lists tags that have a place, nearest first. Distances need your location: "Use this Mac's location" in the palette asks macOS (Location Services for your terminal), or "Set my location" takes `latitude, longitude` or the name of a tag with a place. Give a tag a place with "Set tag location" (`latitude, longitude[, radius km][; name]`).
- **Forecast calendar events** appear at the top of each day once your terminal app has Full Access to Calendars (System Settings › Privacy & Security › Calendars, or "Allow calendar access" in the palette). Until then Forecast shows a one-line note.

The sidebar uses OmniFocus 4's own perspective colors, read from its asset catalog (`inboxColor`, `forecastColor`, …), and each custom perspective's icon color.

`v` / `V` cycle the availability filter (Remaining, Available, First Available, Completed, Dropped, All) per perspective, `/` filters the current view as you type, and `F` focuses on the selected project or folder, as Focus does in OmniFocus.

### Keys

| Key | Action |
|-----|--------|
| `j` `k` / arrows | Move |
| `g g` `G` `Ctrl+D` `Ctrl+U` | Top, bottom, half page |
| `h` `l` / `z` `Z` | Fold and unfold / toggle, toggle all |
| `Tab` `Shift+Tab` | Move between sidebar, outline, and inspector |
| `Enter` | Unfold a row; on a task, go to the inspector; in the inspector, edit the selected field |
| `Space` | Mark (multi-select); most edits then apply to every marked item |
| `c` | Capture to the Inbox |
| `o` `O` `a` | New item below, above, inside (an action, project, folder, or tag, depending on the row) |
| `x` | Complete or uncomplete |
| `f` | Flag or unflag |
| `r` | Rename |
| `e` | Edit the note in `$VISUAL` / `$EDITOR` |
| `d` `s` `p` | Due, defer, planned date |
| `E` `w` `t` | Estimate, repeat, tags |
| `M` | Move to a project, action group, folder, or tag |
| `[` `]` `>` `<` | Move up, down; indent, outdent |
| `D` `H` `X` | Drop or restore, put on hold, delete (asks first) |
| `T` | Parallel / sequential / single actions |
| `N` | Add a notification |
| `R` | Mark a project reviewed |
| `C` | Duplicate |
| `u` `U` | Undo, redo (OmniFocus's own undo) |
| `S` | Sync now |
| `y` `Y` | Copy the `omnifocus:///task/…` link, copy the name |
| `g o` | Open the item in OmniFocus |
| `Ctrl+B` `i` | Hide the sidebar, the inspector |
| `q` | Quit |

The palette has the rest: set project status, review interval, and next review date; complete on a date; drop all occurrences of a repeating task; convert an action to a project; new folder or tag; link, open, and remove linked files; attach, open, save, and remove embedded attachments; set a tag's place and its arriving/leaving alert; create, edit (rules, grouping, sort), rename, and delete custom perspectives; toggle "complete with last action", a tag's "allows next action", and mutually exclusive child tags; clean up; mark everything shown.

### Typing dates, durations, and repeats

- **Dates:** `today`, `tom 9am`, `fri`, `next week`, `+3d`, `2w`, `in 1 month`, `oct 20`, `10/20`, `2026-10-20 17:30`, `now`. Empty or `none` clears. A date with no time gets your OmniFocus default time for that field.
- **Durations:** `15`, `30m`, `1h`, `1h30m`, `1.5h`.
- **Repeats:** `daily`, `weekdays`, `weekly`, `every 2 weeks on mon, thu`, `monthly`, `yearly`, or a raw `FREQ=…` rule, followed by optional `after completion`, `defer` / `planned` (which date the repeat moves; due by default), and `catch up`.

### Capture syntax

`c` takes one task per line. A line with OmniFocus quick-entry syntax is parsed by OmniFocus itself:

```text
Buy milk @Errands ::Home #mon #fri $15m ! //skim, not whole
```

`@Tag` adds an existing tag, `::Project` files it in a project, `#date` sets the due date (two of them set defer, then due), `$15m` the estimate, `!` flags it, and `//` starts the note.

### Agents: headless mode

Like linear-tui, the TUI can be driven by an agent:

```bash
of tui --headless --size 120x40 &   # a TUI with no terminal
of tui screen                       # what is on screen, as Markdown (--json for JSON)
of tui press 4jj                    # keys: plain characters, or <Enter> <Esc> <C-k> <S-Tab> …
of tui type "tomorrow"              # type into the focused field (- reads stdin)
of tui run "set due date"           # run a palette command by title
of tui quit
```

These commands also drive an interactive `of tui` you have open. They work the interface only: the screen, the selection, key presses. To read or change OmniFocus data from a script, use the CLI commands or the [MCP server](#mcp-server); headless mode adds no data access of its own. The control socket is private to your user account.

### Known side effects

- **Creating a perspective, or changing its name, view mode, grouping, or sort, opens an OmniFocus window.** Omni Automation cannot create perspectives or write their layout, so the TUI writes a `.ofocus-perspective` file and opens it in OmniFocus, which imports it (replacing a perspective with the same id) and opens a window. Rules, renaming, and deleting go through Omni Automation and open nothing. The commands that open a window say so.
- If OmniFocus is not running, any command (CLI or TUI) launches it.

## Commands

### Tasks

```bash
of task list                        # List active tasks
of task list --flagged              # Flagged tasks only
of task list --project "Work"       # Filter by project
of task list --tag "urgent"         # Filter by tag
of task list --completed            # Include completed

of task create "Name" [options]
  --project <name>                  # Assign to project
  --tag <tags...>                   # Add tags
  --due <YYYY-MM-DD>                # Set due date
  --defer <YYYY-MM-DD>              # Set defer date
  --planned <YYYY-MM-DD>            # Set planned date
  --flagged                         # Flag the task
  --estimate <minutes>              # Time estimate
  --note <text>                     # Add note

of task update <name|id> [options]
  --complete / --incomplete         # Mark completed/incomplete
  --drop / --undrop                 # Mark dropped/restore to active
  --flag / --unflag                 # Toggle flag
  --name <new-name>                 # Rename
  --project/--tag/--due/--defer/--planned  # Same as create

of task view <name|id>              # View details
of task delete <name|id>            # Delete task
```

### Projects

```bash
of project list                     # List active projects
of project list --folder "Work"     # Filter by folder
of project list --status "on hold"  # Filter by status
of project list --dropped           # Include dropped

of project create "Name" [options]
  --folder <name>                   # Assign to folder
  --tag <tags...>                   # Add tags
  --sequential                      # Sequential project
  --note <text>                     # Add note

of project view <name|id>           # View details
of project delete <name|id>         # Delete project
```

### Tags

```bash
of tag list                         # All tags with counts
of tag list --unused-days 30        # Stale tags
of tag list --sort usage            # Most used first
of tag list --sort activity         # Most recent first
of tag list --active-only           # Only count incomplete tasks

of tag stats                        # Usage statistics

of tag create "Name"                # Create tag
of tag create "Child" --parent "Parent"  # Nested tag

of tag view <name|path|id>          # View details
of tag update <name> --name "New"   # Rename
of tag update <name> --inactive     # Deactivate
of tag delete <name>                # Delete tag
```

### Inbox

```bash
of inbox list                       # List remaining inbox tasks and subtasks
of inbox count                      # Count remaining inbox tasks
of inbox add "Task name"            # Add task to inbox
```

### Perspectives

```bash
of perspective list                 # List all perspectives
of perspective view "Forecast"      # View tasks in perspective
```

### Folders

```bash
of folder list                      # List all folders
of folder list --dropped            # Include dropped
of folder view "Work"               # View folder details
```

### Statistics

```bash
of task stats                       # Task statistics
of project stats                    # Project statistics
of tag stats                        # Tag statistics
```

### Other

```bash
of search "query"                   # Search tasks
```

### MCP Server

Run as an MCP server for AI agent integration:

```bash
of mcp                              # stdio, for agents on this Mac
of mcp --http                       # Streamable HTTP at http://127.0.0.1:3939/mcp
of mcp --http 4000                  # Same, on another port
```

HTTP mode listens on 127.0.0.1 and accepts only `localhost` and `127.0.0.1` as the Host. To reach it from other devices on your tailnet, allow the Mac's MagicDNS name and publish the port with `tailscale serve`:

```bash
of mcp --http --allow-host <machine>.<tailnet>.ts.net
tailscale serve --bg --https=8443 http://127.0.0.1:3939
claude mcp add --transport http omnifocus https://<machine>.<tailnet>.ts.net:8443/mcp
```

Anyone who can reach that URL can read and change your OmniFocus database, so keep it tailnet-only rather than on Funnel.

## JSON Output

All commands output JSON. Use `--compact` for single-line output.

```bash
of task list | jq 'length'                    # Count tasks
of task list | jq '.[] | .name'               # Task names
of task list --flagged | jq '.[] | {name, due}'  # Specific fields
```

## Task Schema

```json
{
  "id": "kXu3B-LZfFH",
  "name": "Task name",
  "completed": false,
  "flagged": true,
  "project": "Project Name",
  "tags": ["tag1", "tag2"],
  "due": "2024-01-15T00:00:00.000Z",
  "defer": null,
  "planned": null,
  "estimatedMinutes": 30,
  "note": "Notes here",
  "added": "2024-01-01T10:00:00.000Z",
  "modified": "2024-01-10T15:30:00.000Z",
  "completionDate": null
}
```

## Troubleshooting

**Permission denied**: Grant automation permission in System Settings > Privacy & Security > Automation.

**Task not found**: Use exact name or ID. IDs appear in JSON output.

**Date format**: Use ISO format `YYYY-MM-DD` or `YYYY-MM-DDTHH:MM:SS`.

## Development

```bash
git clone https://github.com/mattpetters/omnifocus-cli.git
cd omnifocus-cli
bun install
```

| Task | Command |
|------|---------|
| Run from source | `bun run dev -- <args>` (e.g. `bun run dev -- task list --flagged`) |
| Build `dist/cli.js` | `bun run build` |
| Run the build | `node dist/cli.js <args>` |
| Link globally as `of` | `bun run link` (builds, then `bun link`) |
| Test | `bun run build && bun test` |
| Typecheck | `bun run typecheck` |
| Lint | `bun run lint` |
| Format | `bun run format` (check only: `bun run format:check`) |

Notes:

- `bun run dev` runs `src/cli.ts` directly, with no watch mode. It injects `__VERSION__` from `package.json` through `bun --define`, which tsup does for the build. Running `bun src/cli.ts` without the script fails with `__VERSION__ is not defined`.
- Some tests run `dist/cli.js`, so build before `bun test`, or those suites fail.
- An `of` already on your `PATH` may be the upstream release. To exercise your working tree, use `bun run dev` or `node dist/cli.js`.
- Every command hits your real OmniFocus database, which syncs to your devices. Use read-only commands (`list`, `view`, `count`, `stats`) while developing.
- Commit `bun.lock` with every `package.json` change; CI installs with `--frozen-lockfile`.
- TUI tests (`src/tui/__tests__`) drive the controller against a fixture snapshot and never touch OmniFocus. To try the TUI against your database without a terminal, run `bun run dev -- tui --headless` and drive it with `bun run dev -- tui press …`.
- After changing the edit interpreter in `src/lib/snapshot.ts`, run `bun scripts/selftest-edits.ts`: it runs every edit on throwaway `zz-of-tui-selftest` objects in your real database and deletes them. Its perspective step imports perspective files, so it opens OmniFocus windows.

See [AGENTS.md](AGENTS.md) for architecture (JXA bridge, command and MCP layout, exit-code rules).

## License

MIT
