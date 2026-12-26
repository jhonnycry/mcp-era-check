import { SPEC_LINKS } from './protocol.ts';

/**
 * - `error`: a client that should be able to connect cannot, or the message stream is corrupt.
 * - `warning`: it works, but slowly, or only with forgiving clients.
 * - `info`: worth knowing, nothing to fix today.
 */
export type Severity = 'error' | 'warning' | 'info';

interface FindingType {
  severity: Severity;
  title: string;
  fix?: string;
  spec?: string;
}

const ANSWER_THE_PROBE =
  'Upgrade to an SDK release that implements server/discover, or answer any request that comes before initialize with a JSON-RPC error such as -32601 and keep running. For a server you cannot change, put "mcp-era-check shim --" in front of its command.';

const FINDING_TYPES = {
  'no-client-connects': {
    severity: 'error',
    title: 'No client can connect',
    fix: 'Run the command by hand and check that it starts without extra arguments, environment variables or a login.',
  },
  'exits-on-probe': {
    severity: 'error',
    title: 'The server exits when a client opens with server/discover',
    fix: ANSWER_THE_PROBE,
    spec: SPEC_LINKS.fallback,
  },
  'fallback-fails': {
    severity: 'error',
    title: 'initialize no longer works after a server/discover probe',
    fix: ANSWER_THE_PROBE,
    spec: SPEC_LINKS.fallback,
  },
  'silent-on-probe': {
    severity: 'warning',
    title: 'The server leaves server/discover unanswered while the client waits',
    fix: ANSWER_THE_PROBE,
    spec: SPEC_LINKS.fallback,
  },
  'slow-discover': {
    severity: 'warning',
    title: 'A slow server/discover answer locks out clients that have already fallen back',
    fix: 'Start reading stdin before doing slow startup work. Accepting initialize as well (dual-era) removes the race.',
    spec: SPEC_LINKS.fallback,
  },
  'discover-invalid': {
    severity: 'error',
    title: 'The server/discover result cannot be used',
    fix: 'Return supportedVersions as an array of strings and capabilities as an object.',
    spec: SPEC_LINKS.discover,
  },
  'discover-incomplete': {
    severity: 'warning',
    title: 'The server/discover result lacks required fields',
    fix: 'Return resultType, ttlMs and cacheScope with every server/discover result.',
    spec: SPEC_LINKS.discover,
  },
  'contradictory-versions': {
    severity: 'error',
    title: 'The server rejects a protocol version that it lists as supported',
    fix: 'Accept every version that is listed in the data.supported field of the error.',
    spec: SPEC_LINKS.versioning,
  },
  'version-error-unusable': {
    severity: 'warning',
    title: 'The unsupported-version error does not help clients choose a version',
    fix: 'Answer unknown protocol versions with error -32022 and list the versions you do support in data.supported.',
    spec: SPEC_LINKS.versioning,
  },
  'future-client-fails': {
    severity: 'error',
    title: 'Clients that prefer a newer revision will not be able to connect',
    fix: 'Answer unknown protocol versions with error -32022 and list the versions you do support in data.supported.',
    spec: SPEC_LINKS.versioning,
  },
  'newer-versions-only': {
    severity: 'info',
    title: 'The server only offers revisions this tool does not speak yet',
    spec: SPEC_LINKS.versioning,
  },
  'inline-request-fails': {
    severity: 'error',
    title: 'The server rejects clients that skip server/discover',
    fix: 'Serve every request from its own _meta. Calling server/discover first is optional for clients.',
    spec: SPEC_LINKS.versioning,
  },
  'list-failed': {
    severity: 'error',
    title: 'The server advertises tools but tools/list fails',
    fix: 'Make tools/list succeed right after connecting, or stop advertising the tools capability.',
  },
  'tools-differ': {
    severity: 'info',
    title: 'Old and new clients see different tools',
    fix: 'Register the same tools for both eras, unless the difference is intended.',
  },
  'stray-stdout': {
    severity: 'error',
    title: 'Something other than MCP messages is written to stdout',
    fix: 'Log to stderr: console.error in Node.js, print(..., file=sys.stderr) in Python.',
    spec: SPEC_LINKS.stdio,
  },
  'server-request-in-modern-era': {
    severity: 'error',
    title: 'The server sends requests to a client that must not answer them',
    fix: 'Return an input_required result instead of sending a request to the client.',
    spec: SPEC_LINKS.receiving,
  },
  'unmatched-answer': {
    severity: 'warning',
    title: 'The server sends answers that belong to no request',
    fix: 'Copy the id of the request into the answer, unchanged.',
    spec: SPEC_LINKS.receiving,
  },
  'ignores-stdin-eof': {
    severity: 'warning',
    title: 'The server keeps running after its stdin is closed',
    fix: 'Exit when stdin ends. It is the only shutdown signal that works on every platform.',
    spec: SPEC_LINKS.shutdown,
  },
  'legacy-only': {
    severity: 'info',
    title: 'Only clients that still support initialize can use this server',
    fix: 'Upgrade to an SDK release that serves 2026-07-28 as well.',
    spec: SPEC_LINKS.matrix,
  },
  'modern-only': {
    severity: 'info',
    title: 'Clients that only know initialize cannot use this server',
    spec: SPEC_LINKS.matrix,
  },
  'required-era-missing': {
    severity: 'error',
    title: 'The server does not serve the era demanded with --require',
  },
} as const satisfies Record<string, FindingType>;

export type FindingId = keyof typeof FINDING_TYPES;

export const FINDING_IDS = Object.keys(FINDING_TYPES) as FindingId[];

export interface Finding {
  id: FindingId;
  severity: Severity;
  title: string;
  /** What was observed on this server. */
  detail: string;
  fix?: string;
  spec?: string;
}

export function finding(id: FindingId, detail: string): Finding {
  const type: FindingType = FINDING_TYPES[id];
  return { id, detail, ...type };
}
