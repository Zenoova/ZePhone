import assert from "node:assert/strict";
import { generateKeyPairSync, verify } from "node:crypto";
import { test } from "node:test";

import { ensureVersion, makeToken, plainNotes, run, waitForBuild } from "./app-store-submit.mjs";

const quiet = () => {};

/** A fake App Store Connect that remembers what it is asked, and answers for one app. */
function fake({ versions = [], build = { id: "B1", attributes: { processingState: "VALID", usesNonExemptEncryption: false } }, whatsNewStatus } = {}) {
  const calls = [];
  const state = { versions: versions.map((v) => ({ ...v })) };
  async function api(method, path, body) {
    calls.push([method, path.split("?")[0], body]);
    if (method === "GET" && path.startsWith("/v1/apps?")) return { data: [{ id: "APP" }] };
    if (method === "GET" && path.startsWith("/v1/builds?")) return { data: build ? [build] : [] };
    if (method === "GET" && path.includes("/appStoreVersions?")) return { data: state.versions };
    if (method === "POST" && path === "/v1/appStoreVersions") {
      const v = { id: "NEW", attributes: { ...body.data.attributes, appVersionState: "PREPARE_FOR_SUBMISSION" } };
      state.versions.push(v);
      return { data: v };
    }
    if (method === "PATCH" && /^\/v1\/appStoreVersions\/[^/]+$/.test(path)) {
      const v = state.versions.find((x) => x.id === path.split("/").pop());
      Object.assign(v.attributes, body.data.attributes);
      return { data: v };
    }
    if (method === "GET" && path.includes("appStoreVersionLocalizations")) return { data: [{ id: "L1", attributes: { locale: "en-US" } }] };
    if (method === "PATCH" && path.startsWith("/v1/appStoreVersionLocalizations/")) {
      if (whatsNewStatus) {
        const error = new Error("not editable");
        error.status = whatsNewStatus;
        throw error;
      }
      return { data: {} };
    }
    if (method === "PATCH" && path.endsWith("/relationships/build")) return null;
    if (method === "GET" && path.startsWith("/v1/reviewSubmissions?")) return { data: [] };
    if (method === "POST" && path === "/v1/reviewSubmissions") return { data: { id: "SUB" } };
    if (method === "POST" && path === "/v1/reviewSubmissionItems") return { data: {} };
    if (method === "PATCH" && path.startsWith("/v1/reviewSubmissions/")) return { data: {} };
    throw new Error(`unexpected call ${method} ${path}`);
  }
  return { api, calls, state };
}

const options = { bundleId: "com.zenoova.zephone", platform: "IOS", version: "0.1.1", build: "7", notes: "Fixes.", log: quiet };
const did = (calls, method, path) => calls.some(([m, p]) => m === method && p === path);

test("a new page is made, filled, linked to the build and sent", async () => {
  const { api, calls, state } = fake();
  assert.equal(await run(api, options), "sent");
  const made = calls.find(([m, p]) => m === "POST" && p === "/v1/appStoreVersions");
  assert.equal(made[2].data.attributes.releaseType, "AFTER_APPROVAL");
  assert.equal(made[2].data.attributes.versionString, "0.1.1");
  assert.ok(did(calls, "PATCH", "/v1/appStoreVersionLocalizations/L1"));
  assert.ok(did(calls, "PATCH", "/v1/appStoreVersions/NEW/relationships/build"));
  assert.ok(did(calls, "POST", "/v1/reviewSubmissionItems"));
  const last = calls.at(-1);
  assert.deepEqual([last[0], last[1], last[2].data.attributes], ["PATCH", "/v1/reviewSubmissions/SUB", { submitted: true }]);
  assert.equal(state.versions.length, 1);
});

