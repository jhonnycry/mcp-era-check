import {
  dualEraClient,
  futureClient,
  handshakeClient,
  LISTABLE_FEATURES,
  perRequestClient,
  type Client,
  type ClientKind,
  type ClientResult,
  type Session,
  type Timeouts,
} from './clients.ts';
import { Connection, type ServerCommand, type TraceEntry } from './connection.ts';
import { finding, type Finding, type FindingId } from './findings.ts';
import { VERSION } from './version.ts';

/** Which clients the server serves. `none` means that nobody could connect. */
export type Era = 'dual-era' | 'legacy' | 'modern' | 'none';

export interface CheckOptions extends Partial<Timeouts> {
  /** How the server is called in the report. Defaults to its command line. */
  label?: string;
  /** Adds an error unless the server serves this era. `dual-era` demands both. */
  require?: Exclude<Era, 'none'>;
  /** How long the server may take to exit after its stdin is closed. */
  shutdownTimeoutMs?: number;
}

export interface Report {
  schemaVersion: 1;
  tool: { name: 'mcp-era-check'; version: string };
  target: string;
  era: Era;
  /** True if there are no findings of severity `error`. */
  ok: boolean;
  clients: ClientResult[];
  findings: Finding[];
  /** The last output on stderr. Only set if a client failed. */
  stderr?: string;
  /** Every message of every simulated client, in order. */
  traces: { client: ClientKind; entries: TraceEntry[] }[];
}

export const DEFAULTS = {
  timeoutMs: 30_000,
  probeTimeoutMs: 5_000,
  shutdownTimeoutMs: 3_000,
} as const;

/** If even initialize fails, these say nothing new. */
const CONSEQUENCES_OF_A_BROKEN_SERVER: FindingId[] = ['exits-on-probe', 'fallback-fails'];

const MAX_QUOTED_LINES = 3;
const MAX_QUOTE_LENGTH = 120;

/**
 * Starts the server once per simulated client, one after another, and reports who can connect.
 * Throws `StartError` if the command cannot be started.
 */
export async function checkServer(server: ServerCommand, options: CheckOptions = {}): Promise<Report> {
  const run = new CheckRun(server, options);

  // The handshake client goes first: it also absorbs a slow first start, such as an npx download.
  const handshake = await run.client('handshake', handshakeClient);
  const dualEra = await run.client('dual-era', dualEraClient);
  const servesLegacy = handshake.result.status === 'connected';
  const servesModern = dualEra.result.via === 'server/discover';

  if (servesModern && dualEra.result.protocolVersion === undefined) {
    run.skip('per-request', 'skipped', 'the server only offers revisions this tool does not speak');
  } else if (servesModern) {
    const feature = LISTABLE_FEATURES.find((name) => dualEra.capabilities?.[name] !== undefined);
    if (feature === undefined) {
      run.skip('per-request', 'skipped', 'the server advertises nothing that could be listed');
    } else {
      await run.client('per-request', perRequestClient(feature));
    }
    await run.client('future', futureClient);
  } else if (servesLegacy) {
    run.skip('per-request', 'unsupported', 'the server needs the initialize handshake');
  }

  if (servesModern && !servesLegacy) {
    handshake.result.status = 'unsupported';
  }

  const era: Era = servesModern ? (servesLegacy ? 'dual-era' : 'modern') : servesLegacy ? 'legacy' : 'none';
  return run.report(era);
}

interface Attempt {
  kind: ClientKind;
  session: Session;
  connection: Connection;
  exitedOnEof: boolean;
}

class CheckRun {
  readonly #server: ServerCommand;
  readonly #options: CheckOptions;
  readonly #timeouts: Timeouts;
  readonly #attempts: Attempt[] = [];
  readonly #skipped: ClientResult[] = [];

