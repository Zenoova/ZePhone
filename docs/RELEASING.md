# Releasing ZePhone

A release is a push to the **`stable`** branch. Everything else is automatic.

```bash
git push origin main:stable        # or merge main into stable
```

`.github/workflows/release.yml` then:

1. reads the **Conventional Commits** made since the last release tag and decides the next version
   (`scripts/next-version.mjs`): `feat` bumps the minor, `fix` and `perf` the patch, a breaking change (`feat!:` or a
   `BREAKING CHANGE:` footer) the major (the minor while the version is still `0.y.z`). `docs`, `chore`, `ci`, `test`,
   `build`, `refactor` and `style` never release on their own: if there is nothing to release, nothing happens;
2. writes the version into `package.json`, `tauri.conf.json`, `Cargo.toml` and the lock files, adds the release to
   `CHANGELOG.md`, and commits that to `stable` as `chore(release): vX.Y.Z`: the application carries the version and the
   tag points at that commit. (The first release is the version the files already carry.)
3. builds every installer from that commit, attaches them to a GitHub Release (notes grouped by Features, Fixes,
   Performance and Breaking changes), and publishes it;
4. calls `.github/workflows/distribute.yml`, which sends the bundle to Google Play (TestFlight and the Mac App Store are
   jobs of `release.yml` itself).

Commit messages therefore matter: `feat(calls): add transfer` and `fix: crash on hang up` make a release, `docs: ...`
does not.

To **test the builds without publishing anything**, run the _Release_ workflow by hand from the Actions tab on any
branch: it builds a draft release, commits nothing and publishes nothing. Give a version to build that one, or leave it
empty to follow the commits.

## What a release produces

| File | Built on | Where it goes |
|---|---|---|
| `.dmg` (Apple silicon only), signed with Developer ID and notarized | macOS | GitHub Release |
| `.msi`, `.exe` (not signed) | Windows | GitHub Release |
| `.msix` (not signed: the Store signs it), built from the `.msi` by `scripts/build-msix.ps1` | Windows | GitHub Release, then the Microsoft Store (first submission by hand) |
| `.deb`, `.rpm`, `.AppImage` (x64 and arm64) | Linux | GitHub Release |
| `.apk` (signed) and `.aab` | Linux | GitHub Release (APK), Google Play (AAB) |
| iOS app | macOS | TestFlight |
| `.pkg` for the Mac App Store (Apple silicon, sandboxed; when `ENABLE_MAS` is on) | macOS | App Store Connect |

## The channels

A channel runs only when its switch is on: a repository **variable** `ENABLE_<CHANNEL>` set to `true`.

