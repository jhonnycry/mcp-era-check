import { spawnSync, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';
import { spawn } from 'cross-spawn';
import { METHOD_NOT_FOUND, parseLine, type JsonObject, type RpcError } from './protocol.ts';

/** How to start a stdio MCP server. */
export interface ServerCommand {
  command: string;
  args?: readonly string[];
  /** Added on top of the current environment. */
  env?: Readonly<Record<string, string>>;
  cwd?: string;
}

/** What came back for one request. `timeout` leaves the request open: a late answer is still kept. */
export type Reply =
  | { kind: 'result'; result: JsonObject; elapsedMs: number }
  | { kind: 'error'; error: RpcError; elapsedMs: number }
  | { kind: 'timeout'; elapsedMs: number }
  | { kind: 'exit'; code: number | null; signal: string | null; elapsedMs: number };

export type Answer = Extract<Reply, { kind: 'result' | 'error' }>;

export interface StrayLine {
  text: string;
  reason: string;
}

export interface TraceEntry {
  /** Milliseconds since the server was started. */
  atMs: number;
  direction: 'client' | 'server' | 'stderr' | 'event';
  text: string;
}

/** The command could not be started at all, so there is nothing to check. */
export class StartError extends Error {
  override name = 'StartError';
}

interface ExitInfo {
  code: number | null;
  signal: NodeJS.Signals | null;
}

const IS_WINDOWS = process.platform === 'win32';
const STDERR_LIMIT = 8_000;
/** After exit, how long to wait for output that is still in the pipe. */
const DRAIN_MS = 250;
const SIGTERM_GRACE_MS = 1_000;

const live = new Set<Connection>();

/** Force-stops every server this process still has running. For signal handlers. */
export function killAllConnections(): void {
  for (const connection of live) connection.kill();
}

/** One server process plus the client's end of its stdio transport. */
export class Connection {
  readonly strayLines: StrayLine[] = [];
  /** Methods of requests the server sent to the client. */
  readonly serverRequests: string[] = [];
  /** Answers whose id belongs to no request that was sent. */
  readonly unmatchedAnswers: string[] = [];
  readonly trace: TraceEntry[] = [];
  /** Clients answer server-to-client requests only in the handshake era. */
  answersServerRequests = false;

  readonly #child: ChildProcessWithoutNullStreams;
  readonly #startedAt = performance.now();
  readonly #waiting = new Map<number, (answer: Answer) => void>();
  readonly #sentAt = new Map<number, number>();
  readonly #late = new Map<number, Answer>();
  readonly #exited: Promise<ExitInfo>;
  #exitInfo: ExitInfo | undefined;
  #startError: Error | undefined;
  #stderr = '';
  #nextId = 1;

  private constructor(child: ChildProcessWithoutNullStreams) {
    this.#child = child;
    this.#exited = this.#watchExit();
    this.#readLines(child.stdout, (line) => {
      this.#receive(line);
    });
    const decoder = new StringDecoder('utf8');
    child.stderr.on('data', (chunk: Buffer) => {
      const text = decoder.write(chunk);
      this.#stderr = (this.#stderr + text).slice(-STDERR_LIMIT);
      this.#record('stderr', text.trimEnd());
    });
    // A server that has already gone away makes writes fail. The exit itself is what gets reported.
    child.stdin.on('error', () => undefined);
    live.add(this);
  }

  static async open(server: ServerCommand): Promise<Connection> {
    const child = spawn(server.command, [...(server.args ?? [])], {
      cwd: server.cwd,
      env: { ...process.env, ...server.env },
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      // Own process group, so wrappers such as npx can be stopped together with what they started.
      detached: !IS_WINDOWS,
    });
    const connection = new Connection(child);
    await new Promise<void>((resolve) => {
      child.once('spawn', resolve);
      child.once('error', () => {
        resolve();
      });
    });
    connection.throwIfNotStarted();
    return connection;
  }

  /** On Windows a missing command only shows up after cmd.exe has given up, so this is asked again later. */
  throwIfNotStarted(): void {
    if (this.#startError !== undefined) {
      live.delete(this);
      throw new StartError(this.#startError.message);
    }
  }

  get stderr(): string {
    return this.#stderr.trim();
  }

  /** Sends a request and waits for its answer, the server's exit, or the timeout. */
  async request(
    method: string,
    params: JsonObject,
    timeoutMs: number,
  ): Promise<{ id: number; reply: Reply }> {
    const id = this.#nextId++;
    const sentAt = performance.now();
    this.#sentAt.set(id, sentAt);
    const elapsed = (): number => Math.round(performance.now() - sentAt);

    let timer: NodeJS.Timeout | undefined;
    const reply = await Promise.race<Reply>([
      new Promise<Reply>((resolve) => {
        this.#waiting.set(id, resolve);
        this.#send({ jsonrpc: '2.0', id, method, params });
      }),
      this.#exited.then((info) => ({ kind: 'exit', ...info, elapsedMs: elapsed() })),
      new Promise<Reply>((resolve) => {
        timer = setTimeout(() => {
          resolve({ kind: 'timeout', elapsedMs: elapsed() });
        }, timeoutMs);
      }),
    ]);
    clearTimeout(timer);
    this.#waiting.delete(id);
    this.throwIfNotStarted();
    return { id, reply };
  }

  notify(method: string, params?: JsonObject): void {
    this.#send({ jsonrpc: '2.0', method, ...(params === undefined ? {} : { params }) });
  }

  /** An answer that arrived after `request` had already given up on it. */
  lateAnswer(id: number): Answer | undefined {
    return this.#late.get(id);
  }

  /** Closes stdin, as clients do. Resolves to false if the server had to be stopped by force. */
  async close(graceMs: number): Promise<boolean> {
    this.#child.stdin.end();
    const exitedByItself = await this.#exitsWithin(graceMs);
    if (!exitedByItself) {
      this.#record('event', `still running ${graceMs} ms after stdin was closed, stopping it`);
      if (!IS_WINDOWS) {
        this.#signalGroup('SIGTERM');
        await this.#exitsWithin(SIGTERM_GRACE_MS);
      }
    }
    this.kill();
    if (!exitedByItself) await this.#exitsWithin(SIGTERM_GRACE_MS);
    this.#child.stdout.destroy();
    this.#child.stderr.destroy();
    live.delete(this);
    return exitedByItself;
  }

  /** Stops the server and everything it started. Safe to call more than once. */
  kill(): void {
    if (!IS_WINDOWS) {
      this.#signalGroup('SIGKILL');
    } else if (this.#exitInfo === undefined && this.#child.pid !== undefined) {
      spawnSync('taskkill', ['/PID', String(this.#child.pid), '/T', '/F'], {
        stdio: 'ignore',
        windowsHide: true,
      });
    }
  }

  #signalGroup(signal: NodeJS.Signals): void {
    if (this.#child.pid === undefined) return;
    try {
      process.kill(-this.#child.pid, signal);
    } catch {
      // The whole group is already gone.
    }
  }

  async #exitsWithin(ms: number): Promise<boolean> {
    let timer: NodeJS.Timeout | undefined;
    const exited = await Promise.race([
      this.#exited.then(() => true),
      new Promise<boolean>((resolve) => {
        timer = setTimeout(() => {
          resolve(false);
        }, ms);
      }),
    ]);
    clearTimeout(timer);
    return exited;
  }

  #watchExit(): Promise<ExitInfo> {
    return new Promise((resolve) => {
      const finish = (info: ExitInfo): void => {
        if (this.#exitInfo !== undefined) return;
        this.#exitInfo = info;
        this.#record('event', `server exited (${info.signal ?? `code ${info.code}`})`);
        resolve(info);
      };
      this.#child.once('error', (error) => {
        this.#startError = error;
        finish({ code: null, signal: null });
      });
      this.#child.once('exit', (code, signal) => {
        // 'close' follows once the pipes are drained, unless a grandchild keeps them open.
        const timer = setTimeout(() => {
          finish({ code, signal });
        }, DRAIN_MS);
        this.#child.once('close', () => {
          clearTimeout(timer);
          finish({ code, signal });
        });
      });
    });
  }

  #readLines(stream: NodeJS.ReadableStream, onLine: (line: string) => void): void {
    const decoder = new StringDecoder('utf8');
    let rest = '';
    stream.on('data', (chunk: Buffer) => {
      const lines = (rest + decoder.write(chunk)).split('\n');
      rest = lines.pop() ?? '';
      for (const line of lines) onLine(line.endsWith('\r') ? line.slice(0, -1) : line);
    });
    stream.on('end', () => {
      if (rest !== '') onLine(rest);
    });
  }

  #receive(line: string): void {
    this.#record('server', line);
    const message = parseLine(line);
    switch (message.kind) {
      case 'invalid':
        this.strayLines.push({ text: line, reason: message.reason });
        return;
      case 'notification':
        return;
      case 'request':
        this.serverRequests.push(message.method);
        if (this.answersServerRequests) this.#answerServer(message.id, message.method);
        return;
      default:
        this.#settle(line, message);
    }
  }

  #settle(line: string, message: Extract<ReturnType<typeof parseLine>, { kind: 'result' | 'error' }>): void {
    const id = typeof message.id === 'number' ? message.id : undefined;
    const sentAt = id === undefined ? undefined : this.#sentAt.get(id);
    if (id === undefined || sentAt === undefined) {
      this.unmatchedAnswers.push(line);
      return;
    }
    const elapsedMs = Math.round(performance.now() - sentAt);
    const answer: Answer =
      message.kind === 'result'
        ? { kind: 'result', result: message.result, elapsedMs }
        : { kind: 'error', error: message.error, elapsedMs };
    const waiting = this.#waiting.get(id);
    if (waiting === undefined) this.#late.set(id, answer);
    else waiting(answer);
  }

  #answerServer(id: string | number, method: string): void {
    this.#send(
      method === 'ping'
        ? { jsonrpc: '2.0', id, result: {} }
        : { jsonrpc: '2.0', id, error: { code: METHOD_NOT_FOUND, message: 'Method not found' } },
    );
  }

  #send(message: JsonObject): void {
    const line = JSON.stringify(message);
    this.#record('client', line);
    if (this.#child.stdin.writable) this.#child.stdin.write(`${line}\n`);
  }

  #record(direction: TraceEntry['direction'], text: string): void {
    this.trace.push({ atMs: Math.round(performance.now() - this.#startedAt), direction, text });
  }
}