  constructor(server: ServerCommand, options: CheckOptions) {
    this.#server = server;
    this.#options = options;
    this.#timeouts = {
      timeoutMs: options.timeoutMs ?? DEFAULTS.timeoutMs,
      probeTimeoutMs: options.probeTimeoutMs ?? DEFAULTS.probeTimeoutMs,
    };
  }

  async client(kind: ClientKind, client: Client): Promise<Session> {
    let attempt = await this.#connect(kind, client);
    // A busy machine can make any server look slow. Only believe a timeout that happens twice.
    if (attempt.session.probeTimedOut) attempt = await this.#connect(kind, client);
    this.#attempts.push(attempt);
    return attempt.session;
  }

  async #connect(kind: ClientKind, client: Client): Promise<Attempt> {
    const connection = await Connection.open(this.#server);
    let session: Session;
    let exitedOnEof: boolean;
    try {
      session = await client(connection, this.#timeouts);
    } finally {
      exitedOnEof = await connection.close(this.#options.shutdownTimeoutMs ?? DEFAULTS.shutdownTimeoutMs);
    }
    return { kind, session, connection, exitedOnEof };
  }

  skip(client: ClientKind, status: 'unsupported' | 'skipped', reason: string): void {
    this.#skipped.push({ client, status, reason });
  }

  report(era: Era): Report {
    const findings = [...this.#connectionFindings(era), ...this.#streamFindings(), ...this.#eraFindings(era)];
    const clients = [...this.#attempts.map(({ session }) => session.result), ...this.#skipped];
    const stderr = this.#attempts.findLast(({ connection }) => connection.stderr !== '')?.connection.stderr;
    return {
      schemaVersion: 1,
      tool: { name: 'mcp-era-check', version: VERSION },
      target: this.#options.label ?? [this.#server.command, ...(this.#server.args ?? [])].join(' '),
      era,
      ok: !findings.some(({ severity }) => severity === 'error'),
      clients,
      findings,
      stderr: clients.some(({ status }) => status === 'failed') ? stderr : undefined,
      traces: this.#attempts.map(({ kind, connection }) => ({ client: kind, entries: connection.trace })),
    };
  }

  #connectionFindings(era: Era): Finding[] {
    const findings = this.#attempts.flatMap(({ session }) => session.findings);
    if (era === 'none') {
      const reason = this.#attempts[0]?.session.result.reason ?? 'the server could not be reached';
      const causes = findings.filter(({ id }) => !CONSEQUENCES_OF_A_BROKEN_SERVER.includes(id));
      return [
        finding('no-client-connects', `Even a client that opens with initialize fails: ${reason}.`),
        ...causes,
      ];
    }
    const seen = new Set<string>();
    return findings.filter(({ id, detail }) => {
      const key = `${id} ${detail}`;
      return !seen.has(key) && seen.add(key);
    });
  }

  #streamFindings(): Finding[] {
    const findings: Finding[] = [];
    const connections = this.#attempts.map(({ connection }) => connection);

    const stray = connections.flatMap(({ strayLines }) => strayLines);
    if (stray.length > 0) {
      const quotes = new Set(
        stray.map(({ text, reason }) => (text.trim() === '' ? reason : `${quote(text)} (${reason})`)),
      );
      findings.push(finding('stray-stdout', `Seen on stdout: ${listQuotes([...quotes])}.`));
    }

    const modern = this.#attempts.filter(
      ({ session: { result } }) => result.status === 'connected' && result.via !== 'initialize',
    );
    const requests = new Set(modern.flatMap(({ connection }) => connection.serverRequests));
    if (requests.size > 0) {
      findings.push(
        finding('server-request-in-modern-era', `Requests on stdout: ${[...requests].join(', ')}.`),
      );
    }

    const unmatched = new Set(connections.flatMap(({ unmatchedAnswers }) => unmatchedAnswers).map(quote));
    if (unmatched.size > 0) {
      findings.push(finding('unmatched-answer', `Seen on stdout: ${listQuotes([...unmatched])}.`));
    }

    if (this.#attempts.some(({ exitedOnEof }) => !exitedOnEof)) {
      const waited = this.#options.shutdownTimeoutMs ?? DEFAULTS.shutdownTimeoutMs;
      findings.push(
        finding(
          'ignores-stdin-eof',
          `Still running ${waited} ms after stdin was closed, so it had to be stopped by force.`,
        ),
      );
    }
    return findings;
  }

  #eraFindings(era: Era): Finding[] {
    const findings: Finding[] = [];
    if (era === 'legacy')
      findings.push(finding('legacy-only', 'The server does not serve revision 2026-07-28 or later.'));
    if (era === 'modern')
      findings.push(finding('modern-only', 'The server does not accept the initialize handshake.'));

    if (era === 'dual-era') {
      const [old, modern] = (['handshake', 'dual-era'] as const).map(
        (kind) => this.#attempts.find((entry) => entry.kind === kind)?.session.result.tools ?? [],
      ) as [string[], string[]];
      const onlyOld = old.filter((name) => !modern.includes(name));
      const onlyNew = modern.filter((name) => !old.includes(name));
      const parts = [
        ...(onlyOld.length > 0 ? [`only with initialize: ${onlyOld.join(', ')}`] : []),
        ...(onlyNew.length > 0 ? [`only with 2026-07-28: ${onlyNew.join(', ')}`] : []),
      ];
      if (parts.length > 0) findings.push(finding('tools-differ', `Listed ${parts.join('; ')}.`));
    }

    const wanted = this.#options.require;
    if (wanted !== undefined && era !== wanted && era !== 'dual-era' && era !== 'none') {
      findings.push(finding('required-era-missing', `Required: ${wanted}. Found: ${era}.`));
    }
    return findings;
  }
}

function quote(text: string): string {
  const short = text.length > MAX_QUOTE_LENGTH ? `${text.slice(0, MAX_QUOTE_LENGTH)}…` : text;
  return JSON.stringify(short);
}

function listQuotes(quotes: string[]): string {
  const shown = quotes.slice(0, MAX_QUOTED_LINES).join(', ');
  const more = quotes.length - MAX_QUOTED_LINES;
  return more > 0 ? `${shown} and ${more} more` : shown;
}
