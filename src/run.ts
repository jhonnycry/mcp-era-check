import type { CheckCommand } from './args.ts';
import { checkServer, type Report } from './check.ts';
import { ConfigError, loadConfig, type ConfiguredServer } from './config.ts';
import { killAllConnections, StartError } from './connection.ts';
import { passes } from './render.ts';

export const EXIT = { ok: 0, problems: 1, unusable: 2 } as const;

/** One server from the report's point of view: checked, or not and why. */
export type Outcome =
  { report: Report } | { target: string; error: string } | { target: string; skipped: string };

/** Checks one server after another. `onOutcome` hears about each of them right away. */
export async function runChecks(
  command: CheckCommand,
  onOutcome: (outcome: Outcome) => void,
): Promise<Outcome[]> {
  stopServersOnSignal();
  const outcomes: Outcome[] = [];
  for (const item of selectServers(command.target)) {
    const outcome = await checkOne(item, command);
    outcomes.push(outcome);
    onOutcome(outcome);
  }
  return outcomes;
}

export function exitCode(outcomes: readonly Outcome[], strict: boolean): number {
  if (outcomes.some((outcome) => 'report' in outcome && !passes(outcome.report, strict)))
    return EXIT.problems;
  if (outcomes.some((outcome) => 'error' in outcome) || !outcomes.some((outcome) => 'report' in outcome))
    return EXIT.unusable;
  return EXIT.ok;
}

/** One report for one command, a list for a config. Traces are left out unless they were asked for. */
export function toJson(
  outcomes: readonly Outcome[],
  { target, trace }: Pick<CheckCommand, 'target' | 'trace'>,
): unknown {
  const items = outcomes.map((outcome) => {
    if (!('report' in outcome)) return outcome;
    const { traces, ...report } = outcome.report;
    return trace ? { ...report, traces } : report;
  });
  return 'server' in target ? items[0] : items;
}

function stopServersOnSignal(): void {
  for (const [signal, code] of [
    ['SIGINT', 130],
    ['SIGTERM', 143],
  ] as const) {
    process.once(signal, () => {
      killAllConnections();
      process.exit(code);
    });
  }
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
