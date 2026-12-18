// The version of the Microsoft Store package, from the version of the release.
//
//   node scripts/msix-version.mjs 1.2.3     prints 2.2.3.0
//
// An MSIX version has four parts. The Store keeps the last one for itself and wants it to be 0, and the first one cannot be 0:
// ZePhone is still 0.y.z, so the first part is the major plus one. It stays unique and keeps going up (0.1.0 is 1.1.0.0, 1.0.0 is
// 2.0.0.0), and it is only the number of the package: the application says its own version.
import { pathToFileURL } from "node:url";

export function msixVersion(version) {
  const m = String(version).replace(/^v/, "").match(/^(\d+)\.(\d+)\.(\d+)$/);
  if (!m) throw new Error(`'${version}' is not a version like 1.2.3`);
  const [major, minor, patch] = m.slice(1).map(Number);
  if (major + 1 > 65535 || minor > 65535 || patch > 65535) throw new Error(`'${version}' does not fit in an MSIX version (each part is at most 65535)`);
  return `${major + 1}.${minor}.${patch}.0`;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    console.log(msixVersion(process.argv[2] ?? ""));
  } catch (error) {
    console.error(error.message);
    process.exit(2);
  }
}
