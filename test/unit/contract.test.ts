import { strict as assert } from "node:assert";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import {
  ERROR_STATUS, HEADER_CLIENT, HEADER_CONTRACT, HEADER_SUPPORTED, IDE_BETA, IDE_PRIVACY, LIMITS, SPEAKS, TIMEOUT_MS,
  findingsData, packagesData, scanData,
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
    const pm = l["perMinute"] as unknown as Record<string, number>;
    assert.equal(LIMITS.perMinute.filesPerPerson, pm["filesPerPerson"]);
    assert.equal(LIMITS.perMinute.packageChecksPerPerson, pm["packageChecksPerPerson"]);
  });

  it("gives a scan 25 s (the lane answers in about 15 s and the server allows 25 s) and a read 5 s", () => {
    assert.equal(TIMEOUT_MS.scan, 25_000);
    assert.equal(TIMEOUT_MS.read, 5_000);
  });

  const endpoints: Array<[string, string, typeof findingsData | typeof scanData | typeof packagesData]> = [
    ["GET /api/ide/findings", "findings", findingsData],
    ["POST /api/ide/scan", "scan", scanData],
    ["POST /api/ide/packages/check", "packages", packagesData],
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

  it("builds request bodies the platform's request schemas take", () => {
    const scanBody = pinned.endpoints["POST /api/ide/scan"]!.body!;
    const props = Object.keys(scanBody["properties"] as object);
    for (const k of ["repo", "branch", "files"]) assert.ok(props.includes(k), k);
    const files = (scanBody["properties"] as Record<string, { items: { properties: object } }>)["files"]!.items;
    assert.deepEqual(Object.keys(files.properties).sort(), ["content", "path"]);
    const pk = (pinned.endpoints["POST /api/ide/packages/check"]!.body!["properties"] as Record<string, { items: { properties: object } }>)["packages"]!.items;
    assert.deepEqual(Object.keys(pk.properties).sort(), ["ecosystem", "name", "version"]);
  });
});

describe("the beta wording", () => {
  it("is the platform's sentence, word for word (app/lib/ide/beta.ts: IDE_BETA and IDE_PRIVACY)", () => {
    assert.equal(IDE_BETA, "The editor extension is in beta: it may change, a check of a saved file answers in about 15 seconds, and what a check finds is shown in the editor and is not a record in Valystrum.");
    assert.equal(IDE_PRIVACY, "A saved file is checked in memory and is not stored.");
  });
});
