[🇬🇧 English](README.md) · [🇩🇪 Deutsch](README.de.md)

# Reusable

A curated, tested reference library of 546 code building blocks (TypeScript, Python, Java, C#, C++, SQL, shell) for backend, database, frontend, security, DevOps, algorithms and LLM tooling. It shows how I keep what I learn instead of solving it again.

<!-- SCREENSHOT: browse page (stoebern.html), start view and one snippet view -->

## The four lines

- **Why**: Solutions I worked out in my own projects stayed buried in those repos, got rewritten, or got lost when a repo was retired. I wanted to keep each one in one place, with proof that it works.
- **What I built**: 546 snippets in 10 areas. Every snippet is a folder with the code, a demo or test, and a header: purpose, steps, origin, requirements, how to run, how it was verified. `docs/build-log.md` records each addition with the exact command and result. A small Python script builds an offline, searchable single page of everything.
- **The hard part**: the SSRF-safe outbound fetch. Checking the hostname is not enough, because `127.1`, `2130706433`, `0x7f000001`, `0177.0.0.1` and `::ffff:10.0.0.1` all point to internal addresses. The snippet resolves first, checks the real address against a block list and pins the connection to it; the test covers each of these spellings.
- **Next**: English snippet headers, and the browse page as a downloadable demo.

## What is inside

| Area | Folder | Examples |
|---|---|---|
| Database | `db/` | idempotent ledger, row-level security with pinned connection, keyset pagination, BM25 in Postgres |
| Backend | `backend/` | auth without account enumeration, webhooks, SSRF-safe outbound fetch, queues, SSE |
| Frontend | `frontend/` | theme without flicker, CSP headers, FLIP animation, accessibility |
| Architecture | `architektur/` | modular monolith, decision records, design patterns |
| DevOps | `devops/` | backups, compose deploys, CI, monitoring |
| Testing | `testing/` | BOLA/IDOR test with two accounts, SQL-injection regression probe, load tests |
| Algorithms | `algorithmen/` | data structures, geometry, parsers, procedural generation |
| Tools | `tools/` | CLI helpers, license checker, desktop tooling |
| Game dev | `gamedev/` | game loop, combat rules, audio |
| LLM | `llm/` | provider failover, prompt framing with nonce, grounding quotes |

Full list: [`docs/index.md`](docs/index.md).

## Principles

- Each snippet states where it came from. Mostly my own code from my other projects (private ones are named "eigenes Projekt (privat)"), ported across languages where useful.
- Verified, not just written: the build log names the command, the runtime version and the result per snippet.
- Built with Claude Code as a helper. I decide, review and test.
- Licensing rule for outside sources (`AGENTS.md`): only Apache-2.0, MIT, BSD or ISC. Copyleft only after my explicit approval, and then only as a source of ideas, never copied code, with origin and license named in the header.
- Code comments and headers are in German.

## Quick start

Each snippet's header says how to run it. Example (Node 22.18+, no packages):

```
node --test backend/http-server/ssrf-sicherer-ausgehender-abruf/ssrf-sicherer-ausgehender-abruf.test.ts
```

Browse everything offline:

```
python3 tools/stoebern/bauen.py . stoebern.html
```

This builds a single HTML page with search, random pick and copyable code. A prebuilt copy will be attached to a release later. Database demos only run against throwaway databases in `demo_*` schemas.

## Tech stack

TypeScript (Node), Python, Java, C#, C++, SQL (PostgreSQL), shell, HTML/CSS.

## License

All rights reserved, see [LICENSE](LICENSE). The code is public so you can read and review it. You may not use, copy, modify or distribute it without my permission.

Third-party notes:
- `frontend/bausteine-widgets/java-im-browser-cheerpj-stdin/` loads the CheerpJ runtime from its CDN. The runtime is not part of this repo and has its own license (free only for personal, educational and non-commercial use; see cheerpj.com/licensing).
- `backend/auth/passwort-gegen-leaks-pruefen-hibp/` calls the Have I Been Pwned API. Follow its terms of use.
