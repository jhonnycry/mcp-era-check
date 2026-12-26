// A scriptable stdio MCP server. The behaviour is a JSON object in argv[2]:
//   legacy        answer the initialize handshake (default true)
//   modern        serve 2026-07-28 requests (default false)
//   beforeInit    what happens to requests before initialize: "error" (default), "silent", "exit"
//   startDelayMs  block before reading stdin
//   probeDelayMs  answer the first server/discover late
//   version       protocol version to answer initialize with
//   banner        text written to stdout at startup
//   discover      fields merged into the server/discover result (null removes a field)
//   probeError    a JSON-RPC error to answer server/discover with
//   anyVersion    accept every protocol version
//   tools         tool names; modernTools overrides them for 2026-07-28
//   listError     answer tools/list with an error
//   ask           send this request to the client once it is connected
//   nullId        answer the first request with id null
//   needsProbe    reject modern requests that come before server/discover
//   ignoreEof     keep running after stdin is closed
//   exitAtStart   exit immediately with this code
import { createInterface } from 'node:readline';

const VERSION = '2026-07-28';
const options = {
  legacy: true,
  tools: ['echo', 'add'],
  beforeInit: 'error',
  ...JSON.parse(process.argv[2] ?? '{}'),
};
const send = (message) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
const fail = (id, code, message, data) => send({ id, error: { code, message, data } });

console.error(`pid ${process.pid}`);
if (options.exitAtStart !== undefined) {
  console.error('fake-server: missing API key');
  process.exit(options.exitAtStart);
}
if (options.banner !== undefined) process.stdout.write(`${options.banner}\n`);
if (options.ignoreEof) setInterval(() => undefined, 1000);

if (options.startDelayMs) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, options.startDelayMs);

let initialized = false;
let probed = false;

const unsupported = (id, requested) =>
  fail(id, -32022, 'Unsupported protocol version', { supported: [VERSION], requested });

const list = (names) => names.map((name) => ({ name, inputSchema: { type: 'object' } }));

function ask() {
  if (options.ask !== undefined) send({ id: 'from-server', method: options.ask });
}

function serveModern({ id, method, params }) {
  const version = params._meta['io.modelcontextprotocol/protocolVersion'];
  if (version !== VERSION && !options.anyVersion) return unsupported(id, version);
  const complete = { resultType: 'complete', ttlMs: 0, cacheScope: 'private' };
  if (method === 'server/discover') {
    if (options.probeError !== undefined) return send({ id, error: options.probeError });
    const result = {
      ...complete,
      supportedVersions: [VERSION],
      capabilities: { tools: {} },
      ...options.discover,
    };
    for (const key of Object.keys(result)) if (result[key] === null) delete result[key];
    probed = true;
    send({ id, result });
    return ask();
  }
  if (options.needsProbe && !probed) return fail(id, -32600, 'Call server/discover first');
  if (method === 'tools/list') {
    if (options.listError) return fail(id, -32603, 'Database unavailable');
    return send({ id, result: { ...complete, tools: list(options.modernTools ?? options.tools) } });
  }
  return fail(id, -32601, 'Method not found');
}

function serveLegacy({ id, method, params }) {
  if (method === 'initialize') {
    if (!options.legacy) return unsupported(id, params.protocolVersion);
    initialized = true;
    send({
      id,
      result: {
        protocolVersion: options.version ?? params.protocolVersion,
        capabilities: { tools: {} },
        serverInfo: { name: 'fake', version: '1.2.3' },
      },
    });
    return ask();
  }
  if (!initialized) {
    if (options.beforeInit === 'exit') {
      console.error(`expect initialize request, but received: ${method}`);
      process.exit(1);
    }
    if (options.beforeInit === 'silent') return;
    return fail(id, -32602, 'Received request before initialization was complete');
  }
  if (method === 'tools/list') {
    if (options.listError) return fail(id, -32603, 'Database unavailable');
    return send({ id, result: { tools: list(options.tools) } });
  }
  return fail(id, -32601, 'Method not found');
}

createInterface({ input: process.stdin }).on('line', (line) => {
  const message = JSON.parse(line);
  if (message.method === undefined) return void console.error(`answer from client: ${line}`);
  if (message.id === undefined) return;
  if (options.nullId) {
    options.nullId = false;
    fail(null, -32600, 'Invalid Request');
  }
  const isModern =
    options.modern && message.params?._meta?.['io.modelcontextprotocol/protocolVersion'] !== undefined;
  if (!isModern) return serveLegacy(message);
  if (message.method === 'server/discover' && options.probeDelayMs !== undefined && !probed) {
    probed = true;
    return void setTimeout(() => serveModern(message), options.probeDelayMs);
  }
  serveModern(message);
});
