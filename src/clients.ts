import type { Connection, Reply } from './connection.ts';
import { finding, type Finding } from './findings.ts';
import {
  isModernVersion,
  isObject,
  isStringArray,
  LEGACY_VERSION,
  MODERN_VERSION,
  UNSUPPORTED_PROTOCOL_VERSION,
  type JsonObject,
  type RpcError,
} from './protocol.ts';
import { VERSION } from './version.ts';

const CLIENT_INFO = { name: 'mcp-era-check', version: VERSION };

/** No such revision exists, so every modern server has to reject it. */
const FUTURE_VERSION = '2099-01-01';

/**
 * The ways a client can open a stdio connection today:
 * - `handshake`: only knows `initialize`.
 * - `dual-era`: probes with `server/discover`, then falls back to `initialize`.
 * - `per-request`: never probes and never shakes hands, just sends requests with `_meta`.
 * - `future`: like `dual-era`, but prefers a revision the server cannot know yet.
 */
export type ClientKind = 'handshake' | 'dual-era' | 'per-request' | 'future';

export interface ClientResult {
  client: ClientKind;
  /**
   * - `unsupported`: the server does not claim to serve this kind of client.
   * - `skipped`: there was nothing to try it with.
   */
  status: 'connected' | 'failed' | 'unsupported' | 'skipped';
  via?: 'initialize' | 'server/discover' | 'inline request';
  protocolVersion?: string;
  server?: string;
  /** Names of the listed tools. Missing if the server advertises no tools. */
  tools?: string[];
  /** From the first message until the connection was usable. */
  connectMs?: number;
  /** Why the client is not connected. */
  reason?: string;
}

export interface Timeouts {
  /** Longest wait for an ordinary answer. */
  timeoutMs: number;
  /** Longest wait for the `server/discover` probe. */
  probeTimeoutMs: number;
}

/** What one simulated client saw, before it is turned into a report. */
export interface Session {
  result: ClientResult;
  findings: Finding[];
  /** From the server/discover result, if there was one. */
  capabilities?: JsonObject;
  /** The outcome depends on a server/discover answer that did not come in time. */
  probeTimedOut?: true;
}

export type Client = (connection: Connection, timeouts: Timeouts) => Promise<Session>;

/** Features with a list method, which makes a harmless first request. */
export const LISTABLE_FEATURES = ['tools', 'resources', 'prompts'] as const;
export type ListableFeature = (typeof LISTABLE_FEATURES)[number];

export function describeReply(reply: Reply): string {
  switch (reply.kind) {
    case 'result':
      return 'answered';
    case 'error':
      return `answered with error ${reply.error.code} (${reply.error.message})`;
    case 'timeout':
      return `did not answer within ${reply.elapsedMs} ms`;
    case 'exit':
      return `exited with ${reply.signal ?? `code ${reply.code}`}`;
  }
}

function meta(protocolVersion: string): JsonObject {
  return {
    _meta: {
      'io.modelcontextprotocol/protocolVersion': protocolVersion,
      'io.modelcontextprotocol/clientInfo': CLIENT_INFO,
      'io.modelcontextprotocol/clientCapabilities': {},
    },
  };
}

function describeServer(info: unknown): string | undefined {
  if (!isObject(info) || typeof info.name !== 'string') return undefined;
  return typeof info.version === 'string' ? `${info.name} ${info.version}` : info.name;
}

function supportedVersions(error: RpcError): string[] | undefined {
  const supported = isObject(error.data) ? error.data.supported : undefined;
  return isStringArray(supported) ? supported : undefined;
}

/** Lists tools if the server advertises them. Only the first page: this checks the connection, not the catalog. */
async function listTools(
  connection: Connection,
  capabilities: JsonObject,
  params: JsonObject,
  timeouts: Timeouts,
): Promise<{ tools?: string[]; findings: Finding[] }> {
  if (!isObject(capabilities.tools)) return { findings: [] };
  const { reply } = await connection.request('tools/list', params, timeouts.timeoutMs);
  if (reply.kind !== 'result') {
    return { findings: [finding('list-failed', `tools/list: the server ${describeReply(reply)}.`)] };
  }
  const tools = namesOf(reply.result.tools);
  if (tools === undefined) {
    return { findings: [finding('list-failed', 'The tools/list result has no tools array.')] };
  }
  return { tools, findings: [] };
}