| Channel | Switch | Needs | State |
|---|---|---|---|
| GitHub Release | always | – | ready |
| Google Play (production, released at once) | `ENABLE_PLAY` | `GOOGLE_PLAY_SERVICE_ACCOUNT_JSON` | on |
| TestFlight | always (iOS job) | `APPLE_*` secrets | on |
| Microsoft Store (MSIX) | – (by hand for now) | Partner Center account, product `ZePhone` (Store ID `9P1QL4Q2NTDG`) | package built on every release; submitted by hand, see [Microsoft Store](#microsoft-store) |
| Apple review (iPhone, iPad, Mac) | `ENABLE_APP_STORE_REVIEW` | the `APPLE_API_*` secrets; builds from the two jobs above | off until the first version has been sent by hand, see [Apple review](#apple-review) |
| Mac App Store | `ENABLE_MAS` | `APPLE_MAS_APPLICATION_CERTIFICATE`, `APPLE_MAS_INSTALLER_CERTIFICATE`, `APPLE_MAS_PROVISIONING_PROFILE` (see [MAC-APP-STORE.md](MAC-APP-STORE.md)) | off, needs the portal steps |

## Secrets and variables

| Name | Kind | What |
|---|---|---|
| `APPLE_CERTIFICATE`, `APPLE_CERTIFICATE_PASSWORD` | secret | Developer ID Application certificate (`.p12`) |
| `APPLE_SIGNING_IDENTITY` | variable | its name |
| `APPLE_API_ISSUER`, `APPLE_API_KEY`, `APPLE_API_KEY_P8` | secret | App Store Connect API key (notarization, TestFlight) |
| `APPLE_TEAM_ID` | variable | `3RWC6787PS` |
| `APPLE_IOS_DISTRIBUTION_CERTIFICATE`, `APPLE_IOS_PROVISIONING_PROFILE` | secret | iOS distribution certificate and App Store profile |
| `APPLE_MAS_APPLICATION_CERTIFICATE`, `APPLE_MAS_INSTALLER_CERTIFICATE`, `APPLE_MAS_PROVISIONING_PROFILE` | secret | Mac App Store: application certificate, installer certificate (both `.p12`, password `APPLE_CERTIFICATE_PASSWORD`), profile (base64) |
| `APPLE_MAS_APP_IDENTITY`, `APPLE_MAS_INSTALLER_IDENTITY` | variable | their names; optional, read from the certificates when empty |
| `ANDROID_KEYSTORE_BASE64`, `ANDROID_KEYSTORE_PASSWORD` | secret | Android upload key |
| `ANDROID_KEY_ALIAS` | variable | `upload` |
| `GOOGLE_PLAY_SERVICE_ACCOUNT_JSON` | secret | service account that may release to production |
| `ZEPHONE_SENTRY_DSN`, `ZEPHONE_GA_MEASUREMENT_ID` | variable | diagnostics identifiers (see [PRIVACY.md](PRIVACY.md)) |
| `ZEPHONE_GA_API_SECRET` | secret | Google Analytics Measurement Protocol secret |

The signing keys were generated outside the Keychain and are kept in `~/.zephone-signing` on the maintainer's machine:
keep a copy in a password manager, because GitHub never shows a secret again.

## Install, for users

See [INSTALL.md](INSTALL.md).

## Known limits

- Windows installers are **not signed**: SmartScreen warns on first launch.
- The Play upload goes to **production** as soon as it is processed. The first release of the app is made once by hand in the Play Console, and the service account needs the right to release to production. To only test a build, set the variables `PLAY_TRACK=internal` and `PLAY_STATUS=draft`.
- Export compliance: the Info.plist of the iPhone / iPad and Mac builds says `ITSAppUsesNonExemptEncryption` = **true**, because the calls are encrypted (TLS, SRTP) by a library shipped in the app, not only by the system, which Apple's documentation does not count as exempt. It is a declaration of the owner, made here once so that App Store Connect does not ask on every build; change it in `src-tauri/Info.plist` and `src-tauri/gen/apple/project.yml` (and the generated `zephone_iOS/Info.plist`) if it turns out to be wrong. With `true`, Apple may still want the export documents or a compliance code (`ITSEncryptionExportComplianceCode`) for the build before it can be reviewed, which is done by hand in App Store Connect; the Apple review job stops with a message when a build has no answer at all.

## Apple review

`scripts/app-store-submit.mjs`, run by the `apple` job of `release.yml`, sends the builds to Apple's review. It starts once the GitHub release is published and the iPhone / iPad build (or the Mac one) went through, and it does for each platform:

1. wait for Apple to process the build (version and build number of the run);
2. stop with an error if the build has no export-compliance answer;
3. find the version page of the platform: a page with the same number is used, an editable page with another number (the `1.0` draft) is renamed, and when there is none a new one is made, released as soon as it is approved;
4. write "What's New" in every language from the release notes (the first version of an app has none: this is skipped);
5. attach the build and submit the page. A page already in review or approved is left alone.

It is off until the variable `ENABLE_APP_STORE_REVIEW` is `true`. Turn it on after the first version has been sent by hand: that first send is where the export compliance is answered, the age rating and the review details are checked, and the new pages copy them. Never run against Apple's live API from here: the logic is covered by tests with a fake API, not by a real submission, so read the first run's log.

## Microsoft Store

The product `ZePhone` (type _MSIX or PWA app_, Store ID `9P1QL4Q2NTDG`) is reserved in the Partner Center: the reservation is lost
if nothing is submitted within three months of 2026-12-18. The identity that the manifest carries (`scripts/msix/AppxManifest.xml.in`)
is the one of its _Product identity_ page: `Zenoova.ZePhone`, publisher `CN=51FEC9FC-E50F-44EE-A05F-2E51B3C445CF`, display name `Zenoova`.

- The **Windows job** of `release.yml` opens the `.msi` it has just built (`msiexec /a`), puts its files and the manifest in a package
  with `makeappx`, and attaches `ZePhone_<version>_x64.msix` to the release. The package is **not signed**: the Store signs it. A manual run
  builds it too. The step has `continue-on-error`, so a failure does not stop the release.
- The package version is `(major+1).minor.patch.0` (`scripts/msix-version.mjs`): the Store wants the last part to be 0 and the first not
  to be 0, and ZePhone is still 0.y.z.
- The first submission is made by hand (the API cannot create it): Partner Center, product ZePhone, _Start submission_, upload the `.msix`
  of the release, fill the listing (`docs/STORE-LISTING.md`, pictures in `store-assets` slot `7-microsoft-store`), submit. Certification takes
  up to three business days. Updates can then be sent by the `msstore` command-line tool from a workflow.
- **Not verified:** that the package builds on the runner and is accepted by the Store; that the engine (Baresip as a child process), the
  microphone, the network and the keychain work inside an MSIX on a real Windows PC; the start-at-login toggle (writes to the registry are
  redirected inside a package). Try the package on Windows before submitting it.
