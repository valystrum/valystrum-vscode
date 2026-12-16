# Development

## Layout

| Folder | What is in it |
|---|---|
| `src/core` | Everything that does not need the editor: the `/api/ide` client, OAuth with PKCE and the loopback receiver, the session and its single-flight renewal, repository matching, the finding model, the scan queue with backoff, the package readers, the offline cache. It imports nothing from `vscode`; a lint rule and a unit test hold it to that. |
| `src/vscode` | The thin layer that puts `src/core` into the editor: diagnostics, hover, the side panel, the status bar, commands, settings, the git reader, MCP registration. |
| `src/extension.ts` | Activation. Starts nothing until the workspace is trusted. |
| `src/signin`, `sign-in/` | Valystrum Sign-in, the second package (`extensionKind` `ui`, always on the person's own machine): the authentication provider `valystrum`, the sign-in in the browser, secret storage and the renewal lock. `sign-in/` holds its manifest; the build writes `sign-in/dist/extension.js`. See [remote-windows.md](remote-windows.md). |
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
npm run package       # dist-vsix/valystrum.vsix and valystrum-sign-in.vsix (package:pre for a pre-release)
npm run verify        # all of the above, in order
```

Each package is one bundled file (`dist/extension.js`, `sign-in/dist/extension.js`), with no dependencies, no source maps and no tests. Look at what goes in with `npx vsce ls --tree`, and in `sign-in/` with `node ../node_modules/@vscode/vsce/vsce ls --tree` after `npm run package`.

## The contract

The platform publishes its editor contract as a zod schema (`app/api/ide/_lib/contract.ts` in the platform repository). This repository does not copy that code; it keeps the schema as JSON in `contract/ide-contract-v1.schema.json` and a hash of it. A unit test builds sample answers from the schema and requires the extension's own validators to accept them, so a change to the platform's contract that the extension does not follow fails here.

To refresh it after a platform change:

```
node scripts/pin-contract.mjs <path to the platform's app/api/ide/_lib/contract.ts>
```

The script copies that file and the platform modules it imports through the `@/` alias (they import only zod and types) into a temporary folder, so the schema is the one the platform's own code writes.

Commit the new schema and hash together with the change in `src/core/contract.ts` that follows it. The extension speaks the contract versions listed in `SPEAKS`; the server's `Valystrum-Ide-Contract-Supported` header decides which one is used, and a server that has dropped every version the extension speaks gets "update needed", never a guess.

## The features after the first three reads

The bill of materials view, the AI and cryptography inventories, the request to close a finding and Explain are inside contract version 1: the platform added them additively (its ADR-0220 amendments of 2026-12-11, ADR-0222 and ADR-0224), so the version header cannot tell an older Valystrum from a newer one. `src/core/phase2.ts` is the one place that decides what is offered:

- `supports(api, feature)` is true when the server speaks the feature's contract version (`FEATURE_MIN_CONTRACT`, all 1 today), the session's `features` list names it when the platform sent a list (`PLATFORM_FEATURE` maps the extension's `exceptionRequests` to the platform's `exceptions`), and no call of that feature has answered "no such route" (a 404 or 405 with no body) or `not_on_plan`. A missing list means the platform did not say, so the extension probes as before: the first such answer switches that feature off for the session, and **Valystrum: Refresh findings** probes again. `IdeApi.session()` stores the list in `IdeApi.features` and `forgetSession()` clears it. Views, menus and code actions follow the context keys `valystrum.bomAvailable`, `valystrum.exceptionsAvailable`, `valystrum.explainAvailable` and `valystrum.feedbackAvailable`, which the controller sets from `supports`. The advice, the gate, the controls table and feedback are never probed: they are offered only when the session's list names them.
- The bill of materials is read from the findings answer the editor already holds (`src/core/bom.ts`). The AI inventory is `IdeApi.aiInventory` (`GET /api/ide/ai-inventory`) and `src/core/ai-inventory.ts`, listed read only under it when the session lists `ai-inventory`. The cryptography is `IdeApi.cryptoInventory` (`GET /api/ide/crypto-inventory`) and `src/core/crypto-inventory.ts`, listed the same way under `crypto-inventory`.
- Requests to close a finding are `src/core/exceptions.ts` and `IdeApi.askToClose` / `exceptionRequests`. There is no call that decides, approves, rejects or withdraws, and tests hold that.
- Explain is `IdeApi.explain` and `src/core/explain.ts`, pinned to the platform's own schema in `contract/` (`POST /api/ide/explain`). Every refusal the platform names has its own kind and sentence (`failureOf` in `src/core/api.ts`, `explainRefusal` in `src/core/explain.ts`), and a refusal that has a JSON body is never read as "no such route".
- The controls table is `IdeApi.controls` (`GET /api/ide/controls`) and `src/core/controls.ts`; the note that a finding or its advice is wrong is `IdeApi.feedback` (`POST /api/ide/feedback`) and `src/core/feedback.ts` (platform v0.62.0).
- Check the fix (`src/core/fix-check.ts`) and the agent tool (`src/core/agent-check.ts`, `src/vscode/agent-tool.ts`) use the scan every platform has (`POST /api/ide/scan`).

## Where a finding is marked

The platform sends line and column from 1, the end column as the first column after the match, and columns in Unicode code points (its scanner converts Opengrep's byte columns; its SARIF declares `unicodeCodePoints`). `placeOf` in `src/core/model.ts` moves them to the editor's 0-based positions and, given the line's text from an open document, converts each code point column to UTF-16 units (an emoji is one code point and two units). A file that is not open is marked without the conversion and again when it is opened.

## Rules for changes

- No telemetry, no shell execution, no `eval`, no dynamic code loading. Lint refuses `child_process`, `vm` and `eval` in the extension.
- A token is stored only in Valystrum Sign-in's secret storage and never logged; the main extension holds an access token in memory only. File content is never logged.
- A new dependency needs a licence check (MIT, Apache-2.0 or BSD), an exact pinned version and a line in `THIRD_PARTY.md`. The extension has no runtime dependencies, and a new one needs a reason.
- The beta sentences come from the platform and are not reworded: `IDE_BETA` and `IDE_PRIVACY` in `src/core/contract.ts`. A unit test compares the README and these docs against them.
- Prose: sentence case headings, no em dashes.
