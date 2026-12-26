// A server on the official TypeScript SDK v2. Pass "reject" to serve 2026-07-28 only.
import { McpServer } from '@modelcontextprotocol/server';
import { serveStdio } from '@modelcontextprotocol/server/stdio';

serveStdio(
  () => {
    const server = new McpServer({ name: 'sdk-v2', version: '2.0.0' });
    server.registerTool('echo', { description: 'Echo' }, () => ({ content: [{ type: 'text', text: 'hi' }] }));
    return server;
  },
  { legacy: process.argv[2] === 'reject' ? 'reject' : 'serve' },
);
