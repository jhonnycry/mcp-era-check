// The simulated clients and the fake servers were both written for this project, so they could share
// a misunderstanding. These tests hold them against the official SDKs.
import assert from 'node:assert/strict';
import { suite, test } from 'node:test';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { checkServer } from '../src/check.ts';
import type { ServerCommand } from '../src/connection.ts';
import { fake, node, problems, SDK_V1, SDK_V2, shimmed } from './helpers.ts';

/**
 * The SDK probes on a second, disposable process, but only for its own transport class. With a
 * subclass it probes in place, like clients without such a workaround.
 */
class InPlaceTransport extends StdioClientTransport {}

async function connect(server: ServerCommand, Transport = InPlaceTransport): Promise<string[]> {
  const client = new Client({ name: 'test', version: '1.0.0' }, { versionNegotiation: { mode: 'auto' } });
  const transport = new Transport({
    command: server.command,
    args: [...(server.args ?? [])],
    stderr: 'ignore',
  });
  try {
    await client.connect(transport);
    return (await client.listTools()).tools.map(({ name }) => name);
  } finally {
    await client.close();
  }
}

suite('official SDKs', { concurrency: 4 }, () => {
  test('a server on SDK v1 is a clean legacy server', async () => {
    const report = await checkServer(node(SDK_V1));
    assert.equal(report.era, 'legacy');
    assert.deepEqual(problems(report), []);
  });

  test('a server on SDK v2 is a clean dual-era server', async () => {
    const report = await checkServer(node(SDK_V2));
    assert.equal(report.era, 'dual-era');
    assert.deepEqual(problems(report), []);
  });

  test('a server on SDK v2 that rejects old clients is a clean modern server', async () => {
    const report = await checkServer(node(SDK_V2, 'reject'));
    assert.equal(report.era, 'modern');
    assert.deepEqual(problems(report), []);
  });

  test('the SDK client connects where the check says so', async () => {
    assert.deepEqual(await connect(fake({})), ['echo', 'add']);
    assert.deepEqual(await connect(fake({ modern: true })), ['echo', 'add']);
    assert.deepEqual(await connect(fake({ modern: true, legacy: false })), ['echo', 'add']);
  });

  test('the SDK client fails where the check says so, and the shim fixes it', async () => {
    const server = fake({ beforeInit: 'exit' });
    await assert.rejects(connect(server), /connection closed during the server\/discover probe/);
    assert.deepEqual(await connect(shimmed(server)), ['echo', 'add']);
  });
});
