import assert from 'node:assert/strict';
import { suite, test } from 'node:test';
import { checkServer } from '../src/check.ts';
import { StartError } from '../src/connection.ts';
import { check, problems, statuses } from './helpers.ts';

// Every test starts its own processes and shares nothing, so they can run side by side.
suite('checkServer', { concurrency: 4 }, () => {
  test('a well-behaved legacy server passes', async () => {
    const report = await check({});
    assert.equal(report.era, 'legacy');
    assert.equal(report.ok, true);
    assert.deepEqual(statuses(report), {
      handshake: 'connected',
      'dual-era': 'connected',
      'per-request': 'unsupported',
    });
    assert.deepEqual(problems(report), []);
    const [old, dual] = report.clients;
    assert.equal(old?.server, 'fake 1.2.3');
    assert.deepEqual(old.tools, ['echo', 'add']);
    assert.equal(dual?.via, 'initialize');
    assert.equal(report.stderr, undefined);
  });

  test('a well-behaved dual-era server passes with every client', async () => {
    const report = await check({ modern: true });
    assert.equal(report.era, 'dual-era');
    assert.deepEqual(new Set(Object.values(statuses(report))), new Set(['connected']));
    assert.equal(report.clients.length, 4);
    assert.deepEqual(report.findings, []);
  });

  test('a well-behaved modern server passes, old clients are just not served', async () => {
    const report = await check({ modern: true, legacy: false });
    assert.equal(report.era, 'modern');
    assert.equal(report.ok, true);
    assert.equal(statuses(report).handshake, 'unsupported');
    assert.deepEqual(problems(report), []);
  });

  test('finds a server that exits on the probe', async () => {
    const report = await check({ beforeInit: 'exit' });
    assert.equal(report.era, 'legacy');
    assert.equal(report.ok, false);
    assert.deepEqual(problems(report), ['exits-on-probe']);
    assert.equal(statuses(report)['dual-era'], 'failed');
    assert.match(report.findings[0]?.detail ?? '', /exited with code 1/);
    assert.match(report.stderr ?? '', /expect initialize request, but received: server\/discover/);
  });

  test('finds a server that never answers the probe', async () => {
    const report = await check({ beforeInit: 'silent' }, { probeTimeoutMs: 300 });
    assert.equal(report.ok, true);
    assert.deepEqual(problems(report), ['silent-on-probe']);
    assert.match(report.findings[0]?.detail ?? '', /No answer within 300 ms/);
    assert.equal(statuses(report)['dual-era'], 'connected');
  });

  test('tells a late answer from no answer', async () => {
    const report = await check({ startDelayMs: 1500 }, { probeTimeoutMs: 300 });
    assert.deepEqual(problems(report), ['silent-on-probe']);
    assert.match(report.findings[0]?.detail ?? '', /The answer took \d{4,} ms/);
  });

  test('finds a modern server that is slower than the probe timeout', async () => {
    const report = await check({ modern: true, legacy: false, probeDelayMs: 3000 }, { probeTimeoutMs: 1000 });
    assert.equal(report.era, 'modern');
    assert.deepEqual(problems(report), ['slow-discover']);
  });

  test('falls back to initialize if discover offers handshake versions only', async () => {
    const report = await check({ modern: true, discover: { supportedVersions: ['2025-11-25'] } });
    assert.equal(report.era, 'legacy');
    assert.equal(statuses(report)['dual-era'], 'connected');
    assert.deepEqual(problems(report), []);
  });

  test('finds an unusable discover result', async () => {
    const report = await check({ modern: true, discover: { supportedVersions: '2026-07-28' } });
    assert.deepEqual(problems(report), ['discover-invalid']);
    assert.equal(report.ok, false);
  });

  test('finds missing fields in the discover result', async () => {
    const report = await check({ modern: true, discover: { ttlMs: null, cacheScope: null } });
    assert.deepEqual(problems(report), ['discover-incomplete']);
    assert.match(report.findings[0]?.detail ?? '', /ttlMs, cacheScope/);
  });

  test('does not judge a server that only offers newer revisions', async () => {
    const report = await check({ modern: true, discover: { supportedVersions: ['2099-01-01'] } });
    assert.equal(report.ok, true);
    assert.ok(report.findings.some(({ id }) => id === 'newer-versions-only'));
    assert.equal(statuses(report)['per-request'], 'skipped');
  });

  test('finds a version error that contradicts itself', async () => {
    const data = { supported: ['2026-07-28'], requested: '2026-07-28' };
    const report = await check({ modern: true, probeError: { code: -32022, message: 'no', data } });
    assert.ok(problems(report).includes('contradictory-versions'));
    assert.equal(report.ok, false);
  });

  test('finds a version error without a list', async () => {
    const report = await check({ modern: true, probeError: { code: -32022, message: 'no' } });
    assert.deepEqual(problems(report), ['version-error-unusable']);
    assert.equal(statuses(report)['dual-era'], 'connected');
  });

  test('finds a server that accepts any version', async () => {
    const report = await check({ modern: true, anyVersion: true });
    assert.deepEqual(problems(report), ['version-error-unusable']);
    assert.equal(statuses(report).future, 'connected');
  });

  test('finds a server that insists on server/discover', async () => {
    const report = await check({ modern: true, needsProbe: true });
    assert.deepEqual(problems(report), ['inline-request-fails']);
    assert.equal(statuses(report)['per-request'], 'failed');
  });

  test('finds a failing tools/list', async () => {
    const report = await check({ listError: true });
    assert.deepEqual(problems(report), ['list-failed']);
    assert.match(report.findings[0]?.detail ?? '', /-32603 \(Database unavailable\)/);
  });

  test('finds tools that only one era can see', async () => {
    const report = await check({ modern: true, tools: ['a', 'b'], modernTools: ['b', 'c'] });
    assert.deepEqual(problems(report), []);
    assert.equal(report.findings[0]?.id, 'tools-differ');
    assert.equal(report.findings[0].detail, 'Listed only with initialize: a; only with 2026-07-28: c.');
  });

  test('finds stray output on stdout once, although every client sees it', async () => {
    const report = await check({ banner: 'Server ready!' });
    assert.deepEqual(problems(report), ['stray-stdout']);
    assert.equal(report.findings[0]?.detail, 'Seen on stdout: "Server ready!" (not JSON).');
    assert.equal(report.ok, false);
  });

  test('finds server requests in the modern era only', async () => {
    const modern = await check({ modern: true, legacy: false, ask: 'roots/list' });
    assert.deepEqual(problems(modern), ['server-request-in-modern-era']);
    const legacy = await check({ ask: 'ping' });
    assert.deepEqual(problems(legacy), []);
    const answers = legacy.traces[0]?.entries
      .filter(({ direction }) => direction === 'stderr')
      .map(({ text }) => text);
    assert.match(answers?.join('\n') ?? '', /answer from client: .*"id":"from-server","result":\{\}/);
  });

  test('finds answers without a matching request', async () => {
    const report = await check({ nullId: true });
    assert.deepEqual(problems(report), ['unmatched-answer']);
  });

  test('stops a server that ignores the end of stdin', async () => {
    const report = await check({ ignoreEof: true }, { shutdownTimeoutMs: 300 });
    assert.deepEqual(problems(report), ['ignores-stdin-eof']);
    const pids = JSON.stringify(report.traces).matchAll(/pid (\d+)/g);
    for (const [, pid] of pids) {
      assert.throws(() => process.kill(Number(pid), 0), { code: 'ESRCH' }, `process ${pid} is still running`);
    }
  });

  test('reports a broken server once instead of blaming the probe', async () => {
    const report = await check({ exitAtStart: 3 });
    assert.equal(report.era, 'none');
    assert.deepEqual(problems(report), ['no-client-connects']);
    assert.match(report.findings[0]?.detail ?? '', /exited with code 3/);
    assert.match(report.stderr ?? '', /missing API key/);
  });

  test('gives up on a server that says nothing at all', async () => {
    const report = await check(
      { startDelayMs: 60_000 },
      { timeoutMs: 400, probeTimeoutMs: 200, shutdownTimeoutMs: 200 },
    );
    assert.equal(report.era, 'none');
    assert.ok(problems(report).includes('no-client-connects'));
  });

  test('--require fails only if the era is missing', async () => {
    const [missing, legacy, both] = await Promise.all([
      check({}, { require: 'dual-era' }),
      check({}, { require: 'legacy' }),
      check({ modern: true }, { require: 'modern' }),
    ]);
    assert.deepEqual(problems(missing), ['required-era-missing']);
    assert.equal(missing.ok, false);
    assert.equal(legacy.ok, true);
    assert.equal(both.ok, true);
  });

  test('throws StartError if there is no such command', async () => {
    await assert.rejects(checkServer({ command: 'mcp-era-check-no-such-command' }), StartError);
  });
});
