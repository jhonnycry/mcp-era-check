# Changelog

This project follows [Semantic Versioning](https://semver.org). The format is based on
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [0.1.0] - 2026-12-26

First release.

- Check a stdio MCP server with four simulated clients: old, dual-era, new-only and future.
- Check all stdio servers from a client configuration with `--config`.
- `shim` command that lets new clients connect to servers that cannot handle `server/discover`.
- Text and JSON reports, message traces, and exit codes for CI.
- `checkServer` and `loadConfig` for use from code.

[0.1.0]: https://github.com/jhonnycry/mcp-era-check/releases/tag/v0.1.0
