import { readFileSync } from 'node:fs';
import type { ServerCommand } from './connection.ts';
import { isObject, isStringArray } from './protocol.ts';

/** The configuration file cannot be read or has an unexpected shape. */
export class ConfigError extends Error {
  override name = 'ConfigError';
}

export type ConfiguredServer =
  | { name: string; server: ServerCommand }
  /** `skipped` says why there is nothing to start. */
  | { name: string; skipped: string };

type Environment = Readonly<Record<string, string | undefined>>;

/**
 * Reads the servers from an MCP client configuration: `mcpServers` (Claude Code, Claude Desktop,
 * Cursor and others) or `servers` (VS Code). Comments and trailing commas are allowed.
 */
export function loadConfig(path: string, environment: Environment = process.env): ConfiguredServer[] {
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch (error) {
    throw new ConfigError(`Cannot read ${path}: ${(error as Error).message}`);
  }
  return parseConfig(text, path, environment);
}

export function parseConfig(text: string, path: string, environment: Environment): ConfiguredServer[] {
  let config: unknown;
  try {
    config = JSON.parse(stripJsonComments(text));
  } catch (error) {
    throw new ConfigError(`${path} is not valid JSON: ${(error as Error).message}`);
  }
  const servers = isObject(config) ? (config.mcpServers ?? config.servers) : undefined;
  if (!isObject(servers)) {
    throw new ConfigError(`${path} has neither an "mcpServers" nor a "servers" object.`);
  }
  return Object.entries(servers).map(([name, entry]) => readServer(name, entry, environment));
}

function readServer(name: string, entry: unknown, environment: Environment): ConfiguredServer {
  if (!isObject(entry)) return { name, skipped: 'its entry is not an object' };
  if (typeof entry.command !== 'string') {
    return {
      name,
      skipped:
        typeof entry.url === 'string' ? 'it is a remote server, not a stdio server' : 'it has no command',
    };
  }

  const { args = [], env = {}, cwd } = entry;
  if (!isStringArray(args)) return { name, skipped: 'its args are not an array of strings' };
  if (!isStringRecord(env)) return { name, skipped: 'its env is not an object of strings' };

  const unresolved = new Set<string>();
  const expand = (value: string): string => expandVariables(value, environment, unresolved);
  const server: ServerCommand = {
    command: expand(entry.command),
    args: args.map(expand),
    env: Object.fromEntries(Object.entries(env).map(([key, value]) => [key, expand(value)])),
    cwd: typeof cwd === 'string' ? expand(cwd) : undefined,
  };
  if (unresolved.size > 0) return { name, skipped: `it needs a value for ${[...unresolved].join(', ')}` };
  return { name, server };
}

function isStringRecord(value: unknown): value is Record<string, string> {
  return isObject(value) && Object.values(value).every((item) => typeof item === 'string');
}

/** Supports `${NAME}`, `${NAME:-default}` and `${env:NAME}`. Everything else stays unresolved. */
function expandVariables(value: string, environment: Environment, unresolved: Set<string>): string {
  return value.replace(/\$\{([^}]*)\}/g, (reference, expression: string) => {
    const match = /^(?:env:)?([A-Za-z_][A-Za-z0-9_]*)(?::-(.*))?$/.exec(expression);
    const resolved = match?.[1] === undefined ? undefined : (environment[match[1]] ?? match[2]);
    if (resolved === undefined) unresolved.add(reference);
    return resolved ?? reference;
  });
}

/** Removes comments and trailing commas, and leaves strings alone. */
function stripJsonComments(text: string): string {
  const withoutComments = text
    .replace(/^\uFEFF/, '')
    .replace(/("(?:\\.|[^"\\])*")|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (_match, string?: string) => string ?? ' ');
  return withoutComments.replace(
    /("(?:\\.|[^"\\])*")|,(?=\s*[}\]])/g,
    (_match, string?: string) => string ?? '',
  );
}