function namesOf(items: unknown): string[] | undefined {
  if (!Array.isArray(items)) return undefined;
  return items.flatMap((item: unknown) =>
    isObject(item) && typeof item.name === 'string' ? [item.name] : [],
  );
}

interface Handshake {
  connected: boolean;
  reply: Reply;
  findings: Finding[];
  details: Pick<ClientResult, 'protocolVersion' | 'server' | 'tools' | 'connectMs' | 'reason'>;
}

async function shakeHands(connection: Connection, timeouts: Timeouts): Promise<Handshake> {
  connection.answersServerRequests = true;
  const params = { protocolVersion: LEGACY_VERSION, capabilities: {}, clientInfo: CLIENT_INFO };
  const { reply } = await connection.request('initialize', params, timeouts.timeoutMs);
  if (reply.kind !== 'result') {
    return {
      connected: false,
      reply,
      findings: [],
      details: { reason: `initialize: the server ${describeReply(reply)}` },
    };
  }

  const { protocolVersion, capabilities, serverInfo } = reply.result;
  if (typeof protocolVersion !== 'string' || !isObject(capabilities)) {
    const reason = 'the initialize result lacks protocolVersion or capabilities';
    return { connected: false, reply, findings: [], details: { reason } };
  }

  connection.notify('notifications/initialized');
  const { tools, findings } = await listTools(connection, capabilities, {}, timeouts);
  return {
    connected: true,
    reply,
    findings,
    details: { protocolVersion, server: describeServer(serverInfo), tools, connectMs: reply.elapsedMs },
  };
}

export async function handshakeClient(connection: Connection, timeouts: Timeouts): Promise<Session> {
  const { connected, findings, details } = await shakeHands(connection, timeouts);
  return {
    result: {
      client: 'handshake',
      status: connected ? 'connected' : 'failed',
      via: connected ? 'initialize' : undefined,
      ...details,
    },
    findings,
  };
}

/**
 * Follows the fallback rules of the stdio transport the way the official SDK clients do:
 * modern evidence keeps the client modern, everything else leads to `initialize` on the same process.
 */
export async function dualEraClient(connection: Connection, timeouts: Timeouts): Promise<Session> {
  const probe = await connection.request('server/discover', meta(MODERN_VERSION), timeouts.probeTimeoutMs);
  const { reply } = probe;

  switch (reply.kind) {
    case 'exit':
      return {
        result: {
          client: 'dual-era',
          status: 'failed',
          reason: `the server ${describeReply(reply)} on server/discover`,
        },
        findings: [
          finding(
            'exits-on-probe',
            `The server ${describeReply(reply)} instead of answering. A client that probes on its only server process cannot fall back to initialize any more.`,
          ),
        ],
      };

    case 'result':
      return useDiscoverResult(connection, reply.result, reply.elapsedMs, timeouts);

    case 'error': {
      if (reply.error.code !== UNSUPPORTED_PROTOCOL_VERSION) return fallBack(connection, timeouts, []);
      const supported = supportedVersions(reply.error);
      if (supported === undefined) {
        const detail =
          'The server answers server/discover with error -32022 but without a data.supported list.';
        return fallBack(connection, timeouts, [finding('version-error-unusable', detail)]);
      }
      if (supported.includes(MODERN_VERSION)) {
        const detail = `The server rejects ${MODERN_VERSION} and lists it as supported in the same answer.`;
        return {
          result: { client: 'dual-era', status: 'failed', reason: `the server rejects ${MODERN_VERSION}` },
          findings: [finding('contradictory-versions', detail)],
        };
      }
      if (supported.some(isModernVersion)) return onlyNewerVersions(supported, reply.elapsedMs);
      return fallBack(connection, timeouts, []);
    }

    case 'timeout':
      return { ...(await fallBackAfterSilence(connection, probe.id, timeouts)), probeTimedOut: true };
  }
}