test("the editable draft with another number is renamed, not duplicated", async () => {
  const { api, calls, state } = fake({ versions: [{ id: "V1", attributes: { versionString: "1.0", appVersionState: "PREPARE_FOR_SUBMISSION" } }] });
  await run(api, options);
  assert.equal(state.versions.length, 1);
  assert.equal(state.versions[0].attributes.versionString, "0.1.1");
  assert.ok(!did(calls, "POST", "/v1/appStoreVersions"));
});

test("a page that is already in review is left alone", async () => {
  const { api, calls } = fake({ versions: [{ id: "V1", attributes: { versionString: "0.1.1", appVersionState: "WAITING_FOR_REVIEW" } }] });
  assert.equal(await run(api, options), "already sent");
  assert.ok(!did(calls, "POST", "/v1/reviewSubmissions"));
});

test("an unanswered export compliance stops everything before anything is changed", async () => {
  const { api, calls } = fake({ build: { id: "B1", attributes: { processingState: "VALID", usesNonExemptEncryption: null } } });
  await assert.rejects(run(api, options), /export compliance/);
  assert.ok(calls.every(([m]) => m === "GET"));
});

test("the first version of an app has no What's New: it is not an error", async () => {
  const { api, calls } = fake({ whatsNewStatus: 409 });
  assert.equal(await run(api, options), "sent");
  assert.ok(did(calls, "POST", "/v1/reviewSubmissionItems"));
});

test("it waits for the build to be processed, and gives up after the time it was given", async () => {
  let n = 0;
  const waits = [];
  const api = async () => ({ data: [{ id: "B1", attributes: { processingState: ++n < 3 ? "PROCESSING" : "VALID" } }] });
  const found = await waitForBuild(api, { appId: "APP", platform: "IOS", version: "0.1.1", build: "7", sleep: async (ms) => waits.push(ms), log: quiet });
  assert.equal(found.id, "B1");
  assert.equal(waits.length, 2);
  const never = async () => ({ data: [] });
  await assert.rejects(waitForBuild(never, { appId: "APP", platform: "IOS", version: "0.1.1", build: "7", timeoutMs: -1, log: quiet }), /not processed in time/);
  const failed = async () => ({ data: [{ id: "B1", attributes: { processingState: "FAILED" } }] });
  await assert.rejects(waitForBuild(failed, { appId: "APP", platform: "IOS", version: "0.1.1", build: "7", log: quiet }), /could not process/);
});

test("ensureVersion makes the page when there is none", async () => {
  const { api, state } = fake();
  const page = await ensureVersion(api, { appId: "APP", platform: "MAC_OS", version: "0.1.1", log: quiet });
  assert.equal(page.id, "NEW");
  assert.equal(state.versions[0].attributes.platform, "MAC_OS");
});

test("the token is an ES256 JWT that checks with the public key", () => {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const pem = privateKey.export({ type: "pkcs8", format: "pem" });
  const token = makeToken({ keyId: "KEY123", issuer: "ISS-1", privateKey: pem, now: 1000 });
  const [head, body, signature] = token.split(".");
  assert.deepEqual(JSON.parse(Buffer.from(head, "base64url")), { alg: "ES256", kid: "KEY123", typ: "JWT" });
  assert.deepEqual(JSON.parse(Buffer.from(body, "base64url")), { iss: "ISS-1", iat: 1000, exp: 1900, aud: "appstoreconnect-v1" });
  const ok = verify("sha256", Buffer.from(`${head}.${body}`), { key: publicKey, dsaEncoding: "ieee-p1363" }, Buffer.from(signature, "base64url"));
  assert.equal(ok, true);
});

test("release notes become plain text within the limit", () => {
  assert.equal(plainNotes("### Features\n\n- **call**: add [a thing](https://x.y) (abc123)\n\n\n\n### Fixes\n- fix `it`"), "Features\n\n• call: add a thing (abc123)\n\nFixes\n• fix it");
  assert.equal(plainNotes(""), "");
  assert.ok(plainNotes("x".repeat(9000)).length <= 4000);
});
