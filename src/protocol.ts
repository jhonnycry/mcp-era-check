/** Protocol facts this tool relies on, and nothing else. */

/** The newest revision that has no `initialize` handshake and that this tool speaks. */
export const MODERN_VERSION = '2026-07-28';

/** The last revision that opens with an `initialize` handshake. */
export const LEGACY_VERSION = '2025-11-25';

/** JSON-RPC error code of `UnsupportedProtocolVersionError`. */
export const UNSUPPORTED_PROTOCOL_VERSION = -32022;

export const METHOD_NOT_FOUND = -32601;

const SPEC = 'https://modelcontextprotocol.io/specification/2026-07-28';

export const SPEC_LINKS = {
  stdio: `${SPEC}/basic/transports/stdio`,
  fallback: `${SPEC}/basic/transports/stdio#backward-compatibility`,
  shutdown: `${SPEC}/basic/transports/stdio#shutdown`,
  receiving: `${SPEC}/basic/transports/stdio#receiving-messages`,
  versioning: `${SPEC}/basic/versioning#protocol-version-negotiation`,
  matrix: `${SPEC}/basic/versioning#compatibility-matrix`,
  discover: `${SPEC}/server/discover`,
} as const;

export type JsonObject = Record<string, unknown>;
export type RequestId = string | number;

export interface RpcError {
  code: number;
  message: string;
  data?: unknown;
}

export type ParsedLine =
  | { kind: 'request'; id: RequestId; method: string }
  | { kind: 'notification'; method: string }
  | { kind: 'result'; id: RequestId; result: JsonObject }
  | { kind: 'error'; id: RequestId | null; error: RpcError }
  | { kind: 'invalid'; reason: string };

export function isObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isRequestId(value: unknown): value is RequestId {
  return typeof value === 'string' || typeof value === 'number';
}

export function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

/** Revisions are dates, so they sort as strings. Anything else is not a revision. */
export function isModernVersion(version: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(version) && version >= MODERN_VERSION;
}

/** Classifies one line of the stdio transport. Never throws. */
export function parseLine(line: string): ParsedLine {
  if (line.trim() === '') return { kind: 'invalid', reason: 'an empty line' };

  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    return { kind: 'invalid', reason: 'not JSON' };
  }

  if (Array.isArray(value)) return { kind: 'invalid', reason: 'a JSON-RPC batch' };
  if (!isObject(value) || value.jsonrpc !== '2.0') {
    return { kind: 'invalid', reason: 'JSON, but not a JSON-RPC 2.0 message' };
  }

  const { id, method, result, error } = value;
  if (typeof method === 'string') {
    if (id === undefined) return { kind: 'notification', method };
    if (isRequestId(id)) return { kind: 'request', id, method };
    return { kind: 'invalid', reason: 'a request whose id is neither a string nor a number' };
  }
  if (isObject(result) && error === undefined) {
    if (isRequestId(id)) return { kind: 'result', id, result };
    return { kind: 'invalid', reason: 'a result without a usable id' };
  }
  if (isObject(error) && result === undefined) {
    const { code, message, data } = error;
    if (typeof code === 'number' && typeof message === 'string') {
      return { kind: 'error', id: isRequestId(id) ? id : null, error: { code, message, data } };
    }
  }
  return { kind: 'invalid', reason: 'JSON-RPC 2.0, but neither a request, notification nor response' };
}