async function useDiscoverResult(
  connection: Connection,
  discovered: JsonObject,
  connectMs: number,
  timeouts: Timeouts,
): Promise<Session> {
  const { supportedVersions: versions, capabilities } = discovered;
  if (!isStringArray(versions) || !isObject(capabilities)) {
    const detail = 'supportedVersions is not an array of strings, or capabilities is not an object.';
    return fallBack(connection, timeouts, [finding('discover-invalid', detail)]);
  }
  if (!versions.some(isModernVersion)) return fallBack(connection, timeouts, []);
  if (!versions.includes(MODERN_VERSION)) return onlyNewerVersions(versions, connectMs);

  const findings: Finding[] = [];
  const missing = ['resultType', 'ttlMs', 'cacheScope'].filter((field) => discovered[field] === undefined);
  if (missing.length > 0) findings.push(finding('discover-incomplete', `Missing: ${missing.join(', ')}.`));

  const listed = await listTools(connection, capabilities, meta(MODERN_VERSION), timeouts);
  findings.push(...listed.findings);

  const serverInfo = isObject(discovered._meta)
    ? discovered._meta['io.modelcontextprotocol/serverInfo']
    : undefined;
  return {
    result: {
      client: 'dual-era',
      status: 'connected',
      via: 'server/discover',
      protocolVersion: MODERN_VERSION,
      server: describeServer(serverInfo),
      tools: listed.tools,
      connectMs,
    },
    findings,
    capabilities,
  };
}

function onlyNewerVersions(versions: string[], connectMs: number): Session {
  return {
    result: { client: 'dual-era', status: 'connected', via: 'server/discover', connectMs },
    findings: [
      finding(
        'newer-versions-only',
        `The server offers ${versions.join(', ')}. This tool speaks ${MODERN_VERSION}.`,
      ),
    ],
  };
}

async function fallBack(connection: Connection, timeouts: Timeouts, findings: Finding[]): Promise<Session> {
  const handshake = await shakeHands(connection, timeouts);
  const result: ClientResult = {
    client: 'dual-era',
    status: handshake.connected ? 'connected' : 'failed',
    via: handshake.connected ? 'initialize' : undefined,
    ...handshake.details,
  };
  if (!handshake.connected) {
    const detail = `The server rejected the probe as expected, but then ${handshake.details.reason ?? 'initialize failed'}.`;
    findings.push(finding('fallback-fails', detail));
  }
  return { result, findings: [...findings, ...handshake.findings] };
}

async function fallBackAfterSilence(
  connection: Connection,
  probeId: number,
  timeouts: Timeouts,
): Promise<Session> {
  const waited = `${timeouts.probeTimeoutMs} ms`;
  const handshake = await shakeHands(connection, timeouts);
  const late = connection.lateAnswer(probeId);

  if (handshake.connected) {
    const observed = late
      ? `The answer took ${late.elapsedMs} ms, and the client only waited ${waited}. Start reading stdin before doing slow startup work.`
      : `No answer within ${waited}. Clients waste their whole probe timeout on every connection, which can be a minute.`;
    return {
      result: { client: 'dual-era', status: 'connected', via: 'initialize', ...handshake.details },
      findings: [finding('silent-on-probe', observed), ...handshake.findings],
    };
  }

  // The probe may have settled the era after all. Forgiving clients notice and ask again.
  const settledModern =
    late?.kind === 'result' ||
    (handshake.reply.kind === 'error' && handshake.reply.error.code === UNSUPPORTED_PROTOCOL_VERSION);
  if (settledModern) {
    const again = await connection.request('server/discover', meta(MODERN_VERSION), timeouts.timeoutMs);
    if (again.reply.kind === 'result') {
      const session = await useDiscoverResult(
        connection,
        again.reply.result,
        again.reply.elapsedMs,
        timeouts,
      );
      const firstAnswer = connection.lateAnswer(probeId);
      const took = firstAnswer
        ? `The answer took ${firstAnswer.elapsedMs} ms.`
        : `No answer within ${waited}.`;
      const detail = `${took} By then the client has sent initialize, which this server rejects. Only clients that probe a second time still connect.`;
      return { ...session, findings: [finding('slow-discover', detail), ...session.findings] };
    }
  }

  const reason = handshake.details.reason ?? 'initialize failed';
  return {
    result: { client: 'dual-era', status: 'failed', reason },
    findings: [finding('fallback-fails', `The probe got no answer within ${waited}, and then ${reason}.`)],
  };
}

