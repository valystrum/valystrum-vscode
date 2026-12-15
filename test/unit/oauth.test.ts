import { strict as assert } from "node:assert";
import { createHash } from "node:crypto";
import { request as httpRequest } from "node:http";
import { describe, it } from "node:test";
import { authorizeUrl, clientNameFor, exchangeCode, makePkce, makeState, refreshTokens, registerClient, resourceOf, revokeToken } from "../../src/core/oauth.ts";
import { HttpFailure } from "../../src/core/http.ts";
import { startLoopback } from "../../src/core/loopback.ts";
import { mockHttp, reply } from "./helpers.ts";

const BASE = "https://app.example.test";

describe("PKCE", () => {
  it("makes an RFC 7636 verifier and its S256 challenge", async () => {
    const { verifier, challenge } = await makePkce();
    assert.match(verifier, /^[A-Za-z0-9_-]{43}$/);
    assert.equal(challenge, createHash("sha256").update(verifier).digest("base64url"));
    assert.match(challenge, /^[A-Za-z0-9_-]{43}$/);
    assert.notEqual((await makePkce()).verifier, verifier);
  });
  it("makes an unguessable state", () => {
    assert.notEqual(makeState(), makeState());
    assert.ok(makeState().length >= 32);
  });
});

describe("the authorization address", () => {
  const base = { baseUrl: BASE, clientId: "client-1", redirectUri: "http://127.0.0.1:5555/callback", challenge: "C".repeat(43), state: "st" };
  it("asks for scope ide, the door as the resource, PKCE S256 and a loopback return", () => {
    const u = new URL(authorizeUrl(base));
    assert.equal(u.origin + u.pathname, `${BASE}/oauth/authorize`);
    assert.equal(u.searchParams.get("scope"), "ide");
    assert.equal(u.searchParams.get("resource"), `${BASE}/api/ide`);
    assert.equal(u.searchParams.get("response_type"), "code");
    assert.equal(u.searchParams.get("code_challenge_method"), "S256");
    assert.equal(u.searchParams.get("redirect_uri"), "http://127.0.0.1:5555/callback");
    assert.equal(u.searchParams.get("state"), "st");
    assert.equal(u.searchParams.get("client_id"), "client-1");
  });
  it("with an organisation, goes through the login page of that organisation and back to the consent page", () => {
    const u = new URL(authorizeUrl({ ...base, organisation: "acme" }));
    assert.equal(u.pathname, "/login");
    assert.equal(u.searchParams.get("org"), "acme");
    const back = new URL(u.searchParams.get("callbackUrl")!, BASE);
    assert.equal(back.pathname, "/oauth/authorize");
    assert.equal(back.searchParams.get("scope"), "ide");
  });
});

describe("registration", () => {
  it("registers a public client with a loopback redirect and reads its id", async () => {
    const http = mockHttp(() => reply(201, { client_id: "abc" }));
    const r = await registerClient(http, BASE, "Editor extension (VS Code)");
    assert.deepEqual(r, { ok: true, value: { clientId: "abc" } });
    const c = http.calls[0]!;
    assert.equal(c.url, `${BASE}/api/oauth/register`);
    assert.equal(c.headers!["content-type"], "application/json");
    assert.deepEqual(JSON.parse(c.body!), { client_name: "Editor extension (VS Code)", redirect_uris: ["http://127.0.0.1/callback", "http://localhost/callback"] });
  });
  it("says when the server refuses, is busy or cannot be reached", async () => {
    assert.deepEqual(await registerClient(mockHttp(() => reply(400, { error: "invalid_redirect_uri", error_description: "no" })), BASE, "x"), { ok: false, failure: { kind: "refused", error: "invalid_redirect_uri", description: "no" } });
    const busy = await registerClient(mockHttp(() => reply(429, { error: "too_many_requests" }, { "retry-after": "30" })), BASE, "x");
    assert.deepEqual(busy, { ok: false, failure: { kind: "rate_limited", retryAfterSec: 30 } });
    const down = await registerClient(mockHttp(() => { throw new HttpFailure("network"); }), BASE, "x");
    assert.deepEqual(down, { ok: false, failure: { kind: "unreachable", reason: "network" } });
  });
});

