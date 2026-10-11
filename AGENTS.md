# AGENTS.md

`of` is a CLI and MCP server for OmniFocus on macOS. Every command prints JSON for scripts and agents; that output is the contract.

## How a call reaches OmniFocus

`src/lib/omnifocus.ts` builds each operation as an Omni Automation script in a template string. `wrapOmniScript()` wraps it in a JXA shim that hands it to OmniFocus's `evaluateJavascript`, and `executeJXA()` pipes that to `osascript -l JavaScript -` over stdin, so concurrent calls, such as parallel MCP tool calls, never share a script file.

- Scripts embed `OMNI_HELPERS`: the serializers plus `findTask`, `findProject`, and `findTag`.
- TypeScript never sees inside a script string. Check each Omni Automation property against `src/types/omniautomation.d.ts`: an unknown property reads as `undefined`, and `JSON.stringify` silently drops it from output.
- User-supplied values enter scripts only through `escapeString()` inside double quotes or through `JSON.stringify()`.
- `findTask` and `findProject` match an ID or exact name and take the first hit, so a duplicated name resolves to whichever task comes first. `findTag` also accepts `Parent/Child` paths and rejects ambiguous names.
- Errors thrown inside a script reach `handleError()` in `src/lib/errors.ts`, which sets the status from the message text: "not found" is 404 and "Multiple" is 400.

## Commands and MCP tools

Each `src/commands/*.ts` exports a `createXCommand()`; OmniFocus-backed actions run inside `withErrorHandling()` and print through `outputJson()`. `src/mcp/server.ts` exposes the same `OmniFocus` methods as tools, so a new or changed command option belongs in the matching tool's zod schema and in `README.md` too. Each tool's description lives twice in that file, in `server.tool()` and in `toolRegistry` (which backs `search_tools`); change both together. Tools register inside `createMcpServer()` because `of mcp --http` (`src/mcp/http.ts`) builds a fresh server per request.

Date options follow `due` and `defer`: the CLI parses them with `parseDateTime()`, rejecting invalid input with a 400 before OmniFocus runs, and an empty value on `update` clears the date.

`getPerspectiveTasks()` needs an open window and switches the user's front window to the requested perspective. Inbox commands traverse `inbox.apply()` instead, so they work without a window and leave the view alone.

## Terminal UI

`of tui` is the one interactive command; it prints no JSON. It never calls the per-command `OmniFocus` methods:

- `getSnapshot()` (`src/lib/snapshot.ts`) reads the whole database in one script, and every view is computed from that snapshot in `src/tui/model.ts` (perspectives, availability, Forecast, Review) and `src/tui/rules.ts` (custom perspective filter rules, evaluated locally so a perspective never switches the user's window).
- Every change is an `Edit` sent to `applyEdits()`, a JSON-driven interpreter that runs the batch and returns a fresh snapshot in the same round-trip. A batch stops at its first failing edit and reports it in `error`; `"$n"` in an ID names the first object edit `n` created. User values reach the script only through `JSON.stringify`.
- OmniFocus reports completion through a completed parent or project in `taskStatus`, not `completed`; use `isCompleted` / `isRemaining` from `model.ts`.
- `src/tui/controller.ts` owns all state and handles every key; `src/tui/view.tsx` renders it with Ink as fixed-width lines, measured with `string-width` as Ink measures them. `src/tui/commands.ts` is the single list of commands: keys, the palette, help, and `of tui run` all read it.
- The control socket (`src/tui/control.ts`, client in `src/tui/client.ts`) lets `of tui screen/press/type/run/quit` drive a running or `--headless` TUI. It exposes UI state and key presses only; data access for scripts stays in the CLI commands and the MCP server.
- Not everything comes from Omni Automation. Tag places come from OmniFocus's AppleScript dictionary (`tagLocations()`, `setTagLocation()` in `omnifocus.ts`; values pass as `argv`, and a cleared place reads back as a record with only a trigger). Calendar events and this Mac's location come from EventKit and CoreLocation through JXA in `src/lib/system.ts`, which needs the terminal app's macOS permission.
- Custom perspective layouts are read from each perspective's settings file (`fileWrapper()`, decoded with `plutil`). Creating a perspective or changing its name or layout imports a `.ofocus-perspective` file with `open -a OmniFocus`, which **opens an OmniFocus window**; keep that path out of tests and tell the user before running it.
- `src/commands/tui.ts` imports the app lazily, so other commands and `of mcp` never load React or Ink.
- TUI tests drive the controller against `src/tui/__tests__/fixture.ts`. After changing the edit interpreter, run `bun scripts/selftest-edits.ts`, which writes throwaway `zz-of-tui-selftest` objects to the real database and deletes them.

## Process exit and runtime

- End with `process.exitCode`. `process.exit()` kills the process before piped stdout drains, truncating output at about 512 bytes (issue #20); `program.exitOverride()` in `src/cli.ts` stops Commander from exiting for the same reason.
- `dist/cli.js` runs under Node through its `#!/usr/bin/env node` shebang, because Bun drops queued stdout writes on exit. Bun is the dev toolchain only: install, build, and test.

## Testing

- `bun test` is the only runner; tests import from `bun:test`. `pipe-truncation.test.ts` runs `dist/cli.js`, so build first.
- Bun's runner turns any `process.exitCode` set during a test into the suite's exit code, even after a reset, so assert exit behavior in a child process.
- CI runs on Ubuntu without `osascript`; tests that need it use `describe.skipIf(process.platform !== 'darwin')`.
- `of` on `PATH` is the user's installed release. Exercise the working tree with `node dist/cli.js` after `bun run build`.
- Every command runs against the user's real OmniFocus database, which syncs to their devices. Verify with read-only commands (`list`, `view`, `count`, `stats`); `perspective view` also switches their window.

## Dependencies

- CI and release install with `bun install --frozen-lockfile`: commit `bun.lock` alongside every `package.json` change.
- Resolve new versions with `--minimum-release-age=259200` so nothing published in the last three days lands.
- Biome is v2 (`files.includes` with `!` negations). After bumping it, run `bunx biome migrate --write`.
