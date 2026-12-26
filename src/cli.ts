#!/usr/bin/env node
import { parseArguments, USAGE, UsageError, type CheckCommand } from './args.ts';
import { ConfigError } from './config.ts';
import { killAllConnections, StartError } from './connection.ts';
import { colored, plain, renderOutcome } from './render.ts';
import { EXIT, exitCode, runChecks, toJson } from './run.ts';
import { runShim } from './shim.ts';
import { VERSION } from './version.ts';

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
  const paint = useColor() ? colored : plain;
  const outcomes = await runChecks(command, (outcome) => {
    if (!command.json) process.stdout.write(renderOutcome(outcome, paint, command));
  });
  if (command.json) process.stdout.write(`${JSON.stringify(toJson(outcomes, command), null, 2)}\n`);
  return exitCode(outcomes, command.strict);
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