describe("tokens", () => {
  const good = { access_token: "vsi_a", refresh_token: "vsir_a", expires_in: 900, token_type: "Bearer", scope: "ide" };
  it("exchanges a code with the verifier and the resource, and computes the expiry", async () => {
    const http = mockHttp(() => reply(200, good));
    const r = await exchangeCode(http, { baseUrl: BASE, clientId: "c", code: "the-code", redirectUri: "http://127.0.0.1:1/callback", verifier: "v".repeat(43) }, 1_000);
    assert.deepEqual(r, { ok: true, value: { accessToken: "vsi_a", refreshToken: "vsir_a", accessExpiresAt: 1_000 + 900_000 } });
    const c = http.calls[0]!;
    assert.equal(c.headers!["content-type"], "application/x-www-form-urlencoded");
    const form = new URLSearchParams(c.body!);
    assert.equal(form.get("grant_type"), "authorization_code");
    assert.equal(form.get("code_verifier"), "v".repeat(43));
    assert.equal(form.get("redirect_uri"), "http://127.0.0.1:1/callback");
    assert.equal(form.get("resource"), resourceOf(BASE));
    assert.equal(form.get("client_secret"), null);
  });
  it("refreshes with the refresh token", async () => {
    const http = mockHttp(() => reply(200, good));
    await refreshTokens(http, { baseUrl: BASE, clientId: "c", refreshToken: "vsir_old" });
    const form = new URLSearchParams(http.calls[0]!.body!);
    assert.equal(form.get("grant_type"), "refresh_token");
    assert.equal(form.get("refresh_token"), "vsir_old");
  });
  it("reads invalid_grant, invalid_client, a busy server and a broken answer", async () => {
    assert.deepEqual((await refreshTokens(mockHttp(() => reply(400, { error: "invalid_grant" })), { baseUrl: BASE, clientId: "c", refreshToken: "r" })), { ok: false, failure: { kind: "invalid_grant" } });
    assert.deepEqual((await refreshTokens(mockHttp(() => reply(401, { error: "invalid_client" })), { baseUrl: BASE, clientId: "c", refreshToken: "r" })), { ok: false, failure: { kind: "invalid_client" } });
    assert.deepEqual((await refreshTokens(mockHttp(() => reply(429, {}, { "retry-after": "7" })), { baseUrl: BASE, clientId: "c", refreshToken: "r" })), { ok: false, failure: { kind: "rate_limited", retryAfterSec: 7 } });
    assert.deepEqual((await refreshTokens(mockHttp(() => reply(200, { access_token: "x" })), { baseUrl: BASE, clientId: "c", refreshToken: "r" })), { ok: false, failure: { kind: "bad_answer" } });
    assert.deepEqual((await refreshTokens(mockHttp(() => reply(200, "<html>")), { baseUrl: BASE, clientId: "c", refreshToken: "r" })), { ok: false, failure: { kind: "bad_answer" } });
  });
  it("reads any 5xx as a server that cannot be reached, never as an ended grant", async () => {
    for (const r of [reply(502, "<html>Bad gateway</html>"), reply(503, { error: "temporarily_unavailable" }), reply(500, { error: "invalid_grant" })]) {
      assert.deepEqual(await refreshTokens(mockHttp(() => r), { baseUrl: BASE, clientId: "c", refreshToken: "r" }), { ok: false, failure: { kind: "unreachable", reason: "network" } });
    }
  });
  it("revokes by token and client id", async () => {
    const http = mockHttp(() => reply(200, ""));
    assert.equal(await revokeToken(http, { baseUrl: BASE, clientId: "c", token: "vsir_x" }), true);
    assert.equal(new URLSearchParams(http.calls[0]!.body!).get("token"), "vsir_x");
    assert.equal(http.calls[0]!.url, `${BASE}/api/oauth/revoke`);
  });
});

