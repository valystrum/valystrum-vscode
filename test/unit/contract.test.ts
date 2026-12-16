import { strict as assert } from "node:assert";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import {
  ERROR_STATUS, HEADER_CLIENT, HEADER_CONTRACT, HEADER_SUPPORTED, IDE_BETA, IDE_PRIVACY, LIMITS, SPEAKS, TIMEOUT_MS,
  FEEDBACK_REASONS, adviceData, aiInventoryData, controlsData, cryptoInventoryData, exceptionData, exceptionsData, explainData, featuresOf, feedbackData, findingsData, gateData, IDE_FEATURES, packagesData, scanData, sessionData,
} from "../../src/core/contract.ts";
import { propertyNames, ShapeError } from "../../src/core/validate.ts";
import { sample, schemaProperties } from "./helpers.ts";

const raw = readFileSync(new URL("../../contract/ide-contract-v1.schema.json", import.meta.url), "utf8");
const pinned = JSON.parse(raw) as {
  version: number;
  request: Record<string, string>;
  response: Record<string, string>;
  errors: Record<string, number>;
  limits: Record<string, unknown>;
  endpoints: Record<string, { body?: Record<string, unknown>; data: Record<string, unknown> }>;
};

describe("the pinned platform contract", () => {
  it("is the file that was pinned (a change needs scripts/pin-contract.mjs and a review)", () => {
    const sha = readFileSync(new URL("../../contract/ide-contract-v1.sha256", import.meta.url), "utf8").trim();
    assert.equal(createHash("sha256").update(raw).digest("hex"), sha);
  });

  it("is the platform's version 1 by the platform's own hash (tests/ide-contract.test.ts there: keys sorted at every level)", () => {
    const stable = (v: unknown): string => Array.isArray(v) ? `[${v.map(stable).join(",")}]`
      : v && typeof v === "object" ? `{${Object.entries(v as Record<string, unknown>).filter(([, x]) => x !== undefined).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, x]) => `${JSON.stringify(k)}:${stable(x)}`).join(",")}}`
        : JSON.stringify(v);
    assert.equal(createHash("sha256").update(stable(pinned)).digest("hex"), "6d0565ed6e0c21c0817f95f4647631df8f90af7d31e23744573d96cafe7bdddd");
  });

  it("is version 1, the version this extension speaks, and its version header names are the ones the platform defines", () => {
    assert.equal(pinned.version, 1);
    assert.deepEqual([...SPEAKS], [1]);
    assert.ok(HEADER_CONTRACT in pinned.request, "request header");
    assert.ok(HEADER_CLIENT in pinned.request, "client header");
    assert.ok(HEADER_CONTRACT in pinned.response, "response header");
    assert.ok(HEADER_SUPPORTED in pinned.response, "supported header");
    assert.equal(HEADER_CONTRACT, "Valystrum-Ide-Contract");
  });

  it("agrees on every refusal code and status", () => {
    assert.deepEqual({ ...ERROR_STATUS }, pinned.errors);
  });

  it("agrees on the limits the extension stays inside", () => {
    const l = pinned.limits as Record<string, number>;
    assert.equal(LIMITS.files, l["files"]);
    assert.equal(LIMITS.fileBytes, l["fileBytes"]);
    assert.equal(LIMITS.requestBytes, l["requestBytes"]);
    assert.equal(LIMITS.packages, l["packages"]);
    assert.equal(LIMITS.pathChars, l["pathChars"]);
    assert.equal(LIMITS.repoChars, l["repoChars"]);
    assert.equal(LIMITS.branchChars, l["branchChars"]);
    assert.equal(LIMITS.remoteChars, l["remoteChars"]);
    assert.equal(LIMITS.reasonChars, l["reasonChars"]);
    assert.equal(LIMITS.aiInventoryRows, l["aiInventoryRows"]);
    assert.equal(LIMITS.cryptoInventoryRows, l["cryptoInventoryRows"]);
    assert.equal(LIMITS.feedbackNoteChars, l["feedbackNoteChars"]);
    assert.equal(LIMITS.perDay.feedbackPerPerson, (l["perDay"] as unknown as Record<string, number>)["feedbackPerPerson"]);
    const pm = l["perMinute"] as unknown as Record<string, number>;
    assert.equal(LIMITS.perMinute.filesPerPerson, pm["filesPerPerson"]);
    assert.equal(LIMITS.perMinute.packageChecksPerPerson, pm["packageChecksPerPerson"]);
    assert.equal(LIMITS.perMinute.explainsPerPerson, pm["explainsPerPerson"]);
    assert.equal(LIMITS.perMinute.explainsPerOrganisation, pm["explainsPerOrganisation"]);
  });

  it("gives a scan 25 s (the lane answers in about 15 s and the server allows 25 s) and a read 5 s", () => {
    assert.equal(TIMEOUT_MS.scan, 25_000);
    assert.equal(TIMEOUT_MS.read, 5_000);
  });

  const endpoints: Array<[string, string, typeof findingsData | typeof scanData | typeof packagesData | typeof sessionData | typeof exceptionsData | typeof exceptionData | typeof explainData | typeof aiInventoryData | typeof cryptoInventoryData | typeof adviceData | typeof gateData | typeof controlsData]> = [
    ["GET /api/ide/session", "session", sessionData],
    ["GET /api/ide/exception-requests", "exception requests (the list)", exceptionsData],
    ["POST /api/ide/exception-requests", "exception requests (a request)", exceptionData],
    ["GET /api/ide/findings", "findings", findingsData],
    ["POST /api/ide/scan", "scan", scanData],
    ["POST /api/ide/packages/check", "packages", packagesData],
    ["POST /api/ide/explain", "explain", explainData],
    ["GET /api/ide/ai-inventory", "AI inventory", aiInventoryData],
    ["GET /api/ide/crypto-inventory", "cryptography inventory", cryptoInventoryData],
    ["GET /api/ide/advice", "advice", adviceData],
    ["GET /api/ide/gate", "gate", gateData],
    ["GET /api/ide/controls", "controls", controlsData],
  ];

  for (const [key, label, validator] of endpoints) {
    describe(label, () => {
      const data = pinned.endpoints[key]!.data;
      it("names every property the platform's answer can carry, and no other", () => {
        assert.deepEqual([...propertyNames(validator)].sort(), [...schemaProperties(data)].sort());
      });
      it("accepts an answer with every field set", () => { validator(sample(data, true), "data"); });
      it("accepts an answer with only the required fields, and nulls where null is allowed", () => { validator(sample(data, false), "data"); });
      it("ignores a field the platform adds later (additive change is not a new version)", () => {
        const full = sample(data, true) as Record<string, unknown>;
        validator({ ...full, addedLater: 1 }, "data");
      });
      it("refuses an answer that lacks a field it needs", () => {
        const full = sample(data, true) as Record<string, unknown>;
        const first = Object.keys((data["properties"] ?? {}) as object).find((k) => (data["required"] as string[]).includes(k))!;
        const { [first]: _dropped, ...rest } = full;
        void _dropped;
        assert.throws(() => validator(rest, "data"), ShapeError);
      });
    });
  }

  it("takes feedback as a rule, a reason and a note, nothing else, and answers nothing", () => {
    const e = pinned.endpoints["POST /api/ide/feedback"]!;
    assert.deepEqual(Object.keys(e.body!["properties"] as object).sort(), ["note", "reason", "rule"]);
    assert.deepEqual((e.body!["required"] as string[]).sort(), ["reason", "rule"]);
    assert.equal(e.body!["additionalProperties"], false, "no field for code or a file");
    assert.deepEqual([...FEEDBACK_REASONS], (e.body!["properties"] as Record<string, { enum: string[] }>)["reason"]!.enum);
    assert.deepEqual([...propertyNames(feedbackData)], [...schemaProperties(e.data)]);
    feedbackData(sample(e.data, true), "data");
  });

  it("builds request bodies the platform's request schemas take", () => {
    const scanBody = pinned.endpoints["POST /api/ide/scan"]!.body!;
    const props = Object.keys(scanBody["properties"] as object);
    for (const k of ["repo", "branch", "files"]) assert.ok(props.includes(k), k);
    const files = (scanBody["properties"] as Record<string, { items: { properties: object } }>)["files"]!.items;
    assert.deepEqual(Object.keys(files.properties).sort(), ["content", "path"]);
    const pk = (pinned.endpoints["POST /api/ide/packages/check"]!.body!["properties"] as Record<string, { items: { properties: object } }>)["packages"]!.items;
    assert.deepEqual(Object.keys(pk.properties).sort(), ["ecosystem", "name", "version"]);
    const ask = pinned.endpoints["POST /api/ide/exception-requests"]!.body!;
    assert.deepEqual(Object.keys(ask["properties"] as object).sort(), ["findingId", "kind", "reason", "remote", "repo", "reviewAt"]);
    assert.deepEqual((ask["required"] as string[]).sort(), ["findingId", "kind", "reason"]);
    assert.deepEqual((ask["properties"] as Record<string, { enum: string[] }>)["kind"]!.enum, ["false_positive", "accepted_risk"]);
  });

  it("takes an explanation's request as the finding and exactly one of repo or remote, nothing else", () => {
    const body = pinned.endpoints["POST /api/ide/explain"]!.body!;
    assert.deepEqual(Object.keys(body["properties"] as object).sort(), ["findingId", "remote", "repo"]);
    assert.deepEqual(body["required"], ["findingId"]);
    assert.equal(body["additionalProperties"], false, "no field for code or text");
    assert.deepEqual([...(pinned.endpoints["GET /api/ide/ai-inventory"] as unknown as { query: string[] }).query].sort(), ["remote", "repo"]);
  });

  it("knows the session's features by the platform's names, ignores a later one, and reads a missing list as 'not said'", () => {
    const listed = (pinned.endpoints["GET /api/ide/session"]!.data["properties"] as Record<string, { items: { enum: string[] } }>)["features"]!.items.enum;
    assert.deepEqual([...IDE_FEATURES], listed);
    const org = { id: "o", slug: "s", name: "n" };
    assert.deepEqual(featuresOf(sessionData({ organisation: org, features: ["explain", "bom", "from-a-later-release"] }, "data")), ["bom", "explain"]);
    assert.equal(featuresOf(sessionData({ organisation: org }, "data")), null, "an older Valystrum sends no list");
    assert.deepEqual(featuresOf(sessionData({ organisation: org, features: [] }, "data")), [], "an empty list is an answer: nothing offered");
    assert.throws(() => sessionData({ organisation: org, features: [1] }, "data"), ShapeError);
  });

  it("reads a request's review date when it is there and null or absent otherwise", () => {
    const base = sample(pinned.endpoints["POST /api/ide/exception-requests"]!.data, false) as { request: Record<string, unknown> };
    assert.equal(exceptionData(base, "data").request.acceptedRiskReviewDate, undefined);
    assert.equal(exceptionData({ request: { ...base.request, acceptedRiskReviewDate: null } }, "data").request.acceptedRiskReviewDate, null);
    assert.equal(exceptionData({ request: { ...base.request, acceptedRiskReviewDate: "2027-06-11" } }, "data").request.acceptedRiskReviewDate, "2027-06-11");
  });

  it("names no endpoint that decides, approves, rejects or withdraws a request: the editor only asks", () => {
    for (const key of Object.keys(pinned.endpoints)) assert.doesNotMatch(key, /decide|approve|reject|withdraw|apply/i, key);
    assert.deepEqual(Object.keys(pinned.endpoints).filter((k) => k.includes("exception-requests")).sort(), ["GET /api/ide/exception-requests", "POST /api/ide/exception-requests"]);
  });

  it("takes the scan's repo by name alone (a scan is sent once the repository is known), and the reads by repo or remote", () => {
    assert.deepEqual(Object.keys(pinned.endpoints["POST /api/ide/scan"]!.body!["properties"] as object).sort(), ["branch", "files", "repo"]);
    const q = (pinned.endpoints["GET /api/ide/findings"] as unknown as { query: string[] }).query;
    assert.deepEqual([...q].sort(), ["branch", "remote", "repo"]);
    const gate = (pinned.endpoints["GET /api/ide/gate"] as unknown as { query: string[] }).query;
    assert.deepEqual([...gate].sort(), ["remote", "repo"], "a gate rule belongs to the repository, not to a branch");
  });
});

describe("the beta wording", () => {
  it("is the platform's sentence, word for word (app/lib/ide/beta.ts: IDE_BETA and IDE_PRIVACY)", () => {
    assert.equal(IDE_BETA, "The editor extension is in beta: it may change, a check of a saved file answers in about 15 seconds, and what a check finds is shown in the editor and is not a record in Valystrum.");
    assert.equal(IDE_PRIVACY, "A saved file is checked in memory and is not stored.");
  });
});
