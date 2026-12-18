import assert from "node:assert/strict";
import { test } from "node:test";

import { msixVersion } from "./msix-version.mjs";

test("the first part is the major plus one and the last part is 0", () => {
  assert.equal(msixVersion("0.1.0"), "1.1.0.0");
  assert.equal(msixVersion("0.1.5"), "1.1.5.0");
  assert.equal(msixVersion("v1.0.0"), "2.0.0.0");
  assert.equal(msixVersion("12.3.4"), "13.3.4.0");
});

test("it keeps going up from one release to the next", () => {
  const order = ["0.1.0", "0.1.1", "0.2.0", "1.0.0", "1.0.1"].map(msixVersion).map((v) => v.split(".").map(Number));
  for (let i = 1; i < order.length; i++) {
    const [a, b] = [order[i - 1], order[i]];
    assert.ok(a[0] < b[0] || (a[0] === b[0] && (a[1] < b[1] || (a[1] === b[1] && a[2] < b[2]))), `${a} then ${b}`);
  }
});

test("it refuses what is not a plain version", () => {
  assert.throws(() => msixVersion("1.2"));
  assert.throws(() => msixVersion("1.2.3-beta"));
  assert.throws(() => msixVersion("70000.0.0"));
});
