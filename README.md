# OmniFocus CLI

[![npm version](https://img.shields.io/npm/v/@stephendolan/omnifocus-cli.svg)](https://www.npmjs.com/package/@stephendolan/omnifocus-cli)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)

A command-line interface for OmniFocus on macOS.

> **Fork notice:** this is a fork of [stephendolan/omnifocus-cli](https://github.com/stephendolan/omnifocus-cli). It is adding an interactive terminal UI (`of-tui`), inspired by [linear-tui](https://github.com/k1-c/linear-tui), for managing OmniFocus from the terminal. The layout follows the OmniFocus 4 app (sidebar of Inbox, Projects, Tags, Forecast, Flagged, Perspectives, plus a task list and an inspector), but it is built around keyboard-driven terminal workflows. The TUI is planned and not built yet; everything below describes the existing CLI and MCP server.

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

See [AGENTS.md](AGENTS.md) for architecture (JXA bridge, command and MCP layout, exit-code rules).

## License

MIT
