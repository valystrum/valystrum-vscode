# The gate read: what the editor needs from the platform

This page is the contract for one read of the editor door, `GET /api/ide/gate`. Status: shipped in Valystrum platform v0.61.0 (its ADR-0229), inside contract version 1, and pinned in this repository (`contract/ide-contract-v1.schema.json`). Extension 0.2.0 asks for it only when the session lists the feature `gate`, so an older Valystrum gets none of the new behaviour.

The extension uses the answer for its "Will my PR pass?" indicator: PASS or BLOCKED for the current repository, judged with the same rule as the pipeline connected to the repository (the organisation's default where the pipeline has none of its own), and the way the pipeline judges: every finding in every file the branch changed against the default branch, from the findings the extension already holds. The read answers only the rule. It carries no findings and no code: the extension applies the rule on the developer's machine.

## The feature name

The session read (`GET /api/ide/session`) lists `gate` in `features` when this build of Valystrum serves the route for the organisation. It is offered on the same terms as `bom` and `advice`: the plan the door's guard already requires, nothing more. In the platform's `featuresOf` (app/api/ide/session/route.ts) it is added unconditionally after the guard, as those two are.

The extension asks for the gate only when the list names `gate`. It never probes for the route: a session without the word, or a session read that failed, shows no indicator at all, never a guess.

## The request

```http
GET /api/ide/gate?remote=https%3A%2F%2Fgithub.com%2Facme%2Fweb
Authorization: Bearer vsi_...
Valystrum-Ide-Contract: 1
Valystrum-Ide-Client: valystrum-vscode/0.2.0
Accept: application/json
```

- Method `GET`, path `/api/ide/gate`, no body.
- The repository is named exactly as the other reads name it (`_lib/repository.ts`, `ideRepository`): `remote=<the git remote's address>` or `repo=<owner/name>`, exactly one of the two, and no other parameter. The extension sends `remote=` only, as `https://host/path` without a user name, password, port or query (it strips them before anything is sent, because a query string is in proxy and edge logs).
- No branch: a gate rule belongs to the repository, not to a branch.
- The parameter check is the same as `ai-inventory`'s: any parameter other than `repo` or `remote`, or not exactly one of them, is `400 invalid_request`.

## The answer

```json
{
  "ok": true,
  "data": {
    "repository": { "id": "r1", "fullName": "acme/web" },
    "pipelineConnected": true,
    "gate": { "block": ["critical", "high"], "source": "repository", "mode": "block" }
  }
}
```

As a schema for `app/api/ide/_lib/contract.ts`:

```ts
export const GATE_SEVERITIES = ["critical", "high", "medium", "low"] as const;

/** The rule a pull request of this repository is judged by: which severities block, where the rule comes from, and whether the pipeline blocks at all. */
export const gateData = z.strictObject({
  repository: z.strictObject({ id: z.string(), fullName: z.string() }),
  pipelineConnected: z.boolean(),
  gate: z.strictObject({
    block: z.array(z.enum(GATE_SEVERITIES)),
    source: z.enum(["repository", "organisation"]),
    mode: z.enum(["block", "report"]),
  }).nullable(),
});
```

| Field | Meaning |
|---|---|
| `repository` | The repository the request named, as the other reads answer it: its id and full name. |
| `pipelineConnected` | `true` when a pipeline is connected to the repository: the grant's own organisation holds a repository key that is not revoked (`PipelineWebhookConfig` with `revokedAt` null) under the repository's exact name, the key the pipeline's upload would find. A key under another spelling of the name (another case, a trailing `.git`) does not count. |
| `gate` | The rule a pull request of the repository is judged by, or `null` when no rule applies: no pipeline is connected and the organisation has no default. With a pipeline connected, `gate` is never `null`. |
| `gate.block` | The severities that block, worst first, each at most once. Only the four words above. An empty list means nothing blocks. |
| `gate.source` | `"repository"`: the pipeline connected to this repository has a rule of its own. `"organisation"`: it has none, and the organisation's default applies (also when no pipeline is connected but the organisation has a default). |
| `gate.mode` | `"block"`: a blocking finding fails the pipeline's check. `"report"`: the pipeline reports what it finds and its check never fails. |

The answer is small on purpose and stays this shape. A field added later is ignored by the extension (the contract's rule for additive change); a severity word outside the four is a contract change, not an additive one.

### What blocks

The extension applies the rule the pipeline's merge gate applies today (`blocksGate` in app/lib/pipeline/finding-utils.ts), with the severities from `gate.block` in place of the fixed critical and high. A finding blocks when all of these hold:

1. its severity is in `gate.block`;
2. it is not silenced inline (a `nosemgrep` or `trivy:ignore` comment: `suppressed`);
3. its register finding carries no person's verdict of accepted risk or false positive;
4. it is not a secret declared a test fixture.

If the platform ever changes what blocks beyond the list of severities, that is a contract change: the extension would say PASS where the pipeline blocks.

## Refusals

No new refusal codes: the route answers the door's own, through `ideDoor` and `ideRepository`.

| Status | Code | When | What the extension does |
|---|---|---|---|
| 400 | `contract_required` | No contract header, or a version this server does not serve | As for every read: says the extension or Valystrum needs an update |
| 400 | `invalid_request` | Not exactly one of `repo` and `remote`, another parameter, a `remote` over 500 characters, with a password or token, or not a git address, a `repo` over 300 characters | "Not checked", with the server's sentence, and the last rule is dropped. The extension does not send such a request; if a server refuses one all the same, no rule is used |
| 401 | `invalid_token` | The token is not valid here | Renews the token once and asks again; then signed out, as for every read |
| 403 | `switched_off`, `not_available`, `suspended`, `network_not_allowed`, `second_factor_required` | The door's guard | The editor's whole state says why, as for every read; the gate says "not checked" and the last rule is dropped |
| 403 | `not_on_plan` | The plan lacks the Dev pipeline | The feature is off for the session and the indicator is hidden; Refresh findings asks again |
| 404 | `unknown_repository` (JSON body) | The organisation holds no such repository | No indicator; the side panel already says the repository is unknown |
| 404 or 405 | none (no body) | The door is switched off, or a Valystrum without this route | The feature is off for the session and the indicator is hidden; Refresh findings asks again |
| 426 | `update_required` | The extension's version is refused | Says to update the extension, as for every read; the gate says "not checked" and the last rule is dropped |
| 429 | `rate_limited` | A budget below is spent | Keeps the last answer for the repository; with none, "not checked" with the server's sentence |
| 500 | `internal_error` | An unexpected failure | Same as 429 |
| 503 | `paused` | The door is paused | Same as 429 |

An answer that is not in the shape above (for example a severity word outside the four) is read as "not understood": the indicator says "not checked" and asks to update the extension, and the last rule read is dropped. It is never read as "nothing blocks", and never judged by an older rule.

A rule is for the repository it was read for. The extension compares the answer's `repository.fullName` with the repository the findings read named (case aside): another repository's rule, or a rule read before the open repository is known, gives "not checked", never a verdict. A change of remote or branch drops the rule, and an answer that arrives after the folder's remote changed is not used.

## Guard, rate limits and caching

- The route runs through `ideDoor(req, "gate", ...)` like every other route: the deployment's switch, the contract version, the per-address budget, the `vsi_` access token of an `ide` grant, the grant's own organisation (nothing in the request names one), the per-connection budget, the switches, the seat, suspension and second factor, the IP allow-list, and the plan (`sbomLicenseRisk`). No other entitlement.
- Rate limits: the door's own, 300 requests a minute per address and 120 per connection. The read needs no budget of its own: it is one small read, and the extension asks it with the findings read (when a folder is opened, at most every five minutes on focus or the poll, and on Refresh findings), one request per open folder, with the read timeout of 5 seconds.
- Caching: `Cache-Control: no-store`, as every answer of the door (`ideOk`). No ETag.
- Logging: nothing of the request beyond what the guard logs for every route. The remote's text is never stored, logged or echoed (as `ideRepository` already does).

## What the answer never contains

- No code, file names or paths, line numbers, findings, finding counts, rule ids or rule text.
- No secret, no secret's name or kind, no repository key, webhook secret, token or other credential.
- Nothing of the CI provider: no pipeline definition, job names, runner, branch protection or the CI's own settings.
- No person: no names, email addresses or ids of who set the rule.
- Nothing of any other repository or organisation.

## What the extension shows

| Answer | Indicator (status bar and side panel) |
|---|---|
| The session does not list `gate`, or the session read failed | Nothing |
| `gate` is `null` | "No gate set" in the side panel and the status bar, and no PASS or BLOCKED |
| `gate.mode` is `"report"` | "Report only": the number of findings in the changed files at the severities in `gate.block`, and no PASS or BLOCKED |
| `gate.mode` is `"block"`, a checked changed file has a blocking finding, on any of its lines | BLOCKED, with the blocking findings listed. When some of them are on lines the branch did not change, it says so plainly ("blocked by 2 older findings in files you changed"), and one click shows them |
| `gate.mode` is `"block"`, a changed file has not been checked since it changed (or is being checked, or is one the editor never sends: a secrets file by its name, a file in an excluded folder, too large, generated, a binary file under a name with rules, a file git ignores, one of another repository inside this one, or one it could not read; the same reasons Scan changed files gives) | "Not checked", with the files and why, and a click to check the changed files |
| `gate.mode` is `"block"`, every changed file is checked and none has a blocking finding | PASS |

With `pipelineConnected` false and a `gate` from the organisation's default, the verdict is shown and the tooltip says that no pipeline is connected to the repository yet, so nothing checks a pull request until one is. The tooltip names the rule's source: "the rule of this repository's pipeline" or "your organisation's default".

"Changed" means changed against the repository's default branch (from the findings read: `repository.defaultBranch`), from the merge base of the branch with it, committed or not, as the editor's git extension reads it. The verdict reads every finding in a changed file, as the pipeline's code scan reads every changed file to the end; the editor still shows only the findings on changed lines by default, and the others under "older findings". "Checked" means a check of the saved file (scan on save, Scan this file or Scan changed files) answered for the file's text as it is now. A file of a kind the editor has no rules for (for example a Markdown file), or an empty one, is named in the tooltip, but does not make the verdict "not checked": there is nothing for the editor's check to find in it.

## How it was added to the contract

The platform, in one change inside contract version 1 (additive, as `advice` and `crypto-inventory` were), shipped in v0.61.0:

1. `app/api/ide/_lib/contract.ts`: add `"gate"` to `IDE_FEATURES`, add `gateData` as above, and add `"GET /api/ide/gate": { query: ["repo", "remote"], data: z.toJSONSchema(gateData) }` to `contractSchema`.
2. `app/api/ide/session/route.ts`: list `"gate"` in `featuresOf`.
3. `app/api/ide/gate/route.ts`: the parameter check of `ai-inventory`, `ideRepository`, then the answer through `gateData.parse`.
4. `tests/ide-contract.test.ts`: the new hash of `contractSchema(1)`.

The extension, after that release: `node scripts/pin-contract.mjs` was run against the new `contract.ts`, the gate validator is `gateData` in `src/core/contract.ts`, `gate` is in its `IDE_FEATURES`, and `test/unit/contract.test.ts` checks the validator against the pinned schema. The extension still never probes for the route: it asks only when the session lists `gate`.

## Today's platform

In v0.61.0 the merge gate is one fixed rule (critical and high block, `blocksGate`), the same for every organisation and repository, and every pipeline blocks. Until there is a setting for a repository's own rule or an organisation's default, the route answers that rule as the organisation's default: `{ "block": ["critical", "high"], "source": "organisation", "mode": "block" }`, and `gate` is never `null`.

## Decided and known limits

- The pipeline gates whole files: its code scan reads every changed file to the end, so a finding on a line the branch did not change, in a file it did change, blocks too. Decided on 2026-12-15: the verdict judges the same way (every finding in every changed file), while the editor shows the findings on changed lines by default. A verdict that is BLOCKED by findings on unchanged lines says so.
- The pipeline's secret scan reads the diff of every changed file, also of kinds the editor never sends (Markdown, Ruby, shell scripts). The extension cannot see those, and says so in the tooltip.
- The editor judges the branch as it is on the machine now: changes not yet committed, and new files git does not track yet, count as changed. The pipeline sees what is pushed.
- A branch that changed more than 300 files against the default branch is not judged ("not checked"): reading them all again on every change would slow the editor, and the pipeline's own check is the answer there.
- A folder git lists as a whole (another repository inside this one) is not a file of this repository and is left out of the verdict, as the pipeline never sees it either.