describe("the loopback receiver", () => {
  const issuer = BASE;
  const get = (url: string, headers: Record<string, string> = {}) => fetch(url, { headers, redirect: "manual" });

  it("catches the code of the redirect that carries our state, and closes", async () => {
    const lb = await startLoopback({ state: "S", issuer, timeoutMs: 5000 });
    assert.match(lb.redirectUri, /^http:\/\/127\.0\.0\.1:\d+\/callback$/);
    const res = await get(`${lb.redirectUri}?code=CODE&state=S&iss=${encodeURIComponent(issuer)}`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get("content-security-policy") ?? "", /default-src 'none'/);
    assert.deepEqual(await lb.result, { kind: "code", code: "CODE" });
    await assert.rejects(get(`${lb.redirectUri}?code=2&state=S`), "the port is closed after the answer");
  });

  it("ignores a request with another state and keeps waiting", async () => {
    const lb = await startLoopback({ state: "S", issuer, timeoutMs: 5000 });
    assert.equal((await get(`${lb.redirectUri}?code=EVIL&state=other`)).status, 400);
    assert.equal((await get(`${lb.redirectUri}?code=EVIL`)).status, 400);
    assert.equal((await get(lb.redirectUri.replace("/callback", "/other") + "?state=S&code=X")).status, 404);
    const res = await get(`${lb.redirectUri}?code=GOOD&state=S`);
    assert.equal(res.status, 200);
    assert.deepEqual(await lb.result, { kind: "code", code: "GOOD" });
  });

  it("refuses a request addressed by another name (DNS rebinding)", async () => {
    const lb = await startLoopback({ state: "S", issuer, timeoutMs: 5000 });
    const port = new URL(lb.redirectUri).port;
    const status = await new Promise<number>((resolve, reject) => {
      const req = httpRequest({ host: "127.0.0.1", port: Number(port), path: "/callback?code=C&state=S", headers: { host: `evil.example:${port}` } }, (res) => { res.resume(); resolve(res.statusCode ?? 0); });
      req.on("error", reject);
      req.end();
    });
    assert.equal(status, 400);
    lb.close();
    assert.deepEqual(await lb.result, { kind: "cancelled" });
  });

  it("reports a denial", async () => {
    const lb = await startLoopback({ state: "S", issuer, timeoutMs: 5000 });
    await get(`${lb.redirectUri}?error=access_denied&state=S`);
    assert.deepEqual(await lb.result, { kind: "denied", error: "access_denied" });
  });

  it("refuses an answer from another issuer (RFC 9207)", async () => {
    const lb = await startLoopback({ state: "S", issuer, timeoutMs: 5000 });
    await get(`${lb.redirectUri}?code=C&state=S&iss=${encodeURIComponent("https://evil.example")}`);
    assert.deepEqual(await lb.result, { kind: "denied", error: "issuer_mismatch" });
  });

  it("gives up after its time, and when cancelled", async () => {
    assert.deepEqual(await (await startLoopback({ state: "S", issuer, timeoutMs: 30 })).result, { kind: "timeout" });
    const ac = new AbortController();
    const lb = await startLoopback({ state: "S", issuer, timeoutMs: 5000, signal: ac.signal });
    ac.abort();
    assert.deepEqual(await lb.result, { kind: "cancelled" });
  });

  it("listens on the loopback address only", async () => {
    const lb = await startLoopback({ state: "S", issuer, timeoutMs: 5000 });
    assert.ok(lb.redirectUri.startsWith("http://127.0.0.1:"));
    lb.close();
  });
});

describe("the name the extension registers under", () => {
  // The platform refuses a client_name that carries its brand after folding lookalikes (app/lib/oauth/client-name.ts): i, l, 1 and | read alike.
  const brand = (name: string) => {
    const skeleton = name.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replace(/[i1|!]/g, "l").replace(/[^a-z0-9]/g, "");
    return skeleton.includes("valystrum".replace(/i/g, "l")) || skeleton.includes("continuouscompllance") || skeleton.includes("continuouscompliance".replace(/i/g, "l"));
  };

  it("is neutral: 'Editor extension', with the editor's name when it is a known one", () => {
    assert.equal(clientNameFor("Visual Studio Code"), "Editor extension (VS Code)");
    assert.equal(clientNameFor("Visual Studio Code - Insiders"), "Editor extension (VS Code Insiders)");
    assert.equal(clientNameFor("VSCodium"), "Editor extension (VSCodium)");
    assert.equal(clientNameFor("Cursor"), "Editor extension (Cursor)");
    assert.equal(clientNameFor("Windsurf"), "Editor extension (Windsurf)");
    assert.equal(clientNameFor("Positron"), "Editor extension (Positron)");
  });

  it("never carries the brand, whatever a fork calls itself", () => {
    for (const app of ["Valystrum Code", "Va1ystrum", "VaIystrum IDE", "Continuous Compliance Studio", "Cursor\u200B", "", "x".repeat(500), "Official Valystrum Admin"]) {
      const name = clientNameFor(app);
      assert.equal(brand(name), false, name);
      assert.equal(name, "Editor extension", `an unknown editor is not quoted: ${app.slice(0, 20)}`);
    }
    for (const app of ["Visual Studio Code", "Visual Studio Code Valystrum", "Cursor", "Windsurf", "", "anything"]) assert.equal(brand(clientNameFor(app)), false);
  });

  it("is short, has no control or formatting characters and starts as the platform's own example does", () => {
    for (const app of ["Visual Studio Code - Insiders", "Cursor", "?"]) {
      const n = clientNameFor(app);
      assert.ok(n.length <= 100 && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(n));
      assert.ok(n.startsWith("Editor extension"));
    }
  });
});
