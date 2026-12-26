#!/usr/bin/env node
import { parseArguments, USAGE, UsageError, type CheckCommand } from './args.ts';
import { checkServer, type Report } from './check.ts';
import { ConfigError, loadConfig, type ConfiguredServer } from './config.ts';
import { killAllConnections, StartError } from './connection.ts';
import { colored, passes, plain, printable, renderReport } from './render.ts';
import { runShim } from './shim.ts';
import { VERSION } from './version.ts';

const EXIT = { ok: 0, problems: 1, unusable: 2 } as const;

/** One server from the report's point of view: checked, or not and why. */
type Outcome = { report: Report } | { target: string; error: string } | { target: string; skipped: string };

async function main(argv: string[]): Promise<number> {
  const command = parseArguments(argv);
  switch (command.mode) {
    case 'help':
      process.stdout.write(USAGE);
      return EXIT.ok;
    case 'version':
      process.stdout.write(`${VERSION}\n`);
      return EXIT.ok;
    case 'shim': {
      const code = await runShim(command.server);
      // The client may keep our stdin open. Nobody is left to read it.
      process.stdin.destroy();
      return code;
    }
    case 'check':
      return runCheck(command);
  }
}

async function runCheck(command: CheckCommand): Promise<number> {
  for (const [signal, code] of [
    ['SIGINT', 130],
    ['SIGTERM', 143],
  ] as const) {
    process.once(signal, () => {
      killAllConnections();
      process.exit(code);
    });
  }

  const outcomes: Outcome[] = [];
  const paint = useColor() ? colored : plain;
  for (const item of selectServers(command.target)) {
    const outcome = await checkOne(item, command);
    outcomes.push(outcome);
    if (!command.json) process.stdout.write(renderOutcome(outcome, command, paint));
  }
  if (command.json) process.stdout.write(`${JSON.stringify(toJson(outcomes, command), null, 2)}\n`);

  if (outcomes.some((outcome) => 'report' in outcome && !passes(outcome.report, command.strict)))
    return EXIT.problems;
  if (outcomes.some((outcome) => 'error' in outcome) || !outcomes.some((outcome) => 'report' in outcome))
    return EXIT.unusable;
  return EXIT.ok;
}

function selectServers(target: CheckCommand['target']): ConfiguredServer[] {
  if ('server' in target) {
    const { command, args = [] } = target.server;
    return [{ name: [command, ...args].join(' '), server: target.server }];
  }
  const servers = loadConfig(target.config);
  if (servers.length === 0) throw new ConfigError(`${target.config} lists no servers.`);
  const unknown = target.only.filter((name) => !servers.some((server) => server.name === name));
  if (unknown.length > 0) {
    const known = servers.map(({ name }) => name).join(', ');
    throw new ConfigError(`${target.config} has no server named ${unknown.join(', ')}. It has: ${known}.`);
  }
  return target.only.length === 0 ? servers : servers.filter(({ name }) => target.only.includes(name));
}

async function checkOne(item: ConfiguredServer, command: CheckCommand): Promise<Outcome> {
  if ('skipped' in item) return { target: item.name, skipped: item.skipped };
  try {
    return { report: await checkServer(item.server, { ...command.options, label: item.name }) };
  } catch (error) {
    if (!(error instanceof StartError)) throw error;
    return { target: item.name, error: `Cannot start the server: ${error.message}` };
  }
}

function renderOutcome(outcome: Outcome, { trace, strict }: CheckCommand, paint: typeof plain): string {
  if ('report' in outcome) return `\n${renderReport(outcome.report, paint, { trace, strict })}`;
  const [color, text] =
    'error' in outcome
      ? (['red', outcome.error] as const)
      : (['dim', `Skipped: ${outcome.skipped}`] as const);
  return `\n${paint('bold', printable(outcome.target))}\n\n  ${paint(color, printable(text))}\n`;
}

/** One report for one command, a list for a config. Traces are left out unless they were asked for. */
function toJson(outcomes: Outcome[], { target, trace }: CheckCommand): unknown {
  const items = outcomes.map((outcome) => {
    if (!('report' in outcome)) return outcome;
    const { traces, ...report } = outcome.report;
    return trace ? { ...report, traces } : report;
  });
  return 'server' in target ? items[0] : items;
}

function useColor(): boolean {
  if (process.env.NO_COLOR) return false;
  if (process.env.FORCE_COLOR) return process.env.FORCE_COLOR !== '0';
  return process.stdout.isTTY;
}

try {
  process.exitCode = await main(process.argv.slice(2));
} catch (error) {
  killAllConnections();
  if (error instanceof UsageError || error instanceof ConfigError || error instanceof StartError) {
    process.stderr.write(`mcp-era-check: ${error.message}\n`);
    if (error instanceof UsageError) process.stderr.write('Run "mcp-era-check --help" to see all options.\n');
  } else {
    process.stderr.write(
      `mcp-era-check: unexpected error, please report it\n${String((error as Error).stack ?? error)}\n`,
    );
  }
  process.exitCode = EXIT.unusable;
}
