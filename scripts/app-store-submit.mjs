// Sends a build that is already uploaded to App Store Connect to Apple's review, through the App Store Connect API.
//
//   node scripts/app-store-submit.mjs --platform IOS|MAC_OS --version 0.1.1 --build 42 [--notes-file notes.md]
//
// Environment: APPLE_API_KEY (key id), APPLE_API_ISSUER, APPLE_API_KEY_P8 (the private key, the contents of the .p8 file).
// APPLE_BUNDLE_ID names the app (default com.zenoova.zephone).
//
// What it does, in order, and it is safe to run again:
//   1. waits for Apple to finish processing the build (version + build number);
//   2. refuses to go on if the export compliance of the build was never answered (that is a legal declaration: it is
//      the owner's, made once in App Store Connect, or for good with ITSAppUsesNonExemptEncryption in Info.plist);
//   3. finds the version page of that platform, or makes it: an editable page with another number (the 1.0 draft) is
//      renamed, none at all makes a new one that is released as soon as it is approved;
//   4. writes the "What's New" text of every language from the release notes;
//   5. attaches the build and submits the page for review.
// A page that is already in review, or approved, is left alone.
import { createPrivateKey, sign } from "node:crypto";
import { readFileSync } from "node:fs";

const API = "https://api.appstoreconnect.apple.com";
const EDITABLE = new Set([
  "PREPARE_FOR_SUBMISSION",
  "DEVELOPER_REJECTED",
  "REJECTED",
  "METADATA_REJECTED",
  "INVALID_BINARY",
  "WAITING_FOR_EXPORT_COMPLIANCE",
]);

const b64 = (x) => Buffer.from(x).toString("base64url");

/** The token the API wants: ES256, valid 15 minutes. */
export function makeToken({ keyId, issuer, privateKey, now = Math.floor(Date.now() / 1000) }) {
  const head = b64(JSON.stringify({ alg: "ES256", kid: keyId, typ: "JWT" }));
  const body = b64(JSON.stringify({ iss: issuer, iat: now, exp: now + 900, aud: "appstoreconnect-v1" }));
  const signature = sign("sha256", Buffer.from(`${head}.${body}`), { key: createPrivateKey(privateKey), dsaEncoding: "ieee-p1363" });
  return `${head}.${body}.${b64(signature)}`;
}

