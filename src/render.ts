import { styleText } from 'node:util';
import type { Era, Report } from './check.ts';
import type { ClientKind, ClientResult } from './clients.ts';
import type { TraceEntry } from './connection.ts';
import type { Severity } from './findings.ts';
import type { Outcome } from './run.ts';

export const CLIENTS: Record<ClientKind, { name: string; how: string }> = {
  handshake: { name: 'Old client', how: 'initialize' },
  'dual-era': { name: 'Dual-era client', how: 'server/discover, else initialize' },
  'per-request': { name: 'New-only client', how: 'no handshake, no probe' },
  future: { name: 'Future client', how: 'newer revision, then retry' },
};

export const STATUS: Record<ClientResult['status'], { mark: string; text: string; color: Color }> = {
  connected: { mark: '✔', text: 'connects', color: 'green' },
  failed: { mark: '✖', text: 'FAILS', color: 'red' },
  unsupported: { mark: '–', text: 'not served', color: 'dim' },
  skipped: { mark: '–', text: 'not tried', color: 'dim' },
};

const SEVERITY_COLOR: Record<Severity, Color> = { error: 'red', warning: 'yellow', info: 'blue' };

const ERA_TEXT: Record<Era, string> = {
  'dual-era': 'serves old and new clients',
  legacy: 'serves only the initialize handshake (2025-11-25 and earlier)',
  modern: 'serves only 2026-07-28 and later',
  none: 'serves nobody',
};

const DIRECTION: Record<TraceEntry['direction'], string> = {
  client: '→',
  server: '←',
  stderr: '!',
  event: '·',
};

const STDERR_LINES = 8;

type Color = 'green' | 'red' | 'yellow' | 'blue' | 'dim' | 'bold';
export type Paint = (color: Color, text: string) => string;

export const plain: Paint = (_color, text) => text;
export const colored: Paint = (color, text) => styleText(color, text, { validateStream: false });

export function renderOutcome(
  outcome: Outcome,
  paint: Paint,
  options: { trace?: boolean; strict?: boolean },
): string {
  if ('report' in outcome) return `\n${renderReport(outcome.report, paint, options)}`;
  const [color, text] =
    'error' in outcome
      ? (['red', outcome.error] as const)
      : (['dim', `Skipped: ${outcome.skipped}`] as const);
  return `\n${paint('bold', printable(outcome.target))}\n\n  ${paint(color, printable(text))}\n`;
}

export function renderReport(report: Report, paint: Paint, { trace = false, strict = false } = {}): string {
  const lines = [paint('bold', printable(report.target)), ''];

  const width = Math.max(...Object.values(CLIENTS).map(({ name, how }) => `${name} (${how})`.length));
  for (const result of report.clients) {
    const { name, how } = CLIENTS[result.client];
    const { mark, text, color } = STATUS[result.status];
    const label = `${name} (${how})`.padEnd(width);
    lines.push(
      `  ${paint(color, mark)} ${label}  ${paint(color, text.padEnd(10))}  ${printable(describeClient(result))}`.trimEnd(),
    );
  }

  for (const { id, severity, title, detail, fix, spec } of report.findings) {
    lines.push(
      '',
      `  ${paint(SEVERITY_COLOR[severity], severity)}  ${paint('bold', title)}  ${paint('dim', id)}`,
    );
    lines.push(`    ${printable(detail)}`);
    if (fix !== undefined) lines.push(`    Fix: ${fix}`);
    if (spec !== undefined) lines.push(`    ${paint('dim', spec)}`);
  }

  if (report.stderr !== undefined) {
    lines.push('', '  Last output on stderr');
    lines.push(
      ...report.stderr
        .split('\n')
        .slice(-STDERR_LINES)
        .map((line) => paint('dim', `    ${printable(line)}`)),
    );
  }

  if (trace) {
    for (const { client, entries } of report.traces) {
      lines.push('', `  Trace: ${CLIENTS[client].name}`);
      for (const { atMs, direction, text } of entries) {
        lines.push(
          paint('dim', `    ${String(atMs).padStart(6)} ms ${DIRECTION[direction]} ${printable(text)}`),
        );
      }
    }
  }

  const passed = passes(report, strict);
  lines.push('', `  ${paint(passed ? 'green' : 'red', passed ? 'PASS' : 'FAIL')}  ${verdict(report)}`, '');
  return lines.join('\n');
}

export function verdict(report: Report): string {
  const count = (severity: Severity): number =>
    report.findings.filter((item) => item.severity === severity).length;
  return `${ERA_TEXT[report.era]}, ${plural(count('error'), 'error')}, ${plural(count('warning'), 'warning')}`;
}

export function passes(report: Report, strict: boolean): boolean {
  return report.ok && !(strict && report.findings.some(({ severity }) => severity === 'warning'));
}

export function describeClient({
  status,
  reason,
  protocolVersion,
  via,
  tools,
  connectMs,
}: ClientResult): string {
  if (status !== 'connected') return reason ?? '';
  return [
    [protocolVersion, via].filter((part) => part !== undefined).join(' via '),
    ...(tools === undefined ? [] : [plural(tools.length, 'tool')]),
    ...(connectMs === undefined ? [] : [`${connectMs} ms`]),
  ].join(', ');
}

/** Servers control this text. Escape control characters, so they cannot control the terminal. */
export function printable(text: string): string {
  // eslint-disable-next-line no-control-regex
  return text.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, (char) => {
    return char === '\r' ? '' : `\\x${char.charCodeAt(0).toString(16).padStart(2, '0')}`;
  });
}

function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? '' : 's'}`;
}
