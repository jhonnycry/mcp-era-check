import { DEFAULTS, type CheckOptions } from './check.ts';
import type { ServerCommand } from './connection.ts';

/** The command line does not make sense. The message is meant for the user. */
export class UsageError extends Error {
  override name = 'UsageError';
}

export interface CheckCommand {
  mode: 'check';
  target: { server: ServerCommand } | { config: string; only: string[] };
  options: Pick<CheckOptions, 'timeoutMs' | 'probeTimeoutMs' | 'require'>;
  strict: boolean;
  json: boolean;
  trace: boolean;
}

export type Command =
  CheckCommand | { mode: 'shim'; server: ServerCommand } | { mode: 'help' } | { mode: 'version' };

export const USAGE = `mcp-era-check: does a stdio MCP server connect with old and new clients?

Usage
  mcp-era-check [options] -- <command> [args...]     check one server
  mcp-era-check [options] --config <file>            check every stdio server in a client config
  mcp-era-check shim -- <command> [args...]          run an old server so that new clients can probe it

Options
  --config <file>        a config with "mcpServers" or "servers", such as .mcp.json
  --server <name>        only check this server from the config (repeatable)
  --require <era>        fail unless the server serves: legacy, modern or dual-era
  --probe-timeout <ms>   how long a new client waits for server/discover (default ${DEFAULTS.probeTimeoutMs})
  --timeout <ms>         how long to wait for any other answer (default ${DEFAULTS.timeoutMs})
  --strict               treat warnings as errors
  --json                 print the report as JSON
  --trace                print every message that was exchanged
  -h, --help             show this help
  -v, --version          show the version

Exit codes
  0  every client that should connect does
  1  at least one problem was found
  2  nothing could be checked: wrong usage, unreadable config or unknown command
`;

const ERAS = ['legacy', 'modern', 'dual-era'] as const;

/**
 * Options end at "--" or at the first word that is not an option, so it does no harm if the "--"
 * was forgotten or swallowed by a wrapper script.
 */
export function parseArguments(argv: readonly string[]): Command {
  const rest = [...argv];
  if (rest[0] === 'shim') return { mode: 'shim', server: readShimCommand(rest.slice(1)) };
  if (rest[0] === 'check') rest.shift();

  const command: CheckCommand = {
    mode: 'check',
    target: { server: { command: '' } },
    options: {},
    strict: false,
    json: false,
    trace: false,
  };
  let config: string | undefined;
  const only: string[] = [];

  while (rest[0]?.startsWith('-') === true && rest[0] !== '--') {
    const [flag, inline] = splitOnce(rest.shift() ?? '', '=');
    const value = (): string => {
      const next = inline ?? rest.shift();
      if (next === undefined || next === '' || next === '--') throw new UsageError(`${flag} needs a value.`);
      return next;
    };
    switch (flag) {
      case '-h':
      case '--help':
        return { mode: 'help' };
      case '-v':
      case '--version':
        return { mode: 'version' };
      case '--config':
        config = value();
        break;
      case '--server':
        only.push(value());
        break;
      case '--timeout':
        command.options.timeoutMs = milliseconds(flag, value());
        break;
      case '--probe-timeout':
        command.options.probeTimeoutMs = milliseconds(flag, value());
        break;
      case '--require':
        command.options.require = era(value());
        break;
      case '--strict':
      case '--json':
      case '--trace':
        if (inline !== undefined) throw new UsageError(`${flag} takes no value.`);
        command[flag.slice(2) as 'strict' | 'json' | 'trace'] = true;
        break;
      default:
        throw new UsageError(`Unknown option: ${flag}`);
    }
  }
  if (rest[0] === '--') rest.shift();

  if (config !== undefined) {
    if (rest.length > 0) throw new UsageError('Give either --config or a command, not both.');
    return { ...command, target: { config, only } };
  }
  if (only.length > 0) throw new UsageError('--server only works together with --config.');
  return { ...command, target: { server: readCommand(rest) } };
}

function readShimCommand(rest: string[]): ServerCommand {
  if (rest[0] === '--') rest.shift();
  else if (rest[0]?.startsWith('-') === true) throw new UsageError(`shim takes no options: ${rest[0]}`);
  return readCommand(rest);
}

function readCommand([command, ...args]: string[]): ServerCommand {
  if (command === undefined || command === '') {
    throw new UsageError('Which server? Example: mcp-era-check -- node ./server.js');
  }
  return { command, args };
}

function splitOnce(text: string, separator: string): [string, string | undefined] {
  const index = text.indexOf(separator);
  return index === -1 ? [text, undefined] : [text.slice(0, index), text.slice(index + 1)];
}

function milliseconds(flag: string, text: string): number {
  const value = Number(text);
  // setTimeout cannot count any further than this.
  if (!Number.isInteger(value) || value < 1 || value > 2 ** 31 - 1) {
    throw new UsageError(`${flag} needs a whole number of milliseconds, not "${text}".`);
  }
  return value;
}

function era(text: string): (typeof ERAS)[number] {
  const found = ERAS.find((name) => name === text);
  if (found === undefined) throw new UsageError(`--require needs one of ${ERAS.join(', ')}, not "${text}".`);
  return found;
}
