import { fileURLToPath } from 'node:url';
import { checkServer, type CheckOptions, type Report } from '../src/check.ts';
import type { ServerCommand } from '../src/connection.ts';

export const CLI = path('../src/cli.ts');
export const FAKE = path('./fixtures/fake-server.mjs');
export const SDK_V1 = path('./fixtures/sdk-v1-server.mjs');
export const SDK_V2 = path('./fixtures/sdk-v2-server.mjs');

export function path(relative: string): string {
  return fileURLToPath(new URL(relative, import.meta.url));
}

export function node(...args: string[]): ServerCommand {
  return { command: process.execPath, args };
}

/** See the top of fake-server.mjs for what can be scripted. */
export function fake(behaviour: Record<string, unknown> = {}): ServerCommand {
  return node(FAKE, JSON.stringify(behaviour));
}

export function shimmed({ command, args = [] }: ServerCommand): ServerCommand {
  return node(CLI, 'shim', '--', command, ...args);
}

export function check(behaviour: Record<string, unknown>, options?: CheckOptions): Promise<Report> {
  return checkServer(fake(behaviour), options);
}

/** Finding ids without the purely informational ones. */
export function problems(report: Report): string[] {
  return report.findings.filter(({ severity }) => severity !== 'info').map(({ id }) => id);
}

export function statuses(report: Report): Record<string, string> {
  return Object.fromEntries(report.clients.map(({ client, status }) => [client, status]));
}
