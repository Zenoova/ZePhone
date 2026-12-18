import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

// The export-compliance answer is given once, in the Info.plist of every Apple build (see docs/RELEASING.md), so that
// App Store Connect does not ask for it again. The places that must say the same thing:
const places = ["src-tauri/Info.plist", "src-tauri/gen/apple/zephone_iOS/Info.plist"];

for (const file of places) {
  test(`${file} declares the export compliance`, () => {
    const plist = readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
    assert.match(plist, /<key>ITSAppUsesNonExemptEncryption<\/key>\s*<(true|false)\/>/);
  });
}

test("the iOS project description (the source of its Info.plist) declares it too, with the same value", () => {
  const yml = readFileSync(new URL("../src-tauri/gen/apple/project.yml", import.meta.url), "utf8");
  const ios = readFileSync(new URL("../src-tauri/gen/apple/zephone_iOS/Info.plist", import.meta.url), "utf8");
  const mac = readFileSync(new URL("../src-tauri/Info.plist", import.meta.url), "utf8");
  const value = (text, re) => text.match(re)?.[1];
  const inYml = value(yml, /ITSAppUsesNonExemptEncryption:\s*(true|false)/);
  const inIos = value(ios, /ITSAppUsesNonExemptEncryption<\/key>\s*<(true|false)\/>/);
  const inMac = value(mac, /ITSAppUsesNonExemptEncryption<\/key>\s*<(true|false)\/>/);
  assert.ok(inYml, "missing in project.yml");
  assert.equal(inIos, inYml);
  assert.equal(inMac, inYml);
});
