# Findings

- **error**: a client that should be able to connect cannot, or the message stream is corrupt. Exit code 1.
- **warning**: it works, but slowly, or only with forgiving clients. Exit code 1 with `--strict`.
- **info**: worth knowing. Never changes the exit code.

"Legacy" means revision 2025-11-25 and earlier, "modern" means 2026-07-28 and later. The rules come from the
specification of the [stdio transport](https://modelcontextprotocol.io/specification/2026-07-28/basic/transports/stdio)
and of [versioning](https://modelcontextprotocol.io/specification/2026-07-28/basic/versioning).

## Connecting

### `no-client-connects` (error)

Not even a client that opens with `initialize` gets an answer. Usually the server needs an argument, an
environment variable or a login. The report shows its last output on stderr.

### `exits-on-probe` (error)

The server exits when it receives `server/discover` before `initialize`. The specification tells clients to
fall back to `initialize` on the same process, which is no longer there.

Some clients work around this. The official TypeScript client, for example, probes on a second process that it
throws away (as of version 2.6.0). Others report a closed connection.

To fix it, upgrade the SDK, or answer every request before `initialize` with a JSON-RPC error and keep running.
The error code does not matter. If you cannot change the server, use `mcp-era-check shim`.

### `silent-on-probe` (warning)

The server does not answer `server/discover` while the client waits. The specification allows this for legacy
servers, but every connection then starts with a full probe timeout. The default of the official TypeScript
client is 60 seconds (as of version 2.6.0), and some clients give up instead of falling back.

If the answer does arrive, only late, the report says how long it took. In that case read stdin before doing
slow startup work.

### `fallback-fails` (error)

The server rejects or ignores the probe, as legacy servers may, but then does not accept `initialize` either.
The usual cause is a server that treats the first message as the handshake, whatever it is.

### `slow-discover` (warning)

A modern server answers `server/discover` after the client has given up waiting and sent `initialize`, which the
server rejects. Clients recover only if they take the rejection as a reason to probe again.

### `discover-invalid` (error)

The `server/discover` result has no `supportedVersions` array or no `capabilities` object, so clients cannot
choose a version.

### `discover-incomplete` (warning)

The result lacks `resultType`, `ttlMs` or `cacheScope`. The schema requires them. Clients that validate strictly
reject the result.

### `inline-request-fails` (error)

A modern server rejects a request because no `server/discover` came before it. Calling it is optional for clients.

### `list-failed` (error)

The server advertises tools, but `tools/list` returns an error or no list.

## Protocol versions

### `contradictory-versions` (error)

The server rejects a version with error -32022 and lists the same version as supported.

### `version-error-unusable` (warning)

Asked for a version it does not know, the server does not answer with error -32022 and a `data.supported` list.
Clients can still connect today, but they may take the server for a legacy one.

### `future-client-fails` (error)

The same situation, except that the client cannot connect at all. The server will stop working for clients that
prefer the next revision.

### `newer-versions-only` (info)

The server is modern but does not offer 2026-07-28, the only modern revision this tool speaks.

### `legacy-only` (info)

The server needs the `initialize` handshake. Clients that have dropped it cannot connect.

### `modern-only` (info)

The server does not accept `initialize`. Clients that know nothing else cannot connect.

### `required-era-missing` (error)

The server does not serve the era given with `--require`.

### `tools-differ` (info)

Old and new clients get different tool lists. This can be intended, for example if a tool depends on a feature
that works differently in the two eras.

## Message stream

### `stray-stdout` (error)

Something other than MCP messages was written to stdout. On stdio, stdout belongs to the protocol. Some clients
skip such lines, others close the connection. Log to stderr instead.

### `server-request-in-modern-era` (error)

The server sent a request to a modern client. Modern clients must not answer, so the server waits forever.
Return an `input_required` result instead.

### `unmatched-answer` (warning)

The server sent an answer whose id belongs to no request, often `null`. Clients cannot assign it and wait until
their timeout.

### `ignores-stdin-eof` (warning)

The server kept running after its stdin was closed. This is how clients end a session, and the only way that
works on every platform. Such servers pile up as orphaned processes if a client does not stop them by force.
