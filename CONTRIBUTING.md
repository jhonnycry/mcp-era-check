# Contributing

Bug reports, ideas and pull requests are welcome.

## Reporting a wrong verdict

Correct verdicts matter more than new features. Please open an issue with

- the command you ran and the output with `--trace` (remove secrets first),
- what you expected, ideally with the client that behaves differently.

## Development

You need Node.js 22.18 or later, which runs TypeScript without a build step.

```sh
npm ci
npm test               # unit and integration tests, runs the sources directly
npm run typecheck
npm run lint           # npm run format fixes the formatting
npm run test:package   # installs the packed tarball and uses it like a user would
npm run check          # all of the above
```

To try your changes: `node src/cli.ts -- <server command>`.

## How the code is organised

| File                | Responsibility                                         |
| ------------------- | ------------------------------------------------------ |
| `src/protocol.ts`   | Facts about MCP, and parsing one line                  |
| `src/connection.ts` | One server process and the client's end of its streams |
| `src/clients.ts`    | The simulated clients                                  |
| `src/findings.ts`   | Every finding with its severity and advice             |
| `src/check.ts`      | Runs the clients and builds the report                 |
| `src/shim.ts`       | The shim                                               |
| `src/config.ts`     | Reads client configurations                            |
| `src/args.ts`       | Command line                                           |
| `src/render.ts`     | Text output                                            |

## Rules for changes

- A new finding needs a sentence in the specification or a client that really behaves that way. Link it in the
  pull request.
- Add a behaviour to `test/fixtures/fake-server.mjs` that triggers the finding, a test for it in
  `test/check.test.ts`, and a section in `docs/findings.md`.
- Servers built with the official SDKs must stay free of errors and warnings. `test/sdk.test.ts` checks that.
- Think twice before adding a runtime dependency. So far there is one, `cross-spawn`, because starting `.cmd`
  files safely on Windows is hard to get right.
