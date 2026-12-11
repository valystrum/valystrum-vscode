# Development

## Layout

| Folder | What is in it |
|---|---|
| `src/core` | Everything that does not need the editor: the `/api/ide` client, OAuth with PKCE and the loopback receiver, the session and its single-flight renewal, repository matching, the finding model, the scan queue with backoff, the package readers, the offline cache. It imports nothing from `vscode`; a lint rule and a unit test hold it to that. |
| `src/vscode` | The thin layer that puts `src/core` into the editor: diagnostics, hover, the side panel, the status bar, commands, settings, secret storage, the git reader, MCP registration. |
| `src/extension.ts` | Activation. Starts nothing until the workspace is trusted. |
| `test/unit` | Unit tests of `src/core` with mocked HTTP: timeouts, backoff, cancellation, the offline cache, repository matching, every refusal code. Run with Node's own test runner. |
| `test/stub` | A local stand-in for Valystrum's OAuth and `/api/ide` endpoints, with PKCE and refresh-token reuse detection for real. |
| `test/host` | Extension host tests: a real VS Code with the extension loaded, run against the stub, in a trusted and a restricted workspace. |
| `contract` | The platform's contract as a JSON schema, and its hash. |

## Commands

```
npm run typecheck     # tsc, strict
npm run lint
npm run test:unit
npm run test:host     # VSCODE_TEST_VERSION=1.101.0 for the oldest supported editor
npm run package       # dist-vsix/valystrum.vsix (package:pre for a pre-release)
npm run verify        # all of the above, in order
```

The package is one bundled file, `dist/extension.js`, with no dependencies, no source maps and no tests. Look at what goes in with `npx vsce ls --tree`.

## The contract

The platform publishes its editor contract as a zod schema (`app/api/ide/_lib/contract.ts` in the platform repository). This repository does not copy that code; it keeps the schema as JSON in `contract/ide-contract-v1.schema.json` and a hash of it. A unit test builds sample answers from the schema and requires the extension's own validators to accept them, so a change to the platform's contract that the extension does not follow fails here.

To refresh it after a platform change:

```
node scripts/pin-contract.mjs <path to the platform's app/api/ide/_lib/contract.ts>
```

The script copies that file and the platform modules it imports through the `@/` alias (they import only zod and types) into a temporary folder, so the schema is the one the platform's own code writes.

Commit the new schema and hash together with the change in `src/core/contract.ts` that follows it. The extension speaks the contract versions listed in `SPEAKS`; the server's `Valystrum-Ide-Contract-Supported` header decides which one is used, and a server that has dropped every version the extension speaks gets "update needed", never a guess.

## The features after the first three reads

The bill of materials view, the request to close a finding and Explain are inside contract version 1: the platform added them additively (its ADR-0220 amendments of 2026-12-11 and ADR-0222), so the version header cannot tell an older Valystrum from a newer one. `src/core/phase2.ts` is the one place that decides what is offered:

- `FEATURE_MIN_CONTRACT` names the contract version each feature needs (all 1 today). `supports(api, feature)` is true when the server speaks that version and has not answered "no such route" (a 404 with no body, or 405) to a call of that feature. The first such answer switches that feature off for the session; **Valystrum: Refresh findings** probes again. Views, menus and code actions follow the context keys `valystrum.bomAvailable`, `valystrum.exceptionsAvailable` and `valystrum.explainAvailable`, which the controller sets from `supports`.
- The bill of materials is read from the findings answer the editor already holds (`src/core/bom.ts`). The platform's door has no read for the AI inventory, so the view says so.
- Requests to close a finding are `src/core/exceptions.ts` and `IdeApi.askToClose` / `exceptionRequests`. There is no call that decides, approves, rejects or withdraws, and tests hold that.
- Explain is `IdeApi.explain` and `src/core/explain.ts`. It is pinned to the contract as it was stated for v0.56.0 (`POST /api/ide/explain`, `{ findingId, repo | remote }`, answering `{ explanation, provider, generatedAt }`; 404, 409 `ai_not_configured`, 429), not to the platform's schema, and `test/unit/explain.test.ts` says so. Check it against the platform's contract when it is published and fold it into `contract/`.

## Rules for changes

- No telemetry, no shell execution, no `eval`, no dynamic code loading. Lint refuses `child_process`, `vm` and `eval` in the extension.
- A token is stored only in the editor's secret storage and never logged. File content is never logged.
- A new dependency needs a licence check (MIT, Apache-2.0 or BSD), an exact pinned version and a line in `THIRD_PARTY.md`. The extension has no runtime dependencies, and a new one needs a reason.
- The beta sentences come from the platform and are not reworded: `IDE_BETA` and `IDE_PRIVACY` in `src/core/contract.ts`. A unit test compares the README and these docs against them.
- Prose: sentence case headings, no em dashes.
