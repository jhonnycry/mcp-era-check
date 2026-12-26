// Entry point of the GitHub Action. "npm run build:action" bundles it into action/index.js.
import { appendFileSync, readFileSync, realpathSync } from 'node:fs';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { UsageError, type CheckCommand } from '../args.ts';
import { ConfigError } from '../config.ts';
import { killAllConnections } from '../connection.ts';
import { colored, plain, renderOutcome } from '../render.ts';
import { EXIT, exitCode, runChecks, toJson, type Outcome } from '../run.ts';
import { annotations, errorCommand, summary, withoutCommands, type Location } from './github.ts';
import { inputsFrom, readCheckCommand, type Inputs } from './inputs.ts';

async function main(): Promise<boolean> {
  const input = inputsFrom({ ...process.env });
  hideActionVariables();
  enterDirectory(input('working-directory'));
  const command = readCheckCommand(input);
  const locate = locator(command.target, input);

  const paint = process.env.NO_COLOR ? plain : colored;
  const outcomes = await runChecks(command, (outcome) => {
    process.stdout.write(withoutCommands(renderOutcome(outcome, paint, command)));
    process.stdout.write(annotations(outcome, command.strict, locate(outcome)));
  });
  if (outcomes.every((outcome) => 'skipped' in outcome)) {
    process.stdout.write(errorCommand('Nothing was checked', 'The config has no stdio server to start.'));
  }

  writeTo('GITHUB_STEP_SUMMARY', summary(outcomes, command.strict));
  // JSON without indentation has no line breaks, so a server cannot smuggle in another output.
  const report = JSON.stringify(toJson(outcomes, { ...command, trace: false }));
  writeTo('GITHUB_OUTPUT', `report=${report}\n`);
  return exitCode(outcomes, command.strict) === EXIT.ok;
}

/**
 * The runner gives actions more than it gives to a "run" step, such as a token for its own services.
 * The server under test has no business with that.
 */
function hideActionVariables(): void {
  for (const name of Object.keys(process.env)) {
    if (/^(?:INPUT_|ACTIONS_(?:RUNTIME|CACHE|RESULTS)_)/i.test(name)) Reflect.deleteProperty(process.env, name);
  }
}

function enterDirectory(directory: string): void {
  try {
    process.chdir(resolve(directory));
  } catch (error) {
    throw new UsageError(`Cannot use the working-directory "${directory}": ${(error as Error).message}`);
  }
}

/** Finds the place in the repository that an annotation should point to. */
function locator(target: CheckCommand['target'], input: Inputs): (outcome: Outcome) => Location {
  const chosen = input('annotate-file');
  if (chosen !== '') return () => location(chosen);
  if (!('config' in target)) return () => ({});
  const { config } = target;
  return (outcome) => {
    const name = 'report' in outcome ? outcome.report.target : outcome.target;
    return location(config, lineOfServer(readFileSync(config, 'utf8'), name));
  };
}

/** The runner wants paths relative to the workspace. Anything outside of it cannot be annotated. */
function location(path: string, line = 1): Location {
  const workspace = realpathSync(process.env.GITHUB_WORKSPACE ?? process.cwd());
  const file = relative(workspace, resolve(path));
  return file.startsWith('..') || isAbsolute(file) ? {} : { file: file.replaceAll(sep, '/'), line };
}

/** Where a server is defined. This is a guess that ignores the structure, but it only places a comment. */
function lineOfServer(config: string, name: string): number | undefined {
  const start = /"(?:mcpServers|servers)"\s*:/.exec(config)?.index ?? 0;
  const key = JSON.stringify(name).replace(/[\\^$.*+?()[\]{}|]/g, '\\$&');
  const offset = config.slice(start).search(new RegExp(`${key}\\s*:\\s*\\{`));
  return offset === -1 ? undefined : config.slice(0, start + offset).split('\n').length;
}

function writeTo(variable: 'GITHUB_OUTPUT' | 'GITHUB_STEP_SUMMARY', text: string): void {
  const file = process.env[variable];
  if (file !== undefined && file !== '') appendFileSync(file, text);
}

let passed = false;
try {
  passed = await main();
} catch (error) {
  killAllConnections();
  const expected = error instanceof UsageError || error instanceof ConfigError;
  process.stdout.write(
    expected
      ? errorCommand('mcp-era-check', error.message)
      : errorCommand('Unexpected error, please report it', String((error as Error).stack ?? error)),
  );
}
writeTo('GITHUB_OUTPUT', `passed=${passed}\n`);
process.exitCode = passed ? 0 : 1;
