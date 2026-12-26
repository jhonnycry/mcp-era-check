import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { PassThrough } from 'node:stream';
import { text } from 'node:stream/consumers';
import { suite, test } from 'node:test';
import { checkServer } from '../src/check.ts';
import { StartError } from '../src/connection.ts';
import { runShim } from '../src/shim.ts';
import { fake, node, problems, shimmed, statuses } from './helpers.ts';

/** Sends every line back, so that the test sees what got through to the server. */
const ECHO = node('-e', 'process.stdin.pipe(process.stdout)');

async function throughShim(
  chunks: (string | Buffer)[],
  server = ECHO,
): Promise<{ output: string; code: number }> {
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const output = text(stdout);
  const exit = runShim(server, { stdin, stdout });
  for (const chunk of chunks) {
    stdin.write(chunk);
    await new Promise((resolve) => setImmediate(resolve));
  }
  stdin.end();
  const code = await exit;
  stdout.end();
  return { output: await output, code };
}

const PROBE = '{"jsonrpc":"2.0","id":"p-1","method":"server/discover","params":{}}\n';
const REJECTED = '{"jsonrpc":"2.0","id":"p-1","error":{"code":-32601,"message":"Method not found"}}\n';
const INITIALIZE = '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}\n';

suite('shim', { concurrency: 4 }, () => {
  for (const [name, behaviour] of [
    ['exits on', { beforeInit: 'exit' }],
    ['ignores', { beforeInit: 'silent' }],
  ] as const) {
    test(`fixes a server that ${name} the probe`, async () => {
      const before = await checkServer(fake(behaviour), { probeTimeoutMs: 2000 });
      assert.equal(problems(before).length, 1);
      const after = await checkServer(shimmed(fake(behaviour)));
      assert.deepEqual(problems(after), []);
      assert.deepEqual(statuses(after), {
        handshake: 'connected',
        'dual-era': 'connected',
        'per-request': 'unsupported',
      });
    });
  }

  test('answers requests before initialize itself and drops their notifications', async () => {
    const cancelled = '{"jsonrpc":"2.0","method":"notifications/cancelled","params":{"requestId":"p-1"}}\n';
    const { output } = await throughShim([PROBE, cancelled, INITIALIZE]);
    assert.equal(output, REJECTED + INITIALIZE);
  });

  test('lets ping through before initialize', async () => {
    const ping = '{"jsonrpc":"2.0","id":7,"method":"ping"}\n';
    assert.equal((await throughShim([ping])).output, ping);
  });

  test('changes nothing after initialize, not even invalid or odd lines', async () => {
    const rest = `${PROBE}not json\r\n\n{"text":"äöü 🎉"}\nno newline at the end`;
    assert.equal((await throughShim([INITIALIZE + rest])).output, INITIALIZE + rest);
  });

  test('copes with messages that arrive in pieces', async () => {
    const bytes = Buffer.from(`${PROBE}${INITIALIZE}{"text":"äöü 🎉"}\n`);
    const pieces = Array.from({ length: Math.ceil(bytes.length / 7) }, (_, i) =>
      bytes.subarray(i * 7, i * 7 + 7),
    );
    const { output } = await throughShim(pieces);
    assert.equal(output, `${REJECTED}${INITIALIZE}{"text":"äöü 🎉"}\n`);
  });

  test('passes on the exit code', async () => {
    assert.equal((await throughShim([], node('-e', 'process.exit(7)'))).code, 7);
  });

  test('ends when the server ends, even if the client keeps stdin open', async () => {
    const { command, args = [] } = shimmed(node('-e', 'process.exit(5)'));
    const child = spawn(command, args, { stdio: ['pipe', 'ignore', 'ignore'] });
    const code = await new Promise((resolve) => child.once('exit', resolve));
    assert.equal(code, 5);
  });

  test('rejects if there is no such command', async () => {
    const streams = { stdin: new PassThrough(), stdout: new PassThrough() };
    await assert.rejects(runShim({ command: 'mcp-era-check-no-such-command' }, streams), StartError);
  });
});