/** Opens with an ordinary request. Modern servers have to serve it without any server/discover before it. */
export function perRequestClient(feature: ListableFeature): Client {
  return async (connection, timeouts) => {
    const method = `${feature}/list`;
    const { reply } = await connection.request(method, meta(MODERN_VERSION), timeouts.timeoutMs);
    const names = reply.kind === 'result' ? namesOf(reply.result[feature]) : undefined;
    if (names === undefined) {
      const what = reply.kind === 'result' ? `returned no ${feature} array` : describeReply(reply);
      return {
        result: {
          client: 'per-request',
          status: 'failed',
          reason: `${method} as first message: the server ${what}`,
        },
        findings: [
          finding('inline-request-fails', `${method} as the very first message: the server ${what}.`),
        ],
      };
    }
    return {
      result: {
        client: 'per-request',
        status: 'connected',
        via: 'inline request',
        protocolVersion: MODERN_VERSION,
        tools: feature === 'tools' ? names : undefined,
        connectMs: reply.elapsedMs,
      },
      findings: [],
    };
  };
}

/**
 * Opens with a revision that does not exist yet, as clients will once the next one is out.
 * The server has to name the revisions it supports, and the client then picks one of those.
 */
export async function futureClient(connection: Connection, timeouts: Timeouts): Promise<Session> {
  const probe = await connection.request('server/discover', meta(FUTURE_VERSION), timeouts.timeoutMs);
  const asked = `Asked for the future version ${FUTURE_VERSION}, the server`;
  const { reply } = probe;

  if (reply.kind === 'result' && isStringArray(reply.result.supportedVersions)) {
    const detail = `${asked} accepted it instead of answering with error ${UNSUPPORTED_PROTOCOL_VERSION}.`;
    return futureConnected(reply.elapsedMs, [finding('version-error-unusable', detail)]);
  }

  if (reply.kind === 'error' && supportedVersions(reply.error)?.includes(MODERN_VERSION) === true) {
    const retry = await connection.request('server/discover', meta(MODERN_VERSION), timeouts.timeoutMs);
    if (retry.reply.kind === 'result') return futureConnected(reply.elapsedMs + retry.reply.elapsedMs, []);
    const reason = `after a retry with ${MODERN_VERSION} the server ${describeReply(retry.reply)}`;
    return futureFailed(reason, `${asked} offered ${MODERN_VERSION}, but ${reason}.`);
  }

  // Without a usable list the client has to take the server for a handshake-era one.
  if (reply.kind !== 'exit') {
    const { connected, details } = await shakeHands(connection, timeouts);
    if (connected) {
      const detail = `${asked} ${describeReply(reply)}. Newer clients will fall back to initialize.`;
      return {
        result: { client: 'future', status: 'connected', via: 'initialize', ...details },
        findings: [finding('version-error-unusable', detail)],
      };
    }
  }
  return futureFailed(`the server ${describeReply(reply)}`, `${asked} ${describeReply(reply)}.`);
}

function futureConnected(connectMs: number, findings: Finding[]): Session {
  const result = { protocolVersion: MODERN_VERSION, via: 'server/discover', connectMs } as const;
  return { result: { client: 'future', status: 'connected', ...result }, findings };
}

function futureFailed(reason: string, detail: string): Session {
  return {
    result: { client: 'future', status: 'failed', reason },
    findings: [finding('future-client-fails', detail)],
  };
}
