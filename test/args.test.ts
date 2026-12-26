import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseArguments, UsageError } from '../src/args.ts';

const server = { command: 'node', args: ['server.js', '--port', '1'] };

test('takes everything after -- as the server command', () => {
  for (const argv of [
    ['--', 'node', 'server.js', '--port', '1'],
    ['check', '--', 'node', 'server.js', '--port', '1'],
    ['node', 'server.js', '--port', '1'],
  ]) {
    const command = parseArguments(argv);
    assert.ok(command.mode === 'check');
    assert.deepEqual(command.target, { server });
  }
});

test('keeps options of the server away from its own', () => {
  const command = parseArguments(['--json', 'node', 'server.js', '--strict', '--', '--help']);
  assert.ok(command.mode === 'check');
  assert.equal(command.json, true);
  assert.equal(command.strict, false);
  assert.deepEqual(command.target, {
    server: { command: 'node', args: ['server.js', '--strict', '--', '--help'] },
  });
});

test('reads options in both notations', () => {
  const command = parseArguments([
    '--timeout',
    '9',
    '--probe-timeout=8',
    '--require=dual-era',
    '--strict',
    '--trace',
    'x',
  ]);
  assert.ok(command.mode === 'check');
  assert.deepEqual(command.options, { timeoutMs: 9, probeTimeoutMs: 8, require: 'dual-era' });
  assert.deepEqual([command.strict, command.trace, command.json], [true, true, false]);
});

test('reads a config with selected servers', () => {
  const command = parseArguments(['--config', '.mcp.json', '--server', 'a', '--server=b']);
  assert.ok(command.mode === 'check');
  assert.deepEqual(command.target, { config: '.mcp.json', only: ['a', 'b'] });
});

test('reads shim, help and version', () => {
  assert.deepEqual(parseArguments(['shim', '--', 'node', 'server.js', '--port', '1']), {
    mode: 'shim',
    server,
  });
  assert.deepEqual(parseArguments(['shim', 'node', 'server.js', '--port', '1']), { mode: 'shim', server });
  assert.deepEqual(parseArguments(['--help']), { mode: 'help' });
  assert.deepEqual(parseArguments(['-v']), { mode: 'version' });
});

for (const [argv, message] of [
  [[], /Which server/],
  [['--'], /Which server/],
  [['shim'], /Which server/],
  [['shim', '--json', 'x'], /shim takes no options: --json/],
  [['--jsno', '--', 'x'], /Unknown option: --jsno/],
  [['--json=yes', 'x'], /--json takes no value/],
  [['--timeout', 'soon', 'x'], /whole number of milliseconds, not "soon"/],
  [['--timeout', '0', 'x'], /whole number/],
  [['--timeout', '1e12', 'x'], /whole number/],
  [['--timeout'], /--timeout needs a value/],
  [['--timeout', '--', 'x'], /--timeout needs a value/],
  [['--require', 'both', 'x'], /legacy, modern, dual-era, not "both"/],
  [['--config', 'a.json', '--', 'x'], /not both/],
  [['--server', 'a', '--', 'x'], /only works together with --config/],
] as const) {
  test(`rejects ${argv.length === 0 ? 'an empty command line' : argv.join(' ')}`, () => {
    assert.throws(
      () => parseArguments(argv),
      (error) => error instanceof UsageError && message.test(error.message),
    );
  });
}
