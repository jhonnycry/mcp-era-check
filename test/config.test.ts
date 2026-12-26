import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ConfigError, loadConfig, parseConfig } from '../src/config.ts';

const parse = (config: unknown, environment: Record<string, string> = {}) =>
  parseConfig(typeof config === 'string' ? config : JSON.stringify(config), 'test.json', environment);

test('reads mcpServers and servers', () => {
  const entry = { command: 'node', args: ['a.js'], env: { A: '1' }, cwd: '/srv' };
  const expected = [{ name: 'a', server: { command: 'node', args: ['a.js'], env: { A: '1' }, cwd: '/srv' } }];
  assert.deepEqual(parse({ mcpServers: { a: entry } }), expected);
  assert.deepEqual(parse({ servers: { a: entry } }), expected);
});

test('allows comments and trailing commas but leaves strings alone', () => {
  const text = `\uFEFF{
    // line comment
    "servers": { /* block
      comment */
      "a": { "command": "x", "args": ["https://example.com/*", "a\\",}//b", ",]",], },
    },
  }`;
  assert.deepEqual(parse(text), [
    {
      name: 'a',
      server: { command: 'x', args: ['https://example.com/*', 'a",}//b', ',]'], env: {}, cwd: undefined },
    },
  ]);
});

test('expands variables', () => {
  const [item] = parse(
    {
      mcpServers: {
        a: { command: '${BIN}', args: ['${env:X}/${X}', '${NOPE:-fallback}', '$X'], env: { K: '${X}' } },
      },
    },
    { BIN: 'node', X: 'x' },
  );
  assert.ok(item !== undefined && 'server' in item);
  assert.deepEqual(item.server, {
    command: 'node',
    args: ['x/x', 'fallback', '$X'],
    env: { K: 'x' },
    cwd: undefined,
  });
});

test('skips servers that cannot be started, and says why', () => {
  const config = {
    remote: { type: 'http', url: 'https://example.com/mcp' },
    empty: {},
    text: 'node',
    args: { command: 'x', args: 'a b' },
    env: { command: 'x', env: { PORT: 1 } },
    secret: { command: 'x', env: { KEY: '${API_KEY}', OTHER: '${input:token}' } },
  };
  assert.deepEqual(parse({ mcpServers: config }), [
    { name: 'remote', skipped: 'it is a remote server, not a stdio server' },
    { name: 'empty', skipped: 'it has no command' },
    { name: 'text', skipped: 'its entry is not an object' },
    { name: 'args', skipped: 'its args are not an array of strings' },
    { name: 'env', skipped: 'its env is not an object of strings' },
    { name: 'secret', skipped: 'it needs a value for ${API_KEY}, ${input:token}' },
  ]);
});

test('explains what is wrong with a file', () => {
  assert.throws(
    () => parse('{'),
    (error) => error instanceof ConfigError && error.message.includes('test.json is not valid JSON'),
  );
  assert.throws(() => parse({}), /neither an "mcpServers" nor a "servers" object/);
  assert.throws(() => parse('[]'), /neither/);
  assert.throws(() => loadConfig('does-not-exist.json'), /Cannot read does-not-exist\.json/);
});
