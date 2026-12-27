# Cardvert Driver (Android app)

The standalone Android app for Cardvert drivers (REQ-343, D177). It ports the web
driver app (`frontend/src/app/driver/`) one to one: same screens, copy, navigation
and error wording. The website stays unchanged.

## Platform

| Item | Value |
|---|---|
| Expo SDK | **58** (`expo` 58.0.26), React Native 0.88.1, React 19.3.0, Hermes |
| Android target API | **36** (Android 16), compile SDK 37, min SDK 24 — the defaults pinned by React Native 0.88.1 (`node_modules/react-native/gradle/libs.versions.toml`) |
| Language | TypeScript 5.9.3, `strict` plus `noUncheckedIndexedAccess` (same as the website) |

Every dependency is pinned to an exact version (`.npmrc` has `save-exact=true`).
Expo-managed native modules use the versions bundled with SDK 58.0.26. The client's
Expo account stores the permanent signing key (see "Release signing") and the Expo Go
preview's updates (see "iPhone preview (Expo Go)"); APK builds do not use EAS, and no
paid service is used.

## Commands

Run these from `driver-app/`. On the shared dev server, run one install or Jest
run at a time.

```sh
npm ci                 # install
npm run typecheck      # tsc --noEmit
npm run lint           # eslint, including the shared-web-imports rule
npm test               # jest --maxWorkers=2
npm run test:coverage  # with the coverage gate
npm run simulate       # headless trip against a real API (see "Trip simulation")
```

## Builds

APKs are built **only in GitHub Actions** (the `android_apk` job in
`.github/workflows/ci.yml`, contract P9). Never run Gradle, `expo run:android` or
`expo prebuild` on the dev server. `npx expo export --platform android` (a JS bundle
only, with no Gradle) can be used to check that Metro resolves everything.

Test builds use a throwaway signing key kept as a GitHub Actions secret (never in
the repo). The real app is signed with the permanent key (see "Release signing").

CI has two jobs, both in `.github/workflows/ci.yml`, and one manual workflow:

- `driver_app` runs on every push and pull request. It installs `frontend/` and then
  `driver-app/` dependencies, and runs `typecheck`, `lint` and `test:coverage`.
- `android_apk` runs on pull requests from this repo and on pushes to `master`. It
  runs `npx expo prebuild --platform android --clean` and then `./gradlew assembleRelease`
  for **arm64-v8a only**, which covers current phones and cuts native build time.
  It uploads `cardvert-driver-preview-<short sha>.apk` as a run artifact, kept for
  30 days. It builds against the Hetzner preview
  (`EXPO_PUBLIC_API_BASE_URL` and `EXPO_PUBLIC_WEBSITE_BASE_URL` =
  `https://terraxmedia.com`) with package ID
  `com.terraxmedia.cardvert.driver.preview`.
- `.github/workflows/driver-app-release.yml` ("Driver app release APK") runs only when
  started by hand (Actions → Run workflow) and refuses any branch but `master`. It
  builds the real app, `com.terraxmedia.cardvert.driver`, against
  `https://terraxmedia.com` with App Links on, signs it with the permanent key, and
  fails unless the signer, package and App Links intent filter are right. It uploads
  `cardvert-driver-<short sha>.apk`, kept for 90 days.

### Release signing

The permanent key for the real app (REQ-348, D179). Every update to the real app must
be signed with it, so it is chosen once.

- The client's Expo account holds the master copy: project `@terraxmedia/cardvert-driver`,
  Android credentials for `com.terraxmedia.cardvert.driver`, default build credentials
  `release`. The key is also in GitHub Actions secrets `ANDROID_RELEASE_KEYSTORE_BASE64`,
  `ANDROID_RELEASE_KEYSTORE_PASSWORD`, `ANDROID_RELEASE_KEY_ALIAS` and
  `ANDROID_RELEASE_KEY_PASSWORD`, and outside the repo on the dev server
  (`docs/account-access.md`, git-ignored, says where and holds the password).
- PKCS12, RSA 2048, alias `cardvert-driver`, subject
  `CN=Cardvert Driver, O=Terrax Media, C=NG`, valid to 2 Dec 2056. Made with OpenSSL.
- Certificate SHA-256 fingerprint (public):
  `BF:D5:61:E6:90:69:D3:6A:CE:17:A2:28:BD:23:AF:BC:B6:FA:CE:EA:C2:FA:BB:47:C3:26:34:8F:EB:23:AE:7E`.
  The release workflow pins it, and the website serves it in
  `/.well-known/assetlinks.json` (`ANDROID_APP_LINK_SHA256_FINGERPRINT` with
  `ANDROID_APP_LINK_PACKAGE=com.terraxmedia.cardvert.driver` on the host).
