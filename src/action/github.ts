import { randomUUID } from 'node:crypto';
import type { Finding } from '../findings.ts';
import { CLIENTS, describeClient, passes, printable, STATUS, verdict } from '../render.ts';
import type { Outcome } from '../run.ts';
import { VERSION } from '../version.ts';

/** Where an annotation shows up. Without a file it is only listed on the page of the workflow run. */
export interface Location {
  file?: string;
  line?: number;
}

/** A workflow command, which is how a step talks to the runner. */
export function workflowCommand(
  name: string,
  message: string,
  properties: Record<string, string | number | undefined> = {},
): string {
  const list = Object.entries(properties)
    .filter(([, value]) => value !== undefined)
    .map(([key, value]) => `${key}=${escapeProperty(String(value))}`)
    .join(',');
  return `::${name}${list === '' ? '' : ` ${list}`}::${escapeData(message)}\n`;
}

/**
 * The runner obeys every line that looks like a workflow command, even an indented one. Servers
 * control parts of the report, so it has to be printed with commands turned off.
 */
export function withoutCommands(text: string): string {
  const token = randomUUID();
  return `::stop-commands::${token}\n${text}\n::${token}::\n`;
}

/** Annotations for everything that has to be fixed. Findings that are only good to know are left out. */
export function annotations(outcome: Outcome, strict: boolean, location: Location): string {
  if ('skipped' in outcome) return '';
  if ('error' in outcome) return errorCommand(outcome.target, outcome.error, location);
  const { target, findings } = outcome.report;
  return findings
    .filter(({ severity }) => severity !== 'info')
    .map(({ severity, title, detail, fix, spec }) =>
      workflowCommand(
        severity === 'error' || strict ? 'error' : 'warning',
        [`${target}: ${detail}`, fix === undefined ? undefined : `Fix: ${fix}`, spec]
          .filter((line) => line !== undefined)
          .map(printable)
          .join('\n'),
        { title, ...location },
      ),
    )
    .join('');
}

export function errorCommand(target: string, message: string, location: Location = {}): string {
  return workflowCommand('error', printable(message), { title: printable(target), ...location });
}

/** Markdown for the page of the workflow run. */
export function summary(outcomes: readonly Outcome[], strict: boolean): string {
  return `## mcp-era-check\n\n${outcomes.map((outcome) => summarize(outcome, strict)).join('\n')}`;
}

function summarize(outcome: Outcome, strict: boolean): string {
  if ('skipped' in outcome) return `### ➖ ${escape(outcome.target)}\n\nSkipped: ${escape(outcome.skipped)}\n`;
  if ('error' in outcome) return `### ❌ ${escape(outcome.target)}\n\n${escape(outcome.error)}\n`;
  const { report } = outcome;
  const clients = report.clients.map((result) => {
    const { name, how } = CLIENTS[result.client];
    const { mark, text } = STATUS[result.status];
    return `| ${name} (${how}) | ${mark} ${text} | ${escape(describeClient(result))} |\n`;
  });
  return [
    `### ${passes(report, strict) ? '✅' : '❌'} ${escape(report.target)}\n\n`,
    `${escape(verdict(report))}\n\n`,
    '| Client | Result | Details |\n| --- | --- | --- |\n',
    ...clients,
    ...(report.findings.length === 0 ? [] : ['\n']),
    ...report.findings.map(summarizeFinding),
  ].join('');
}

function summarizeFinding({ id, severity, title, detail, fix }: Finding): string {
  const docs = `https://github.com/jhonnycry/mcp-era-check/blob/v${VERSION}/docs/findings.md#${id}-${severity}`;
  const advice = fix === undefined ? '' : `<br>Fix: ${escape(fix)}`;
  return `- **${severity}: ${escape(title)}** ([${id}](${docs}))<br>${escape(detail)}${advice}\n`;
}

function escape(text: string): string {
  return printable(text)
    .replace(/\s+/g, ' ')
    .replace(/[\\`*_{}[\]<>#|~&$]/g, '\\$&');
}

function escapeData(text: string): string {
  return text.replaceAll('%', '%25').replaceAll('\r', '%0D').replaceAll('\n', '%0A');
}

function escapeProperty(text: string): string {
  return escapeData(text).replaceAll(':', '%3A').replaceAll(',', '%2C');
}
