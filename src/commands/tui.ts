import { readFileSync } from 'node:fs';
import { Command } from 'commander';
import { formatScreen, NoTuiError, sendControl, type ControlRequest } from '../tui/client.js';

async function control(req: ControlRequest, json: boolean): Promise<void> {
  try {
    const res = await sendControl(req);
    if (json) process.stdout.write(`${JSON.stringify(res, null, 2)}\n`);
    else if (res.screen) process.stdout.write(`${formatScreen(res.screen)}\n`);
    else if (req.cmd === 'quit') process.stdout.write('of tui quit\n');
    if (!res.ok) {
      process.stderr.write(`Error: ${res.error}\n`);
      process.exitCode = 1;
    }
  } catch (err) {
    process.stderr.write(`Error: ${err instanceof NoTuiError ? err.message : String(err)}\n`);
    process.exitCode = 1;
  }
}

/** `-` reads the argument from stdin, so multi-line text needs no quoting. */
function argOrStdin(value: string): string {
  return value === '-' ? readFileSync(0, 'utf8').replace(/\n$/, '') : value;
}

export function createTuiCommand(): Command {
  const tui = new Command('tui')
    .description('Interactive terminal UI for OmniFocus')
    .option(
      '--headless',
      'Run with no terminal, for agents to drive with `of tui screen/press/type/run`'
    )
    .option('--size <WxH>', 'Screen size for --headless', '120x40')
    .action(async (opts: { headless?: boolean; size: string }) => {
      // Loaded on demand so other commands never pay for React and Ink.
      const app = await import('../tui/app.js');
      try {
        if (opts.headless) await app.runHeadless(opts.size);
        else await app.runTui();
      } catch (err) {
        process.stderr.write(`Error: ${err instanceof Error ? err.message : String(err)}\n`);
        process.exitCode = 1;
      }
    });

  tui
    .command('screen')
    .description('Print the screen of the running TUI (Markdown, or --json)')
    .option('--json', 'JSON output')
    .action((opts: { json?: boolean }) => control({ cmd: 'screen' }, !!opts.json));

  tui
    .command('press <keys>')
    .description(
      'Press keys in the running TUI: plain characters one by one, named keys in brackets (`gg`, `<Enter>`, `<C-k>`, `<S-Tab>`)'
    )
    .option('--json', 'JSON output')
    .action((keys: string, opts: { json?: boolean }) =>
      control({ cmd: 'press', keys }, !!opts.json)
    );

  tui
    .command('type <text>')
    .description('Type text into the field that has focus (`-` reads stdin)')
    .option('--json', 'JSON output')
    .action((text: string, opts: { json?: boolean }) =>
      control({ cmd: 'type', text: argOrStdin(text) }, !!opts.json)
    );

  tui
    .command('run <title...>')
    .description(
      'Run a command palette entry by its title (part of a title works when it names one entry)'
    )
    .option('--json', 'JSON output')
    .action((title: string[], opts: { json?: boolean }) =>
      control({ cmd: 'run', title: title.join(' ') }, !!opts.json)
    );

  tui
    .command('quit')
    .description('Quit the running TUI')
    .action(() => control({ cmd: 'quit' }, false));

  return tui;
}
