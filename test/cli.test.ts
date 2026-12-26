import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, suite, test } from 'node:test';
import type { Report } from '../src/check.ts';
import { VERSION } from '../src/version.ts';
import { CLI, fake, FAKE } from './helpers.ts';

interface Result {
  code: number;
  stdout: string;
  stderr: string;
}

function run(...args: string[]): Promise<Result> {
  return new Promise((resolve) => {
    const env: NodeJS.ProcessEnv = { ...process.env, NO_COLOR: '1' };
    delete env.FORCE_COLOR;
    const child = execFile(process.execPath, [CLI, ...args], { env }, (_error, stdout, stderr) => {
      resolve({ code: child.exitCode ?? -1, stdout, stderr });
    });
  });
}

function command(behaviour: Record<string, unknown> = {}): string[] {
  const { command, args = [] } = fake(behaviour);
  return ['--', command, ...args];
}

suite('command line', { concurrency: 4 }, () => {
  let directory = '';
  before(async () => {
    directory = await mkdtemp(join(tmpdir(), 'mcp-era-check-'));
  });
  after(() => rm(directory, { recursive: true }));

  async function config(name: string, mcpServers: unknown): Promise<string> {
    const path = join(directory, name);
    await writeFile(path, JSON.stringify({ mcpServers }));
    return path;
  }

  const entry = (behaviour: Record<string, unknown> = {}) => ({
    command: process.execPath,
    args: [FAKE, JSON.stringify(behaviour)],
  });

  test('exits with 0 and a readable report if all is well', async () => {
    const { code, stdout, stderr } = await run(...command({ modern: true }));
    assert.equal(code, 0);
    assert.equal(stderr, '');
    assert.match(stdout, /✔ Old client \(initialize\) +connects +2025-11-25 via initialize, 2 tools, \d+ ms/);
    assert.match(stdout, /PASS {2}serves old and new clients, 0 errors, 0 warnings/);
  });

  test('exits with 1 and explains the problem', async () => {
    const { code, stdout } = await run(...command({ beforeInit: 'exit' }));
    assert.equal(code, 1);
    assert.match(stdout, /✖ Dual-era client .* FAILS +the server exited with code 1 on server\/discover/);
    assert.match(
      stdout,
      /error {2}The server exits when a client opens with server\/discover {2}exits-on-probe/,
    );
    assert.match(stdout, /Last output on stderr\n[^]*expect initialize request/);
    assert.match(stdout, /FAIL {2}serves only the initialize handshake/);
  });

  test('--strict turns warnings into failures', async () => {
    const [lenient, strict] = await Promise.all([
      run(...command({ modern: true, anyVersion: true })),
      run('--strict', ...command({ modern: true, anyVersion: true })),
    ]);
    assert.equal(lenient.code, 0);
    assert.equal(strict.code, 1);
    assert.match(strict.stdout, /FAIL .* 0 errors, 1 warning\n/);
  });

  test('--json prints one report, with traces only on request', async () => {
    const [short, long] = await Promise.all([
      run('--json', ...command()),
      run('--json', '--trace', ...command()),
    ]);
    const report = JSON.parse(short.stdout) as Report;
    assert.equal(report.schemaVersion, 1);
    assert.deepEqual(report.tool, { name: 'mcp-era-check', version: VERSION });
    assert.equal(report.era, 'legacy');
    assert.equal('traces' in report, false);
    assert.equal((JSON.parse(long.stdout) as Report).traces.length, 2);
  });

  test('--trace shows the messages', async () => {
    const { stdout } = await run('--trace', ...command());
    assert.match(stdout, /ms → \{"jsonrpc":"2\.0","id":1,"method":"server\/discover"/);
    assert.match(stdout, /ms ← \{"jsonrpc":"2\.0","id":1,"error":/);
  });

  test('servers cannot send control sequences to the terminal', async () => {
    const { stdout } = await run(
      '--trace',
      ...command({ banner: '\u001b[2Jgone\u0007', version: '\u001b[31mred' }),
    );
    assert.equal(stdout.includes('\u001b') || stdout.includes('\u0007'), false);
    assert.match(stdout, /\\x1b\[2Jgone\\x07/);
    assert.match(stdout, /connects +\\x1b\[31mred via initialize/);
  });

  test('--config checks every server and reports the worst result', async () => {
    const path = await config('mixed.json', {
      good: entry({ modern: true }),
      bad: entry({ beforeInit: 'exit' }),
      remote: { url: 'https://example.com/mcp' },
      missing: { command: 'mcp-era-check-no-such-command' },
    });
    const [text, json] = await Promise.all([run('--config', path), run('--config', path, '--json')]);
    assert.equal(text.code, 1);
    assert.match(
      text.stdout,
      /\ngood\n[^]*PASS[^]*\nbad\n[^]*FAIL[^]*\nremote\n\n {2}Skipped: it is a remote server/,
    );
    assert.match(text.stdout, /\nmissing\n\n {2}Cannot start the server: .*ENOENT/);
    const reports = JSON.parse(json.stdout) as { target: string; ok?: boolean }[];
    assert.deepEqual(
      reports.map(({ target, ok }) => [target, ok]),
      [
        ['good', true],
        ['bad', false],
        ['remote', undefined],
        ['missing', undefined],
      ],
    );
  });

  test('a config report does not leak arguments or environment variables', async () => {
    const secret = { ...entry({ beforeInit: 'exit' }), env: { TOKEN: 'hunter2' } };
    secret.args.push('--api-key=hunter2');
    const path = await config('secret.json', { secret });
    const [text, json] = await Promise.all([
      run('--config', path, '--trace'),
      run('--config', path, '--json', '--trace'),
    ]);
    assert.doesNotMatch(text.stdout + json.stdout, /hunter2/);
  });

  test('--server selects from the config', async () => {
    const path = await config('select.json', { good: entry(), bad: entry({ exitAtStart: 1 }) });
    const [good, typo] = await Promise.all([
      run('--config', path, '--server', 'good'),
      run('--config', path, '--server', 'goood'),
    ]);
    assert.equal(good.code, 0);
    assert.doesNotMatch(good.stdout, /\nbad\n/);
    assert.equal(typo.code, 2);
    assert.match(typo.stderr, /has no server named goood\. It has: good, bad\./);
  });

  test('exits with 2 if nothing could be checked', async () => {
    const remoteOnly = await config('remote.json', { remote: { url: 'https://example.com/mcp' } });
    const empty = await config('empty.json', {});
    const results = await Promise.all([
      run(),
      run('--jsno', 'x'),
      run('--config', join(directory, 'nope.json')),
      run('--config', remoteOnly),
      run('--config', empty),
      run('--', 'mcp-era-check-no-such-command'),
      run('shim', '--', 'mcp-era-check-no-such-command'),
    ]);
    assert.deepEqual(
      results.map(({ code }) => code),
      results.map(() => 2),
    );
    assert.match(results[0].stderr, /Which server\? .*\nRun "mcp-era-check --help"/);
  });

  test('--help and --version', async () => {
    const [help, version] = await Promise.all([run('--help'), run('--version')]);
    assert.deepEqual([help.code, version.code], [0, 0]);
    assert.match(help.stdout, /Usage\n/);
    assert.equal(version.stdout, `${VERSION}\n`);
  });
});