- Play Store: at enrolment, upload this key as the **app signing key** (Play's "use
  existing key"). If Google makes its own signing key instead, phones that installed
  this APK directly can never take a Play update, and `assetlinks.json` would need
  Google's fingerprint.
- `versionCode` is still 1. Raise it before any Play upload.

### Test signing

**Test only. Never use this key for an APK real drivers install.**

- `plugins/with-release-signing.js` is registered in `app.config.ts`. When
  `CARDVERT_ANDROID_KEYSTORE_FILE` is set at prebuild time, it adds a `release`
  signing config (PKCS12) to the generated `android/app/build.gradle`. That config
  reads the path, passwords and alias from the environment when Gradle runs, so no
  secret is written to disk in the repo. If the template no longer matches, prebuild
  fails instead of signing with the debug key. Without the variable, prebuild leaves
  the template unchanged.
- GitHub Actions secrets: `ANDROID_PREVIEW_KEYSTORE_BASE64`,
  `ANDROID_PREVIEW_KEYSTORE_PASSWORD`, `ANDROID_PREVIEW_KEY_ALIAS` and
  `ANDROID_PREVIEW_KEY_PASSWORD`. The key password equals the store password, as
  PKCS12 requires.
- Runs without the secret (Dependabot, for example) still build but upload nothing.
- The keystore is RSA 2048, valid 30 years (to Nov 2056), alias `cardvert-preview`,
  subject `CN=Cardvert Driver Preview (TEST ONLY)`. It was generated with OpenSSL on
  the dev server and lives outside the repo.
- Certificate SHA-256 fingerprint (test only, not secret):
  `71:B4:FC:16:C9:86:B0:0C:13:8B:08:AA:4C:4F:0E:67:29:E4:69:F5:81:C9:7F:E4:62:0A:A5:72:69:8C:65:B0`.
  `android_apk` fails if the built APK's signer does not match this fingerprint.
- Every test APK is signed with this one key, so each stage's APK installs over the
  last one. The real app uses a different package ID and a stable key.

## iPhone preview (Expo Go)

For testers with only an iPhone (REQ-350). This is a test channel, not an iPhone app:
the pilot stays Android-only (D177).

- The app's JavaScript is published with EAS Update to channel `expo-go` of the
  client's Expo project `@terraxmedia/cardvert-driver`. Testers install **Expo Go**
  from the App Store, sign in to Expo Go with the `terraxmedia` Expo account (iOS
  Expo Go opens only that account's projects), then open
  `exp://u.expo.dev/7b44bb29-9383-4f93-866f-fc46ceaaf2b9?channel-name=expo-go`.
- `app.config.ts` turns EAS Update on only when `CARDVERT_EXPO_GO_PREVIEW=1`. Every APK
  is built with `updates.enabled` false, so an installed Android app never fetches an
  update. The runtime is the SDK's (`exposdk:58.0.0`), which Expo Go needs.
- Republish from `driver-app/` on a committed, reviewed SHA, with `EXPO_TOKEN` from
  `docs/account-access.md`:

  ```sh
  CARDVERT_EXPO_GO_PREVIEW=1 EXPO_PUBLIC_API_BASE_URL=https://terraxmedia.com \
  EXPO_PUBLIC_WEBSITE_BASE_URL=https://terraxmedia.com EAS_UPDATE_SKIP_ENVIRONMENT_CHECK=1 \
  npx eas-cli@27.11.0 update --channel expo-go --platform all --message "<short sha>" --non-interactive
  ```

- Limits: Expo Go has no screen-locked tracking, emailed app links don't open it
  (paste them), and the app has not been tested on an iPhone. Start accepts iOS
  precise location, but Start may still be refused in Expo Go (it depends on Expo Go
allowing background location); try trips with the app open. When the App Store's
  Expo Go moves to SDK 59, the preview stops opening until the app is upgraded.

## Placeholders

All of these are build environment variables, read in `app.config.ts`:

| Variable | Default | Meaning |
|---|---|---|
| `EXPO_PUBLIC_API_BASE_URL` | `https://cardvert.invalid` (placeholder) | API origin. https only, no path; the app adds `/api/v1/...` itself |
| `EXPO_PUBLIC_WEBSITE_BASE_URL` | same as the API origin | Website origin: the host pasted and App Links email links must use, and the website pages the app still opens (see below). https only |
| `CARDVERT_ANDROID_PACKAGE` | `com.terraxmedia.cardvert.driver.preview` | Package ID. The only other allowed value is `com.terraxmedia.cardvert.driver`, for the real app |
| `CARDVERT_ANDROID_APP_LINK_SHA256_FINGERPRINT` | blank (App Links off) | The stable signing key's SHA-256 certificate fingerprint (`AA:BB:…`). Only when set does the build add the App Links intent filter (`/apply` and `/driver-account-setup` on the website host, `autoVerify`); the website must then serve the same fingerprint (`ANDROID_APP_LINK_SHA256_FINGERPRINT`, see "App Links") |

Unset or invalid values never fall back to http. A non-https origin fails the
build, and the app refuses to start without https hosts. The app name is
"Cardvert Driver". The icon is the website's `frontend/public/icons/driver-512.png`.

## Android hardening

These are set in `app.config.ts`:
- `allowBackup=false`.
- `usesCleartextTraffic=false`, set by a small config plugin so a template default cannot re-enable it.
- Only these permissions: fine and coarse location, foreground service, foreground-service location, post notifications.
- Blocked permissions: background location (not needed, see "Tracking"), boot completed (restart after reboot is a non-goal), external storage, system alert window and vibrate.
- The `expo-location` (foreground service on, background location off) and `expo-task-manager` config plugins are declared.

## Shared web code

Pure website modules are **imported, never copied** (contract P2, §11 item 17):

- `@web/*` maps to `../frontend/src/*` in `tsconfig.json` (`paths`), `metro.config.js` (`resolveRequest`) and `jest.config.js` (`moduleNameMapper`). The website's own `@/*` alias is mapped the same way, so shared files that use it still resolve.
- Metro `watchFolders` covers only `frontend/src/lib`, `frontend/public/brand` and `frontend/public/icons`.
- Bare imports inside shared files (for example `zod` in `route-params.ts`) resolve from the app's own `node_modules` when `frontend/node_modules` is not installed: Metro uses `nodeModulesPaths`, Jest uses `modulePaths` and TypeScript uses `paths`. CI may also install the website's dependencies; versions match (`zod` 4.6.6).
- API types come from `frontend/src/lib/api/schema.d.ts`. No second copy is generated.
- **Lint rule `cardvert/shared-web-imports`** (`eslint-rules/`): app code may import website code only from `frontend/src/lib` (and images in `frontend/public`). The rule follows every shared file's own imports and fails if any of them reaches `next/*`, `server-only`, `react` or `react-dom`, or leaves `frontend/src/lib`.

`trip-evidence.ts` needs `crypto.subtle.digest("SHA-256")`, which Hermes lacks.
`src/shims/crypto-subtle.ts` provides exactly that, backed by `@noble/hashes`.
`index.ts` installs it before anything else, and so does Jest's setup file.
`__tests__/trip-evidence-shim.test.ts` reproduces
`frontend/src/lib/trips/trip-evidence-v2-vectors.json` through the shim. It also
cross-checks multi-point, null and `-0` batches against the same web module under
Node's WebCrypto. `src/evidence/self-check.ts` is the on-phone version of that check.

## Session

`src/session/` (contract P4, P5, §11 items 5 and 6). The screens use it through
`useSession()` and never see the token.

- The access token is kept only in secure storage (`expo-secure-store`). The password is used for one request and never stored.
- Non-driver accounts are refused: the API answers `DRIVER_APP_ONLY` on the app's route, and the app also checks the role itself.
- **One refresh routine** for the screens and the background task. It runs when under 20 minutes remain, at most once per 5 minutes, and not when the token already runs to the 12-hour cap. A network failure keeps the token. A 401, a suspended or non-driver account, or the cap clears it.
- Every change of credential (sign-in, sign-out, password change, account switch) runs under one lock, and a reply is applied only if it belongs to the token that asked.
- **Lapse mid-trip:** the token is cleared but the driver stays the owner of the trip data. Recording continues, an alerting notification says "Sign in to keep sending your trip", and uploads resume when that same driver signs in.
- **Another account:** it can sign in over another driver's trip data only after `confirmAccountSwitch()`, which removes that data and its key.
- **Sign-out** follows the website: only a confirmed reply counts as signed out everywhere, and a failed request changes nothing. It is refused during a trip or with unsent points.
- `PASSWORD_CHANGE_REQUIRED` from any call puts the session in `must_change_password`. Recording continues; uploads wait.
- **Password reset** is paste-only. `link-parser.ts` accepts only https, the configured website host, the exact route and the expected fragment key, then clears the clipboard if it still holds the link. Apply reads a pasted application link the same way (`APPLICATION_LINK`, through `useEmailLinks()`), and Account setup reads the set-up link with `ACCOUNT_SETUP_LINK` (`src/session/account-setup.ts`).

## Tracking

`src/engine/` is the website's tracker without the drawing (contract P8, §11 items
7 to 11). Hashes and manifests come from `frontend/src/lib/trips/trip-evidence.ts`;
schemas, error codes and messages from `trip-protocol.ts`; the upload rhythm from
`tracking-presentation.ts`. All are imported, none copied.

| File | What it is |
|---|---|
| `ping-queue.ts` | The web queue's rules on SQLite: numbering, frozen batches, receipt checks, the End boundary, adopting server receipts |
| `crypto.ts` | AES-256-GCM (`@noble/ciphers`) under a per-driver key held in secure storage |
| `store.ts` | The small storage interface, and the in-memory store Jest and the simulation use |
| `trip-api.ts` | The trip calls, matching `frontend/src/app/driver/actions.ts` |
| `fix-mapping.ts` | Fix → point, as the web tracker maps it |
| `sync-engine.ts` | Start, upload loop, End, reconcile, recovery, single writer |
| `copy.ts` | Every line the engine can show, marked as web, adapted or app-only |

`src/storage/sqlite-queue-store.ts` is the SQLite store (WAL, `synchronous = FULL`,
one write transaction at a time). Jest runs its SQL on Node's SQLite.

**One writer.** The screens and the background task use the same runtime
(`src/runtime/app-runtime.ts`), so one queue object writes, one mutation at a time,
each as one SQLite transaction. Trips are started with `metadata.client = "android"`
and a `start_request_id`, so a phone recognises its own Start when the reply is lost.

**One lane.** Everything in the engine that reads and then changes which trip the
phone is on, whether the trip is this phone's, or what is queued and sent for it runs
as a step in one lane (`inLane` in `sync-engine.ts`): opening, the recovery pass,
Start, "Resume trip", End with its repair and
reconcile, every upload (the clock's, the one a location update asks for, a caller's)
with the conflict handling and the clearing that go with it, moving to another trip
or off one, saving a stop, and sign-out. Steps run one at a time, in the order they
were asked for, and a step keeps its turn while it waits for the server. So no step
can find a trip half moved, half cleared or half renumbered by another one. While a
slow step holds the lane, one clock tick and one location-update upload wait behind
it, not one for every tick and fix that arrived meanwhile.

Three rules keep the lane from locking up, or from holding the driver up.

A step never waits for another step: only the engine's public entry points queue
one, and everything they run calls the rest directly.

Every wait on the server or on the recorder inside a step ends:

- Each API call the app makes has a 30-second limit (`fetchWithTimeout` in
  `src/api/fetch-timeout.ts`, set where the client is built in `app-runtime.ts`), and
  a request that runs out of time is handled as one that failed. React Native's
  `fetch` answers only once the whole reply has arrived, so on the phone the limit
  covers the body too.
- Each call to the recorder (its settings check, start and stop) has a 10-second
  limit (`serialRecorder` in `src/engine/recorder.ts`), and one that runs out is
  handled as a call that failed. A settings check with no answer records no fault
  against an open trip, and refuses Start and "Resume trip" with "Cardvert couldn't
  start tracking on this phone". A start with no answer shows the same line and
  switches nothing off (see "The recorder" below). A start that ran out while it was
  still waiting for its turn is not made at all. A stop with no answer is still made
  when the phone gets to it.
- Storage has no limit (SQLite for the queue, and secure storage for the queue's key
  and the session), and a step waits for it. A write that was reported as failed but
  then landed would leave the phone's saved record ahead of what the app believes:
  a frozen End or a renumbered batch saved after the app had said it was
  not. Every later write queues behind it in any case. So while storage does not
  answer, nothing is recorded, sent or ended, and the app waits.

No step's work grows with the backlog. An upload sends one batch in its turn, and
none while something the driver tapped (Start, "Resume trip", End or sign-out) is
waiting for the lane. A confirmed Sign out counts
from the tap itself (`signOutAsked`), while it still waits for the app to finish
starting or for the credential lock, before it reaches the lane, and through its own
step there: its look at the server for an unanswered Start sends no batch either, so
sign-out decides on what the phone still holds. What is left is sent
in later turns, each queued at the back of the lane when the one before it has ended
(`finishUploads` in `sync-engine.ts`). So a tap waits for the one batch that was
already on its way and for nothing more of the backlog, and a recovery pass sends
one batch, not one for each trip it visits. End is the exception: it sends everything
that is left in its own step, because it decides on what was delivered.

A fix does not wait for the lane. It is written to storage as it arrives, by its own
writer, in arrival order. A step can wait on several 30-second requests, and a fix
kept only in memory for that long would be lost if Android killed the app. That
write cannot change who owns a trip or what is sent: it adds one point to those
waiting and touches no batch, batch number, receipt, flag or End. A point can be sent
only once an upload has cut it into a batch, and the upload is a step. Two other
single writes stay outside the lane for the same reason: the note of a lost
permission, and clearing a notice. If any of them fails, the phone is marked as
unable to save in that same moment, and `send` (below) reads that as a request leaves.

A fix does not wait for the server either. When a location update starts the app
after Android killed it, the fix is saved as soon as the saved session has been read
and the queue is open. Which trip it is for, and whether that trip is this phone's,
come from the saved records alone at that point. Asking the server about the trip
follows, as a step in the lane.

Whether a delivery of fixes may be saved is settled as it arrives: it is for the trip
the phone is on at that moment, and only if that trip is this phone's and is being
recorded here then. The same is asked again as each point is written.

**The recorder.** The app keeps three things apart: whether the phone should be
recording, what it last asked the phone to do, and whether a fix has shown that the
phone is recording. Nothing else is remembered about the recorder.

1. *Should it be recording?* That is read from the trip, never stored (`wanted` in
   `sync-engine.ts`). The phone should be recording exactly while it is on a trip that
   is its own, that is open here (no End asked for or frozen, not stopped for another
   device or a stopped job), and it can save. It is the same question as whether a fix
   may be saved.
2. *When is the recorder switched off?* When the answer to 1 turns to no: the driver
   asks for End, the trip ends or the phone leaves it, the trip turns out to be
   another device's, the phone stops it, or the phone can't save. There is one more
   case: the phone's own settings say precise location is no longer allowed, because
   only precise fixes are recorded. A fix that arrives with no trip open also switches
   the recorder off. The recorder is never switched off because fixes are late, because
   a start failed or was refused, or because of what the screen says. In particular,
   opening the app never switches off a recorder that an earlier run of the app left
   on: it may be recording the trip.
3. *When does the app say "Tracking"?* Only on proof. Proof is a saved fix whose own
   time (the time the phone took it, not the time it was saved) is later than the last
   thing this run of the app asked of the recorder (`proofAtMs`, `asked`). The app
   says "Tracking" while the newest such fix is less than 15 seconds old. After a
   start the phone made, it also says "Tracking" for the first 15 seconds, so a slow
   first fix does not flash "Resume trip". Otherwise it offers "Resume trip". If the
   last start failed (refused, not answered in 10 seconds, or the phone would not say
   whether it was ready), it also shows "Cardvert couldn't start tracking on this
   phone", and that line stays until a fix proves the recorder is recording. A fix the
   phone took before the refusal does not count, however late it is saved.
4. *When is that worked out?* On every change of the engine's state, on every saved
   fix, on every tick of the app's 5-second clock, on every recovery pass, and when
   the app comes on screen (`patch`, `showRecording`). It only changes what the screen
   says, so it needs no knowledge of whether the app is on screen. A driver who stays
   on the trip screen sees "Resume trip" at most 20 seconds after the last proving
   fix was taken (15 seconds, plus up to 5 for the clock), or 20 seconds after a start
   that brought no fix.
5. *What does "Resume trip" do?* It asks the phone for one start, every time, whatever
   the app believes about the recorder (`beginCapture`). A tap made while a "Resume
   trip" is waiting or under way joins that one and asks the phone for nothing, however
   it ends; the next tap after it has ended asks again (`resume`).

Why a start is always made, and why a failed one switches nothing off: the location
task stays registered with Android from a start until a stop, and Android keeps the
registration when the app's process dies. Registered is not recording. When Android
restarts the process while the phone's Location is off, it restores the registration
and asks for no fixes (`LocationTaskConsumer.kt` `startLocationUpdates` returns when
no provider is available), and nothing asks again when Location comes back. On a
registered task a start keeps the one registration and its one consumer, makes the
location request again and brings the tracking notice back (`TaskService.java`
`registerTask`, `LocationTaskConsumer.kt` `setOptions`). So the app never asks whether
the task is registered: the answer would decide nothing. And Android refuses a start
while the app is off screen before it touches the recorder, so switching off after a
refusal would end the recording of a trip that is under way.

A start that was not answered in 10 seconds may still end on the phone later. While
the trip should be recorded, that is what was asked for: it is left on, and its first
fix shows the trip as recording. Once the trip should no longer be recorded, the
switch-off asked for then is made after that start has ended, so the recorder is
never left on behind an ended trip.

The recorder takes its calls one at a time, in the order they were asked for
(`serialRecorder`), for the engine and the runtime alike. A slow switch-off can
therefore never end after a newer Start and leave the recorder off while the trip
should be recorded. A switch-off that had to wait is not made if recording has been
asked for again by the time its turn comes.

The 15-second rule compares a fix's own time with the phone's clock, as the rule that
drops a cached fix from before recording was switched on already does. On a phone
whose clock is far from the time its fixes carry, the app can offer "Resume trip"
while fixes are being saved. That only affects what the screen says: nothing is
switched off, and no fix is lost.

**One phone per trip.** A trip belongs to the phone that started it (the owner's rule,
29 November 2026). The phone records, clears, renumbers and sends only for a trip its
saved record says is its own: one it started, including a Start whose reply was lost.

Any other phone signed in as that driver only shows that the trip is running
elsewhere, with "This trip is being recorded on another device". On that phone:

- nothing is recorded: the recorder is switched off, and a fix that still arrives is
  dropped, not kept for later;
- nothing is sent for the trip: no update, no End and no reconcile;
- End is drawn but can't be tapped, and Start is not offered while the trip runs;
- there is no way to take the trip over.

That phone asks the server whether the trip is still open when the app is opened and
once a minute while it runs. Once the trip is over it shows no trip, and Start is
offered again.

The same holds when the phone's saved state names a trip but no saved record says the
trip is this phone's, and for the phone that started a trip once the app has been
reinstalled on it: its record of the trip went with the old install. Such a trip is
ended from wherever it is still being recorded, or by the server after 2 hours with
no location.

The server decides what counts towards a trip, by its existing rules. The app adds no
rule of its own to that, and the website's driver tracker is unchanged.

A batch-number conflict means the server already holds, from another device, a number
this phone gave to a batch the server does not hold from it: one still waiting to be
sent, or one the server refused for good, which the phone keeps only to declare at
End. The phone can meet one in an upload (the server refuses the batch) or in End (the
server refuses the End, and repairing it finds the number taken). The first conflict
on a trip is settled by adopting the server's receipts and moving the batch to the
next free number. That move is counted on the trip in the same write that makes it,
whichever of the two made it and whichever kind of batch moved. A second conflict is
taken to mean another device is recording the trip: the phone stops recording with
"This trip is being recorded on another device", and an End repair that would move
any batch on a trip that has already had one moved is not made. A repaired End that
the server refuses as a mismatch again is a second conflict too: the server's
evidence changed after its receipts were read. The trip stops, and the End is not
sent a third time.

A batch is given a new number only on the trip the phone is on, owns and has not
stopped, and only once per trip (`renumberCheck` in `sync-engine.ts`). Meeting the
conflict, reading the server's receipts and moving the batch are one step in the
lane, so the phone cannot move off the trip, or stop it, in between. A conflict for a
trip the phone is no longer on stops that trip at once: nothing of it is renumbered.

Once a phone has stopped like this, it sends nothing more for the trip (no update, End
or reconcile) for as long as the app keeps running, and after the trip seals. The
points it had not delivered are deleted in the same write that saves the stop; a
batch the server had refused for good stays on the phone, never sent, until the
trip's record goes. Once that write is made, the stop also holds across restarts.
If the write fails, the stop is kept in memory and saved later, and still nothing is
sent. A phone stopped like this stays stopped for that trip: it cannot carry the trip
on, and the trip is ended from the device that is recording it.

A stop that could not be saved is lost if the app is closed. So a new run of the app
takes nothing on trust. Before it sends anything for a trip (`clearToSend`):

- the trip's saved record must carry no stop and must say the trip is this phone's,
  and the phone must make one successful write. A phone that can read its storage but
  not write to it sends nothing;
- a trip with a frozen End, or one the phone is no longer on, must still be open on
  the server, or have been closed there with this phone's own End. If it ended some
  other way, the End is never sent again and what the phone held is deleted;
- on a trip that has had a batch moved, the server's receipts must show no other
  device at the number of any batch this phone still has waiting to be sent, has kept
  after the server refused it for good, or has declared in its frozen End, whether
  that batch was ever sent or not. If they do, the phone stops as above. A frozen End
  on such a trip is checked this way every time it is sent again, not once per run:
  a batch the server refused for good is never uploaded, so no upload would meet
  another device at its number;
- the trip the phone's saved record names as its open trip must be named by the
  server too. Opening the app asks the server which trip is open before it uploads.
  An upload that comes before that answer (on the upload clock, or from a location
  update that woke the app) reads that one trip's state first, and sends only if the
  trip is still open.

If the server can't be read for any of these answers, nothing is sent until it can.
A trip the server has named as the open one in this run of the app, with no frozen
End and no moved batch, needs no other answer and uploads straight away.

When the server names a different open trip, or says none is open, the phone leaves
the trip it was on. It is off that trip, and knows whether the new one is its own,
before it waits for anything else (the recorder is switched off after that). From
that step nothing more is sent for the trip it left until it has been cleared again,
as an earlier trip, in the way above, and none of its batches is renumbered. The
phone saves that it has left, so a new run does not come back on that trip. If that
can't be saved, the last check in the list still holds the trip back after a
restart. When the phone finds another device's trip open while it is ending its own
(with no End frozen yet), it moves on to that trip in the same way, and records
nothing for it.

The three requests that add to a trip, end it or settle it (update, End, reconcile)
are made in one place (`send` in `sync-engine.ts`). It refuses
while another device owns the trip, while the trip is not known to be this phone's,
while the trip is not cleared, and from any failed write until the phone is seen to
save again. The queue reports every failed
write to the engine itself (`onWriteFailed`), so it counts whichever part of the app
made it: a point, a note of a lost permission, a notice, or a finished trip's
deletion. The check is made twice: before the request is built, and again by the API
client (`guardedBy` in `src/api/client.ts`) in the same step as the request is
handed to the phone's network layer, after the sign-in token has been read. A
request that fails the second check is not sent. What the app cannot do is recall a
request that has already left.

An upload that already has its turn in the lane also finishes on what the phone knew
when it began: the phone learns that the server has named another trip only in the
step after it. What the server does with such a request is the server's decision, by
its existing rules.

**Screen-off recording.** `src/tracking/capture.ts` starts `expo-location`
background updates into a task (`location-task.ts`) with a foreground service and the
ongoing notification "Tracking your trip": time only, about every 5 seconds, no
distance filter, high accuracy.

**Permission finding.** In expo-location 58.0.22, `startLocationUpdatesAsync`
with the `foregroundService` option requires only the foreground location permission
("While using the app"), the manifest's foreground-service permissions, and the app
being on screen when it starts (`LocationModule.kt`: "As a user-initiated foreground
service with notification, this does NOT require the background location
permission"). Background location is required only without that option. So the app
never requests "Allow all the time" and the manifest blocks it.

- Start and Resume are refused, with plain reasons, when precise location, notifications or the phone's location switch are off. Approximate-only location is refused.
- The service is started only from the visible Start or "Resume trip" flows. After the process dies, opening the app offers "Resume trip" until a fix arrives, and leaves a recorder the old process left registered as it is while the trip should be recorded. A registration alone never shows the trip as recording, and the recorder is switched off only when the trip should no longer be recorded, or the phone's settings no longer allow precise location (see "The recorder").
- A permission, GPS or notification loss mid-trip is remembered on the trip, shown on the next open, and makes the trip not complete. The write that freezes the End reads the trip's record again, so a loss saved after the driver was asked "End trip?" still makes that End not complete. A loss noted while that write is under way is not saved yet, so the write also asks the engine for it as the frozen End is handed to storage.
- End freezes the manifest. A frozen End survives a restart and is retried before any upload.
- A trip's data leaves the phone only once the server's outcome is final: sealed, finally judged incomplete, or ended by the server. Never when it is merely ended.
- Nothing with coordinates, tokens or bodies reaches the logger. There is no crash reporting.

## Trip simulation

`scripts/simulate-trip.ts` drives the real session, queue, engine and evidence
modules, with no screens and no phone, against a real API: sign in → current job →
Start → batches with a forced retry and a lost reply → the driver signs in on a
second phone, which must only show that the trip is running elsewhere → End on the
first phone → the second phone comes back and restarts, and must have sent nothing
→ reconcile. It prints each batch's server
`payload_hash` beside the web `batchPayloadHash` of the bytes sent, checks the
manifest root, and ends with `RESULT: PASS` or `RESULT: FAIL`.

```sh
SIM_API_BASE_URL=http://127.0.0.1:8000 SIM_EMAIL=driver@example.com SIM_PASSWORD='…' npm run simulate
```

The driver needs an active job with approved installation photos and no open trip.
Plain http is accepted here only: the script maps the app's https placeholder origin
to the given URL. It sends `X-Cardvert-Native-Client` as the edge would; set
`SIM_NATIVE_HEADER=0` to leave it out. `__tests__/simulate-trip.test.ts` runs the same
script against the fake API.

## Layout

```
src/api/         typed client (openapi-fetch + web schema), UUID path checks, logout, error → message, request time limit
src/config/      runtime host config (from app.config.ts `extra`)
src/log/         the only logger: event name + allowlisted scalar fields (no tokens, coordinates, bodies, URLs)
src/shims/       crypto.subtle.digest shim
src/evidence/    on-phone evidence self-check
src/session/     session, token timing, link parser, password reset
src/engine/      queue, encryption, trip calls, fix mapping, sync engine (no native imports)
src/storage/     SQLite queue store
src/runtime/     the one runtime (session + engine), its Expo wiring, and the screen hooks
src/tracking/    location task, foreground service, alert notifications, phone check
src/platform/    Expo bindings: secure storage, SQLite, randomness, clipboard
src/theme/       tokens from frontend/src/app/globals.css (drift-tested), fonts
src/components/  Button, Panel, Notice, Field, Text, Icon, BrandWordmark (ports of the web components)
src/navigation/  root stack, driver portal tabs, header, tab bar, the /driver website link
src/profile/     Profile's reads and saves, and the document upload transport (stage 2's presigned flow, PDFs too; with the application token for Apply)
src/apply/       Apply's calls (no bearer, token in the body only) and the in-memory hand-over of an application link
src/screens/     the ported screens (below) and their app-only wording (app-copy.ts)
scripts/         headless trip simulation
```

Jest enforces **90% line coverage** on each file in `src/engine/**` and
`src/session/**` (`jest.config.js`).

## Screens that were on the website

Every driver screen is native now; the only website link left is a notice or job
link to a `/driver` page the app doesn't have, which opens the website driver app
(`src/navigation/web-links.ts`, built from `EXPO_PUBLIC_WEBSITE_BASE_URL`).

Since stage 2 the Jobs tab is native (`src/screens/JobsScreen.tsx`), and every
link to `/driver/assignments` opens it; `?assignment_id=` shows that one job, and a
`#photos-…` anchor is ignored because the job with a photo task is listed first.

Since stage 3 the Earnings tab is native (`src/navigation/EarningsTab.tsx`: the daily
list, and a trip's earnings above it so Back returns to the list), and every link to
`/driver/earnings` or `/driver/earnings/trips/{id}` opens it (a trip link whose id is
not a UUID goes to the website). Profile shows the website's "Your history" natively.

Since stage 4 Help and the notification bell are native. The header's Help link, a
held day's "Help" and every link to `/driver/help` or `/driver/help/{id}` open Help
inside the portal (`src/navigation/HelpTab.tsx`: the list, and a conversation above
it; Help is a route of the tab navigator that the tab bar does not draw, so no tab
is lit, as on the website). The bell opens the website's notification panel
natively (`src/notifications/`); a notice's "Open" link goes through the same link
rules. Profile is native too, so Home's and Track's Profile links, a journey step's
link to `/driver/profile` and Change password's "Back to Profile" open the Profile
tab; Change password opens inside the portal from "Your details".

Since stage 5 Apply is native: Sign in's "Apply to drive" opens it, and the
driver agreement ("Read the full agreement", on Apply and on Profile) opens inside the
app over the form, so nothing typed is lost.

## App Links

`/apply` and `/driver-account-setup` links from Cardvert emails can open in the app,
never `/reset-password` (staff and advertiser reset emails share it). They are on only
in the release build (see "Release signing"): with `CARDVERT_ANDROID_APP_LINK_SHA256_FINGERPRINT`
unset no intent filter is emitted, and the website's `/.well-known/assetlinks.json`
answers 404 while its `ANDROID_APP_LINK_SHA256_FINGERPRINT` is blank. The test APK
has no App Links, so there the links are pasted. `src/navigation/app-links.tsx` sends an opened link
through the same parser as a pasted one, hands only its token to the screen in memory
(`application-link.ts`, `account-setup.ts`), reads the launch link once per process,
and drops a link opened while a driver is signed in.

## Screens

`src/navigation/RootNavigator.tsx` picks the screens from the session status alone:
`loading` shows a splash; `must_change_password` shows only Change password;
`active` shows the portal; `lapsed` keeps the portal (with a "Sign in to keep sending
your trip" banner that opens Sign in) while a trip is on the phone; everything else,
including a non-driver account ("This app is for Cardvert drivers."), shows Sign in.

| Screen | Web source | Notes |
|---|---|---|
| Sign in | `app/login/` | Also the other-driver removal confirmation and the lapse messages. No decorative map backdrop, no demo sign-in |
| Forgot password | `app/forgot-password/` | Adds "Paste the link from your email" |
| Reset password | `app/reset-password/` | Paste-only (contract §11 item 6) |
| Change password | `app/driver/change-password/`, `lib/auth/change-password-action.ts` | Sign out lives here, as on the web. Opened from Profile's "Your details"; a voluntary change returns to Home, "Back to Profile" to Profile |
| Home | `app/driver/(portal)/page.tsx` | Reads `/me`, `loadCampaignJourney`, `loadDailyEarnings`; job areas without artwork or map |
| Track | `app/driver/(portal)/track/` | `TripTracker.tsx` draws `useTrip()`; End asks inline instead of the browser's confirm box |
| Phone check | `app/driver/(portal)/capabilities/` | Native checks (contract P1) |
| Tracking setup | none (app only) | Location "While using the app", notifications, battery settings |
| Earnings | `app/driver/(portal)/earnings/page.tsx` | Reads `/me`, then `loadDailyEarnings`; figures from `presentEarningsPage` |
| Trip earnings | `app/driver/(portal)/earnings/trips/[tripId]/` | Reads `/me`, then `loadTripEarnings`; `presentTripEarnings`, `presentFraudHold`; dispute rules from `lib/driver/earnings-views.ts` |
| Help | `app/driver/(portal)/help/page.tsx`, `components/complaints/complainant-pages.tsx`, `forms.tsx` (driver side) | Reads the active job, the complaints and the reference options; rules and wording from `lib/complaints/`. A select is a field that opens its options as a list (`ChoiceField`). Phone setup uses the app's Phone check line instead of "Add Cardvert to your Home Screen". A failed send keeps the typed message |
| Support conversation | `app/driver/(portal)/help/[complaintId]/page.tsx`, `ComplaintConversationPage` | Read again after a reply, as the website's `revalidatePath` does |
| Notification bell and panel | `components/notifications/notification-center.tsx` (compact, as the /driver header uses it) | One feed for the portal (`NotificationCenterProvider`, keyed by driver). Count every 45 s only while the app is in the foreground, online and signed in; list only while open; paging rules from `lib/notifications/notification-feed.ts`. No push |
| Profile | `app/driver/(portal)/profile/page.tsx`, `profile-form.tsx`, `document-renewals.tsx`, `phone-verification.tsx`, `components/driver/bank-picker.tsx`, `driver-agreement.tsx` | Reads `/driver/profile`, cars, jobs and the ledger (one-row pages for server totals) and the summary; "No driver profile yet" hides "Your history"; hidden while offline. Details save with `PATCH /driver/profile` (`profileSchema` from `lib/driver/profile-views.ts`). Renewals (`lib/driver/document-renewals.ts`) send only what was asked for; files from the camera or the phone's files (PDF, JPEG, PNG or WebP) are checked against the purpose's limit before upload (`lib/files/document-upload.ts`). NIN and bank details stay in the form only and are cleared after a send and on leaving; camera copies are deleted, a picked file is read in place (a file whose size isn't reported is copied into the app's cache and deleted like a camera photo). A phone code shows only while the app is in the foreground on Profile. The full agreement opens inside the app (`DriverAgreement`) |
| Apply | `app/apply/page.tsx`, `application-journey.tsx`, `application-forms.tsx`, `actions.ts`, `lib/apply/application-rules.ts`, `lib/apply/continuation.ts` | The three steps, and "Email me a link" for someone who already applied. The link from the email is pasted ("Paste the link from your email") and read by `link-parser.ts`; only its token is kept, in the screen's memory, sent only in request bodies with no bearer, and forgotten on expiry and on leaving Apply. Shows the website's states: details or car form, changes needed, in review, link not available |
| Your details (Apply) | `app/apply/person-payee-form.tsx`, `app/apply/upload-states.ts`, `components/driver/application-bank-details.tsx`, `components/ui/file-picker.tsx` | NIN, bank (server list, account name checked with the token and confirmed with "This is me", typed only when the check is unavailable), licence and photo uploads with the application token, agreement. The NIN is hidden until its eye button is pressed. NIN, bank details and files are cleared after a send and on leaving; camera copies are deleted after upload, on leaving (after any running send) and on sign-in or account switch |
| Your car (Apply) | `app/apply/vehicle-form.tsx`, `car-chooser.tsx` | Which car (the only car is preselected, and the chosen car's plate is filled in), its details and three files with the application token; choosing another car drops the last car's uploads (a camera photo already deleted is then chosen again) |
| Account setup | `app/driver-account-setup/page.tsx`, `components/auth/password-link-page.tsx`, `app/reset-password/actions.ts`, `lib/auth/account-setup-rules.ts` | "Paste the link from your email" (or an App Link), then the website's set-password form, errors and pending state, then "Sign in". An incomplete link shows the website's alert, with a mail link to Terrax Media; a spent link is forgotten and a new one can be pasted. The token stays in the screen's memory and goes only in the body of `driver-account-setup/complete`, with no bearer. Apply's note for approved applicants opens it |
| Driver agreement | `app/apply/agreement/[version]/page.tsx`, `components/driver/driver-agreement.tsx`, `lib/driver-agreement.ts` | Opens as a sheet over the form ("Back" closes it); an unknown version shows the website's not-found wording |

Lines with no web counterpart are in `src/screens/app-copy.ts` (screens) and
`src/engine/copy.ts` (engine). Screen tests mock the hooks
(`__tests__/helpers/screen-hooks.tsx`) and port the web screens' own test scenarios.

