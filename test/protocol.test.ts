import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isModernVersion, parseLine } from '../src/protocol.ts';

test('parseLine recognises every kind of message', () => {
  assert.deepEqual(parseLine('{"jsonrpc":"2.0","id":1,"method":"ping"}'), {
    kind: 'request',
    id: 1,
    method: 'ping',
  });
  assert.deepEqual(parseLine('{"jsonrpc":"2.0","method":"a/b"}'), { kind: 'notification', method: 'a/b' });
  assert.deepEqual(parseLine('{"jsonrpc":"2.0","id":"x","result":{}}'), {
    kind: 'result',
    id: 'x',
    result: {},
  });
  assert.deepEqual(parseLine('{"jsonrpc":"2.0","id":2,"error":{"code":-1,"message":"no","data":[1]}}'), {
    kind: 'error',
    id: 2,
    error: { code: -1, message: 'no', data: [1] },
  });
});

test('parseLine accepts an error without an id, because the server may not know it', () => {
  for (const line of [
    '{"jsonrpc":"2.0","id":null,"error":{"code":-32700,"message":"Parse error"}}',
    '{"jsonrpc":"2.0","error":{"code":-32700,"message":"Parse error"}}',
  ]) {
    const message = parseLine(line);
    assert.ok(message.kind === 'error' && message.id === null);
  }
});

for (const [line, reason] of [
  ['', /empty line/],
  ['   ', /empty line/],
  ['Server started on stdio', /not JSON/],
  ['{"jsonrpc":"2.0"', /not JSON/],
  ['[{"jsonrpc":"2.0","method":"a"}]', /batch/],
  ['{"level":"info","msg":"ready"}', /not a JSON-RPC 2\.0 message/],
  ['{"jsonrpc":"1.0","method":"a"}', /not a JSON-RPC 2\.0 message/],
  ['null', /not a JSON-RPC 2\.0 message/],
  ['{"jsonrpc":"2.0","id":null,"method":"a"}', /id is neither/],
  ['{"jsonrpc":"2.0","id":null,"result":{}}', /without a usable id/],
  ['{"jsonrpc":"2.0","id":1,"result":{},"error":{"code":1,"message":""}}', /neither/],
  ['{"jsonrpc":"2.0","id":1,"error":"broken"}', /neither/],
  ['{"jsonrpc":"2.0","id":1,"error":{"code":"1","message":"x"}}', /neither/],
] as const) {
  test(`parseLine rejects ${line === '' ? 'nothing' : line}`, () => {
    const message = parseLine(line);
    assert.ok(message.kind === 'invalid');
    assert.match(message.reason, reason);
  });
}

test('isModernVersion compares revision dates and rejects anything else', () => {
  assert.equal(isModernVersion('2026-07-28'), true);
  assert.equal(isModernVersion('2027-01-01'), true);
  assert.equal(isModernVersion('2025-11-25'), false);
  assert.equal(isModernVersion('draft'), false);
  assert.equal(isModernVersion('9'), false);
});