/** A client of the API: `api(method, path, body)` gives the parsed JSON (null when there is none), and throws on an error. */
export function makeClient({ token, fetchImpl = fetch }) {
  return async function api(method, path, body) {
    const res = await fetchImpl(`${API}${path}`, {
      method,
      headers: { Authorization: `Bearer ${token()}`, "Content-Type": "application/json" },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    const json = text ? JSON.parse(text) : null;
    if (!res.ok) {
      const why = (json?.errors ?? []).map((e) => `${e.code}: ${e.detail ?? e.title}`).join("; ") || text.slice(0, 300);
      const error = new Error(`${method} ${path} -> ${res.status} ${why}`);
      error.status = res.status;
      throw error;
    }
    return json;
  };
}

/** Release notes as written for GitHub (markdown), as the plain text the store takes (4000 characters at most). */
export function plainNotes(markdown) {
  const text = String(markdown ?? "")
    .replace(/\r/g, "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/^#{1,6}\s*/gm, "")
    .replace(/(\*\*|__|`)/g, "")
    .replace(/^[ \t]*[-*][ \t]+/gm, "• ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return text.length > 4000 ? `${text.slice(0, 3990).trimEnd()}…` : text;
}

const sleepFor = (ms) => new Promise((r) => setTimeout(r, ms));

/** Waits until Apple has processed the build, and gives it. */
export async function waitForBuild(api, { appId, platform, version, build, timeoutMs = 3600000, intervalMs = 30000, sleep = sleepFor, log = console.log }) {
  const query =
    `/v1/builds?filter[app]=${appId}&filter[version]=${encodeURIComponent(build)}` +
    `&filter[preReleaseVersion.version]=${encodeURIComponent(version)}&filter[preReleaseVersion.platform]=${platform}&limit=5`;
  const started = Date.now();
  for (;;) {
    const found = (await api("GET", query)).data?.[0];
    const state = found?.attributes?.processingState;
    if (state === "VALID") return found;
    if (state === "FAILED" || state === "INVALID") throw new Error(`Apple could not process the build ${version} (${build}): ${state}`);
    if (Date.now() - started > timeoutMs) throw new Error(`the build ${version} (${build}) was not processed in time (last state: ${state ?? "not found"})`);
    log(`waiting for Apple to process the build ${version} (${build}): ${state ?? "not listed yet"}`);
    await sleep(intervalMs);
  }
}

const stateOf = (v) => v.attributes.appVersionState ?? v.attributes.appStoreState;

/** The version page to submit: the one of this number, an editable one renamed, or a new one. null if it is already sent. */
export async function ensureVersion(api, { appId, platform, version, log = console.log }) {
  const list = (await api("GET", `/v1/apps/${appId}/appStoreVersions?filter[platform]=${platform}&limit=50`)).data ?? [];
  const same = list.find((v) => v.attributes.versionString === version);
  if (same) {
    if (!EDITABLE.has(stateOf(same))) {
      log(`the page ${version} (${platform}) is already ${stateOf(same)}: nothing to send`);
      return null;
    }
    return same;
  }
  const draft = list.find((v) => EDITABLE.has(stateOf(v)));
  if (draft) {
    log(`the page ${draft.attributes.versionString} becomes ${version}`);
    return (await api("PATCH", `/v1/appStoreVersions/${draft.id}`, {
      data: { type: "appStoreVersions", id: draft.id, attributes: { versionString: version } },
    })).data;
  }
  log(`making the page ${version} (${platform})`);
  return (await api("POST", "/v1/appStoreVersions", {
    data: {
      type: "appStoreVersions",
      attributes: { platform, versionString: version, releaseType: "AFTER_APPROVAL" },
      relationships: { app: { data: { type: "apps", id: appId } } },
    },
  })).data;
}

/** "What's New" in every language. The very first version of an app has none (the store refuses it): that is not an error. */
export async function setWhatsNew(api, versionId, notes, log = console.log) {
  if (!notes) return;
  const localizations = (await api("GET", `/v1/appStoreVersions/${versionId}/appStoreVersionLocalizations?limit=50`)).data ?? [];
  for (const l of localizations) {
    try {
      await api("PATCH", `/v1/appStoreVersionLocalizations/${l.id}`, {
        data: { type: "appStoreVersionLocalizations", id: l.id, attributes: { whatsNew: notes } },
      });
    } catch (error) {
      if (error.status !== 409 && error.status !== 400) throw error;
      log(`no "What's New" for ${l.attributes.locale}: ${error.message}`);
    }
  }
}

export async function submitForReview(api, { appId, platform, versionId }) {
  const open = (await api("GET", `/v1/reviewSubmissions?filter[app]=${appId}&filter[platform]=${platform}&filter[state]=READY_FOR_REVIEW&limit=5`)).data?.[0];
  const submission =
    open ??
    (await api("POST", "/v1/reviewSubmissions", {
      data: { type: "reviewSubmissions", attributes: { platform }, relationships: { app: { data: { type: "apps", id: appId } } } },
    })).data;
  await api("POST", "/v1/reviewSubmissionItems", {
    data: {
      type: "reviewSubmissionItems",
      relationships: {
        reviewSubmission: { data: { type: "reviewSubmissions", id: submission.id } },
        appStoreVersion: { data: { type: "appStoreVersions", id: versionId } },
      },
    },
  });
  await api("PATCH", `/v1/reviewSubmissions/${submission.id}`, {
    data: { type: "reviewSubmissions", id: submission.id, attributes: { submitted: true } },
  });
}

export async function run(api, { bundleId, platform, version, build, notes, log = console.log, ...wait }) {
  const app = (await api("GET", `/v1/apps?filter[bundleId]=${encodeURIComponent(bundleId)}&limit=2`)).data?.[0];
  if (!app) throw new Error(`no app with the bundle id ${bundleId} in App Store Connect`);
  const appId = app.id;

  const found = await waitForBuild(api, { appId, platform, version, build, log, ...wait });
  if (found.attributes.usesNonExemptEncryption == null) {
    throw new Error(
      `the build ${version} (${build}) has no export compliance answer. Answer it once in App Store Connect (TestFlight, the build, ` +
        "Manage), or put ITSAppUsesNonExemptEncryption in the Info.plist once it is decided: it is a legal declaration, so it is the owner's.",
    );
  }

  const page = await ensureVersion(api, { appId, platform, version, log });
  if (!page) return "already sent";
  await setWhatsNew(api, page.id, notes, log);
  await api("PATCH", `/v1/appStoreVersions/${page.id}/relationships/build`, { data: { type: "builds", id: found.id } });
  await submitForReview(api, { appId, platform, versionId: page.id });
  log(`${platform} ${version} (${build}) is sent to Apple's review`);
  return "sent";
}

function arg(name) {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : undefined;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const platform = arg("platform");
  const version = arg("version");
  const build = arg("build");
  if (!["IOS", "MAC_OS"].includes(platform) || !version || !build) {
    console.error("usage: node scripts/app-store-submit.mjs --platform IOS|MAC_OS --version X.Y.Z --build N [--notes-file file]");
    process.exit(2);
  }
  const { APPLE_API_KEY, APPLE_API_ISSUER, APPLE_API_KEY_P8 } = process.env;
  if (!APPLE_API_KEY || !APPLE_API_ISSUER || !APPLE_API_KEY_P8) {
    console.error("APPLE_API_KEY, APPLE_API_ISSUER and APPLE_API_KEY_P8 must be set");
    process.exit(2);
  }
  const notesFile = arg("notes-file");
  const api = makeClient({ token: () => makeToken({ keyId: APPLE_API_KEY, issuer: APPLE_API_ISSUER, privateKey: APPLE_API_KEY_P8 }) });
  run(api, {
    bundleId: process.env.APPLE_BUNDLE_ID || "com.zenoova.zephone",
    platform,
    version,
    build,
    notes: notesFile ? plainNotes(readFileSync(notesFile, "utf8")) : "",
  }).catch((error) => {
    console.error(`::error::${error.message}`);
    process.exit(1);
  });
}
