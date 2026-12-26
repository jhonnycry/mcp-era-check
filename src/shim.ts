import { constants } from 'node:os';
import { Transform, type Readable, type Writable } from 'node:stream';
import { spawn } from 'cross-spawn';
import { StartError, type ServerCommand } from './connection.ts';
import { METHOD_NOT_FOUND, parseLine, type RequestId } from './protocol.ts';

export interface ShimStreams {
  stdin: Readable;
  stdout: Writable;
}

const NEWLINE = 0x0a;

/**
 * Runs a handshake-era server so that clients can probe it safely. Requests that come before
 * `initialize` are answered with "Method not found" and never reach the server. From `initialize`
 * on, every byte passes through unchanged. Resolves with the exit code of the server.
 */
export async function runShim(server: ServerCommand, streams: ShimStreams = process): Promise<number> {
  const child = spawn(server.command, [...(server.args ?? [])], {
    cwd: server.cwd,
    env: { ...process.env, ...server.env },
    stdio: ['pipe', 'pipe', 'inherit'],
    windowsHide: true,
  });

  const forward = (signal: NodeJS.Signals): void => {
    child.kill(signal);
  };
  const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const;
  for (const signal of signals) process.on(signal, forward);

  try {
    return await new Promise<number>((resolve, reject) => {
      child.once('error', (error) => {
        reject(new StartError(error.message));
      });
      child.once('close', (code, signal) => {
        resolve(code ?? 128 + (signal === null ? 0 : constants.signals[signal]));
      });
      // The server may exit while the client is still writing. Its exit code says enough.
      child.stdin.on('error', () => undefined);

      const answers = wholeLines();
      child.stdout.pipe(answers).pipe(streams.stdout, { end: false });
      const reply = (id: RequestId): void => {
        const error = { code: METHOD_NOT_FOUND, message: 'Method not found' };
        streams.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id, error })}\n`);
      };
      streams.stdin.pipe(holdBackUntilInitialize(reply)).pipe(child.stdin);
    });
  } finally {
    for (const signal of signals) process.off(signal, forward);
    streams.stdin.unpipe();
  }
}

/** Only passes on complete lines, so that an answer of the shim never lands inside a server message. */
function wholeLines(): Transform {
  let rest: Buffer[] = [];
  return new Transform({
    transform(chunk: Buffer, _encoding, done) {
      const end = chunk.lastIndexOf(NEWLINE) + 1;
      if (end === 0) {
        rest.push(chunk);
        done();
        return;
      }
      const lines = Buffer.concat([...rest, chunk.subarray(0, end)]);
      rest = end < chunk.length ? [chunk.subarray(end)] : [];
      done(null, lines);
    },
    flush(done) {
      done(null, Buffer.concat(rest));
    },
  });
}

function holdBackUntilInitialize(reply: (id: RequestId) => void): Transform {
  let initialized = false;
  let rest = Buffer.alloc(0);

  const judge = (line: Buffer): 'initialize' | 'pass' | 'hold back' => {
    const message = parseLine(line.toString('utf8').trimEnd());
    if (message.kind === 'request') {
      if (message.method === 'initialize') return 'initialize';
      if (message.method === 'ping') return 'pass';
      reply(message.id);
      return 'hold back';
    }
    // Before initialize, a notification can only be about a request that was held back.
    return message.kind === 'notification' ? 'hold back' : 'pass';
  };

  return new Transform({
    transform(chunk: Buffer, _encoding, done) {
      if (initialized) {
        done(null, chunk);
        return;
      }
      rest = Buffer.concat([rest, chunk]);
      for (let end = rest.indexOf(NEWLINE); end !== -1; end = rest.indexOf(NEWLINE)) {
        const line = rest.subarray(0, end + 1);
        const verdict = judge(line);
        if (verdict === 'initialize') {
          initialized = true;
          this.push(rest);
          rest = Buffer.alloc(0);
          break;
        }
        if (verdict === 'pass') this.push(line);
        rest = rest.subarray(end + 1);
      }
      done();
    },
    flush(done) {
      done(null, rest);
    },
  });
}
