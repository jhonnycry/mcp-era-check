# mcp-era-check

[![CI](https://github.com/jhonnycry/mcp-era-check/actions/workflows/ci.yml/badge.svg)](https://github.com/jhonnycry/mcp-era-check/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
![Node.js 22.13 or later](https://img.shields.io/badge/node-%E2%89%A5%2022.13-brightgreen.svg)

**Does your stdio MCP server connect with both old and new clients? Find out with one command.**

```console
$ mcp-era-check -- node ./server.js

node ./server.js

  ✔ Old client (initialize)                             connects    2025-11-25 via initialize, 2 tools, 170 ms
  ✖ Dual-era client (server/discover, else initialize)  FAILS       the server exited with code 1 on server/discover
  – New-only client (no handshake, no probe)            not served  the server needs the initialize handshake

  error  The server exits when a client opens with server/discover  exits-on-probe
    The server exited with code 1 instead of answering. A client that probes on its only server
    process cannot fall back to initialize any more.
    Fix: Upgrade to an SDK release that implements server/discover, or answer any request that comes
    before initialize with a JSON-RPC error such as -32601 and keep running. [...]

  FAIL  serves only the initialize handshake (2025-11-25 and earlier), 1 error, 0 warnings
```

## Why

MCP revision [2026-07-28](https://modelcontextprotocol.io/specification/2026-07-28/changelog) removed the
`initialize` handshake. A client that supports old and new servers now opens a stdio connection with
`server/discover` and falls back to `initialize` if that fails.

Many existing servers never expected a message before `initialize`. They exit or stay silent, and the
fallback never gets its chance. The server did not change, but with a newer client it stops connecting, often
with nothing more than "connection closed" or a timeout. This has been reported for servers in several
languages, for example
[tmux-mcp](https://github.com/bnomei/tmux-mcp/issues/29),
[webclaw](https://github.com/0xMassi/webclaw/issues/107),
[khive](https://github.com/ohdearquant/khive/issues/6128),
[rust-mcp-filesystem](https://github.com/rust-mcp-stack/rust-mcp-filesystem/issues/104) and
[OpenClaw](https://github.com/openclaw/openclaw/issues/132941).

`mcp-era-check` starts your server, connects the way each kind of client does, and tells you who gets in, who
does not, and what to change.

## Use it

You need Node.js 22.13 or later. The server can be written in any language. There is nothing to install:

```sh
npx https://github.com/jhonnycry/mcp-era-check/releases/download/v0.1.0/mcp-era-check.tgz -- node ./server.js
```

The examples below shorten this to `mcp-era-check`. To get the short form for yourself, run
`npm install --global` with the same address.

**Check a server you are developing**

```sh
mcp-era-check -- node ./server.js
mcp-era-check -- uv run my-server --some-flag
```

**Check every stdio server you have configured**, before you update your client:

```sh
mcp-era-check --config .mcp.json
```

This reads `mcpServers` (Claude Code, Claude Desktop, Cursor and others) and `servers` (VS Code), expands
`${VAR}` and `${VAR:-default}`, and skips remote servers. It starts the configured commands, just as your
client would.

**Keep it working in CI**

```yaml
- run: >
    npx --yes https://github.com/jhonnycry/mcp-era-check/releases/download/v0.1.0/mcp-era-check.tgz
    --require dual-era --strict -- node ./server.js
```

**Rescue a server you cannot change.** The shim answers whatever comes before `initialize` with "Method not
found", so new clients fall back. After that it passes every byte through unchanged.

```json
{
  "mcpServers": {
    "old-server": {
      "command": "npx",
      "args": [
        "--yes",
        "https://github.com/jhonnycry/mcp-era-check/releases/download/v0.1.0/mcp-era-check.tgz",
        "shim",
        "--",
        "old-server",
        "--its-own-flag"
      ]
    }
  }
}
```

Only use the shim for servers that need the handshake. It hides `server/discover` from servers that support it.

## What is checked

| Simulated client | Opens with                            | Then                                              |
| ---------------- | ------------------------------------- | ------------------------------------------------- |
| Old client       | `initialize`                          | `tools/list`                                      |
| Dual-era client  | `server/discover`                     | `tools/list`, after `initialize` if it has to     |
| New-only client  | `tools/list` with `_meta`             | nothing, a modern server needs no introduction    |
| Future client    | `server/discover` for a newer version | picks a version from the error, as the spec wants |

Each client gets a fresh server process. Along the way the check notices log output on stdout, answers with the
wrong id, requests that modern servers must not send, and servers that survive the end of stdin.
[docs/findings.md](docs/findings.md) explains every finding.

It only opens connections and lists things. It never calls a tool.

## Options

| Option                 | Meaning                                                                                       |
| ---------------------- | --------------------------------------------------------------------------------------------- |
| `--config <file>`      | Check the servers in a client config instead of a command                                     |
| `--server <name>`      | Only check this server from the config (repeatable)                                           |
| `--require <era>`      | Fail unless the server serves `legacy`, `modern` or `dual-era` clients                        |
| `--probe-timeout <ms>` | How long the client waits for `server/discover` (default 5000). Timeouts are confirmed twice. |
| `--timeout <ms>`       | How long to wait for any other answer (default 30000)                                         |
| `--strict`             | Treat warnings as errors                                                                      |
| `--json`               | Print the report as JSON                                                                      |
| `--trace`              | Print every message that was exchanged                                                        |

| Exit code | Meaning                                                                   |
| --------- | ------------------------------------------------------------------------- |
| 0         | Every client that should connect does                                     |
| 1         | At least one problem was found                                            |
| 2         | Nothing could be checked: wrong usage, unreadable config, unknown command |

## Use it from code

```js
import { checkServer } from 'mcp-era-check';

const report = await checkServer({ command: 'node', args: ['./server.js'] }, { require: 'dual-era' });

console.log(report.era); // "dual-era", "legacy", "modern" or "none"
console.log(report.ok); // false if there is at least one error
console.log(report.findings.map(({ id, detail }) => `${id}: ${detail}`));
```

## Limits

- Only the stdio transport. For Streamable HTTP servers there are other tools, see below.
- It checks how a connection starts and ends, not whether tools work or schemas are valid.
- A passing server can still fail with a client that deviates from the specification.

## Related tools

- [@modelcontextprotocol/conformance](https://github.com/modelcontextprotocol/conformance) is the official
  conformance suite. It tests servers through a URL, one protocol revision per run.
- [mcp-conformance](https://github.com/tomtom215/mcp-conformance) judges recorded sessions against the
  specification clause by clause.
- [mcp-migration-check](https://github.com/AlpayC/mcp-migration-check) rates HTTP endpoints and source trees for
  the 2026-07-28 revision.
- [mcp-uplift](https://github.com/MohibShaikh/mcp-uplift) goes further than the shim and translates a legacy
  server to the new revision.

## Roadmap

- A GitHub Action that annotates pull requests
- Simulated clients with capabilities such as sampling and elicitation
- Optional checks that repeat the documented probe behaviour of specific clients

Ideas and bug reports are welcome. If a verdict is wrong, please open an issue with the output of `--trace`.
[CONTRIBUTING.md](CONTRIBUTING.md) explains how to get started.

## License

[MIT](LICENSE)
