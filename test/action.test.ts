import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, suite, test } from 'node:test';
import { readCheckCommand, splitCommand, type InputName } from '../src/action/inputs.ts';
import { workflowCommand } from '../src/action/github.ts';
import type { Report } from '../src/check.ts';
import { path } from './helpers.ts';

const REPOSITORY = path('..');
const SOURCE = path('../src/action/main.ts');
const BUNDLE = path('../action/index.js');

interface Result {
  code: number;
  /** What the runner would take as a command, in order. */
  commands: string[];
  /** What it would only print. */
  log: string;
  outputs: Record<string, string>;
  summary: string;
}

suite('GitHub Action', { concurrency: 2 }, () => {
  let directory = '';
  let runs = 0;
  before(async () => {
    directory = await mkdtemp(join(tmpdir(), 'mcp-era-check-action-'));
  });
  after(() => rm(directory, { recursive: true }));

  async function run(
    inputs: Partial<Record<InputName, string>>,
    { entry = SOURCE, env = {} }: { entry?: string; env?: Record<string, string> } = {},
  ): Promise<Result> {
    const id = String(runs++);
    const [output, summary] = [join(directory, `${id}.output`), join(directory, `${id}.md`)];
    await Promise.all([writeFile(output, ''), writeFile(summary, '')]);
    const environment: NodeJS.ProcessEnv = {
      ...process.env,
      NO_COLOR: '1',
      GITHUB_WORKSPACE: REPOSITORY,
      GITHUB_OUTPUT: output,
      GITHUB_STEP_SUMMARY: summary,
      ...Object.fromEntries(
        Object.entries(inputs).map(([name, value]) => [`INPUT_${name.toUpperCase()}`, value]),
      ),
      ...env,
    };
    const { code, stdout } = await new Promise<{ code: number; stdout: string }>((resolve) => {
      const child = execFile(
        process.execPath,
        [entry],
        { cwd: REPOSITORY, env: environment },
        (_error, stdout) => {
          resolve({ code: child.exitCode ?? -1, stdout });
        },
      );
    });
    const pairs = (await readFile(output, 'utf8')).trimEnd().split('\n');
    return {
      code,
      ...readLikeTheRunner(stdout),
      outputs: Object.fromEntries(pairs.map((line) => line.split(/=(.*)/s).slice(0, 2) as [string, string])),
      summary: await readFile(summary, 'utf8'),
    };
  }

  for (const [name, entry] of [
    ['source', SOURCE],
    ['bundle', BUNDLE],
  ] as const) {
    test(`passes without annotations (${name})`, async () => {
      const result = await run(
        { command: `node test/fixtures/fake-server.mjs '{"modern": true}'`, require: 'dual-era' },
        { entry },
      );
      assert.equal(result.code, 0);
      assert.deepEqual(result.commands, []);
      assert.match(result.log, /PASS {2}serves old and new clients/);
      assert.match(result.summary, /^## mcp-era-check\n\n### ✅ node test\/fixtures\/fake-server\.mjs/);
      assert.match(
        result.summary,
        /\n\| Old client \(initialize\) \| ✔ connects \| 2025-11-25 via initialize/,
      );
      assert.equal(result.outputs.passed, 'true');
      const report = JSON.parse(result.outputs.report ?? '') as Report;
      assert.deepEqual([report.era, report.ok, 'traces' in report], ['dual-era', true, false]);
    });

    test(`annotates the config where the server is defined (${name})`, async () => {
      const result = await run({ config: 'mcp.json', 'working-directory': 'test/fixtures' }, { entry });
      assert.equal(result.code, 1);
      assert.equal(result.commands.length, 1);
      assert.match(
        result.commands[0] ?? '',
        /^::error title=The server exits when a client opens with server\/discover,file=test\/fixtures\/mcp\.json,line=5::exits-on-probe: The server exited with code 1 .*%0AFix: Upgrade .*%0Ahttps:\/\//,
      );
      assert.match(result.summary, /### ✅ dual-era\n[^]*### ❌ exits-on-probe\n[^]*### ➖ remote\n/);
      assert.match(result.summary, /docs\/findings\.md#exits-on-probe-error\)/);
      assert.equal(result.outputs.passed, 'false');
      assert.equal((JSON.parse(result.outputs.report ?? '') as unknown[]).length, 3);
    });
  }

  test('servers selects from the config', async () => {
    const config = 'test/fixtures/mcp.json';
    const fixtures = { 'working-directory': 'test/fixtures', config: 'mcp.json' };
    const [good, remote, typo] = await Promise.all([
      run({ ...fixtures, servers: '\n  dual-era\n  remote\n' }),
      run({ config, servers: 'remote' }),
      run({ config, servers: 'dual' }),
    ]);
    assert.deepEqual([good.code, good.commands], [0, []]);
    assert.equal(remote.code, 1);
    assert.match(remote.commands.join(), /^::error title=Nothing was checked::/);
    assert.equal(typo.code, 1);
    assert.match(typo.commands.join(), /has no server named dual\. It has: dual-era, /);
  });

  test('warnings only fail with strict, and point to annotate-file', async () => {
    const command = `node test/fixtures/fake-server.mjs '{"modern":true,"anyVersion":true}'`;
    const [lenient, strict] = await Promise.all([
      run({ command, 'annotate-file': 'src/cli.ts' }),
      run({ command, strict: 'true' }),
    ]);
    assert.equal(lenient.code, 0);
    assert.match(lenient.commands.join(), /^::warning title=[^,]+,file=src\/cli\.ts,line=1::/);
    assert.equal(strict.code, 1);
    assert.match(strict.commands.join(), /^::error title=[^,]+::/);
  });

  test('a server cannot send commands to the runner', async () => {
    const attack = '::error::pwned\n  ::add-path::/tmp/evil\n##[error]pwned';
    const behaviour = JSON.stringify({ banner: attack, version: attack });
    // Only quotes are special in the input, and JSON has no single quotes here.
    const result = await run({ command: `node test/fixtures/fake-server.mjs '${behaviour}'`, trace: 'true' });
    assert.match(result.log, /^ *::add-path::/m);
    for (const command of result.commands) {
      assert.match(command, /^::(?:error|warning) title=[A-Z]/);
      assert.doesNotMatch(command, /title=[^:]*pwned/);
    }
    assert.deepEqual(Object.keys(result.outputs), ['report', 'passed']);
    assert.doesNotMatch(result.summary, /^\s*(?:::|##\[)/m);
  });

  test('the server sees neither the inputs nor the tokens of the action', async () => {
    const script = join(directory, 'environment.mjs');
    await writeFile(script, 'console.error(Object.keys(process.env).join()); process.exit(1);');
    const { log } = await run(
      { command: `node '${script}'` },
      {
        env: {
          ACTIONS_RUNTIME_TOKEN: 'secret',
          ACTIONS_RESULTS_URL: 'https://example.com',
          ACTIONS_RUNNER_HOME: '/home',
        },
      },
    );
    assert.match(log, /ACTIONS_RUNNER_HOME/);
    assert.doesNotMatch(log, /INPUT_|ACTIONS_(?:RUNTIME|CACHE|RESULTS)_/);
  });

  test('annotates the run if the check cannot start', async () => {
    const command = 'node test/fixtures/fake-server.mjs';
    const cases: [Partial<Record<InputName, string>>, RegExp][] = [
      [{}, /Set either the input "command" or the input "config"/],
      [{ command, 'working-directory': 'nope' }, /Cannot use the working-directory "nope"/],
      [{ config: 'nope.json' }, /Cannot read nope\.json/],
      [{ command: 'mcp-era-check-no-such-command' }, /Cannot start the server: .*ENOENT/],
    ];
    for (const [inputs, message] of cases) {
      const result = await run(inputs);
      assert.equal(result.code, 1);
      assert.equal(result.commands.length, 1);
      assert.match(result.commands[0] ?? '', /^::error /);
      assert.match(result.commands[0] ?? '', message);
      assert.equal(result.outputs.passed, 'false');
    }
  });
});

test('readCheckCommand explains what is wrong with the inputs', () => {
  const command = 'node server.js';
  const cases: [Partial<Record<InputName, string>>, RegExp][] = [
    [{ command, config: '.mcp.json' }, /Set either the input "command" or the input "config"/],
    [{ command, strict: 'yes' }, /The input "strict" needs true or false, not "yes"/],
    [{ command, require: 'both' }, /--require needs one of legacy, modern, dual-era/],
    [{ command, timeout: '5s' }, /--timeout needs a whole number of milliseconds/],
    [{ command, servers: 'one' }, /--server only works together with --config/],
    [{ command: 'node "server.js' }, /lacks a closing "/],
  ];
  for (const [inputs, message] of cases) {
    assert.throws(() => readCheckCommand((name) => inputs[name] ?? ''), { name: 'UsageError', message });
  }
});

test('splitCommand keeps quoted words together and leaves backslashes alone', () => {
  assert.deepEqual(splitCommand(''), []);
  assert.deepEqual(splitCommand('  uv run\n  my-server\t--flag '), ['uv', 'run', 'my-server', '--flag']);
  assert.deepEqual(splitCommand(`node "my server.js" '{"a": 1}' ""`), [
    'node',
    'my server.js',
    '{"a": 1}',
    '',
  ]);
  assert.deepEqual(splitCommand('C:\\tools\\server.exe --name="a b"'), [
    'C:\\tools\\server.exe',
    '--name=a b',
  ]);
});

test('workflowCommand escapes what would end the command or a property', () => {
  assert.equal(
    workflowCommand('error', '100%\r\n::x::', { title: 'a: b, 5%\n', file: undefined, line: 3 }),
    '::error title=a%3A b%2C 5%25%0A,line=3::100%25%0D%0A::x::\n',
  );
});

/** Follows the rules in ActionCommand.cs of actions/runner. */
function readLikeTheRunner(stdout: string): Pick<Result, 'commands' | 'log'> {
  const commands: string[] = [];
  const log: string[] = [];
  let resumeToken: string | undefined;
  for (const line of stdout.split('\n')) {
    const stop = /^\s*::stop-commands::(.+)$/.exec(line);
    if (resumeToken !== undefined) {
      if (line.trim() === `::${resumeToken}::`) resumeToken = undefined;
      else log.push(line);
    } else if (stop !== null) {
      resumeToken = stop[1];
    } else if (/^\s*::.+::|##\[/.test(line)) {
      commands.push(line);
    } else {
      log.push(line);
    }
  }
  return { commands, log: log.join('\n') };
}
