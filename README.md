# solana-mobile

CLI for Solana Mobile development.

## Features

- **Command help** — show available subcommands when no command is provided
- **Create projects** — scaffold Solana Mobile apps from the template catalog
- **Device helpers** — list connected devices, install APKs, tune them for automation, and open URLs, dev servers, and deep links on them
- **Doctor checks** — local dependency checks with recommendations
- **Emulator helpers** — create, delete, list, start, status, stop, and tune local Android emulators
- **Local validator** — run surfpool or solana-test-validator in Docker and forward it to every connected device
- **Publish releases** — upload an APK to the publisher portal, mint the release NFT and submit it for dApp Store review
- **Release builds** — check, build and sign an Expo app's release APK for the Solana dApp Store
- **Template repository checks** — verify that a template repository's generated artifacts are up to date
- **Webshell projects** — wrap an existing web app or PWA in a native Android WebView project and build it to an APK

## Usage

Run the CLI without installing it:

```bash
bun x solana-mobile@latest --help
npx solana-mobile@latest --help
pnpx solana-mobile@latest --help
```

Examples below use `npx`; replace it with `pnpx` or `bun x` if you prefer pnpm or Bun.

### Manage Android emulators

```bash
# Create or update an emulator, installing a system image when needed
npx solana-mobile@latest emulator create

# Create or update a named emulator
npx solana-mobile@latest emulator create local_phone --device pixel_9

# Delete by choosing from installed emulators
npx solana-mobile@latest emulator delete

# Delete emulators by name
npx solana-mobile@latest emulator delete local_phone

# Delete Android system images by choosing from installed images
npx solana-mobile@latest emulator images delete

# Delete specific Android system images
npx solana-mobile@latest emulator images delete system-images/android-35/google_apis_playstore/arm64-v8a

# Install an Android system image, choosing from the available ones
npx solana-mobile@latest emulator images install

# Install a specific Android system image
npx solana-mobile@latest emulator images install system-images/android-36.1/google_apis_playstore/arm64-v8a

# List installed Android system images
npx solana-mobile@latest emulator images list

# List installed emulators
npx solana-mobile@latest emulator list

# Start by choosing from installed emulators
npx solana-mobile@latest emulator start

# Start an emulator by name
npx solana-mobile@latest emulator start local_phone

# Start an emulator and apply every agent-friendly tweak after boot, without prompting
npx solana-mobile@latest emulator start local_phone --tune

# Show status for all installed and running emulators
npx solana-mobile@latest emulator status

# Show status for one emulator by name or serial
npx solana-mobile@latest emulator status local_phone

# Stop by choosing from running emulators
npx solana-mobile@latest emulator stop

# Stop a running emulator by name or serial
npx solana-mobile@latest emulator stop local_phone

# Tune by choosing from running emulators, then pick the tweaks to apply
npx solana-mobile@latest emulator tune

# Tune a running emulator by name or serial
npx solana-mobile@latest emulator tune local_phone

# Apply every tweak without prompting
npx solana-mobile@latest emulator tune local_phone --yes

# Use the short alias
npx solana-mobile@latest emu list
```

### Work with connected devices

Works with emulators and physical devices alike. When a URL points at `localhost`, its port is forwarded to the
device with `adb reverse` first, so a dev server on this computer opens on a USB device too.

```bash
# List connected devices and emulators, with names and states
npx solana-mobile@latest device list

# List as JSON
npx solana-mobile@latest device list --json

# Open by choosing from the URLs the device can already reach; devices with several
# connected pick from a list, a single device is used directly
npx solana-mobile@latest device open

# Open a URL in the device browser
npx solana-mobile@latest device open http://localhost:18488/

# Open a dev server by port
npx solana-mobile@latest device open 3000

# Open a deep link (quoted so the shell does not glob the ?)
npx solana-mobile@latest device open 'myapp://claim?id=123'

# Target a specific device
npx solana-mobile@latest device open 3000 --device SM02E4072816572

# Open without creating an adb reverse for localhost URLs
npx solana-mobile@latest device open 3000 --no-forward

# Explain URL and port forwarding decisions
npx solana-mobile@latest device open 3000 --verbose
```

### Tune a device for automation

Applies the agent-friendly tweaks — animations, notifications, autofill, and Chrome first-run prompts off,
screen kept awake, lock screen disabled — to a connected device or emulator. `device tune` is the same
command as [`emulator tune`](#manage-android-emulators) with device-style targeting, so it accepts physical
devices too. Both pick the tweaks from a list with everything pre-selected, so Enter applies the lot;
deselect the ones you do not want, or pass `-y` to skip the picker entirely. Tweaks a device rejects (a
phone with a screen lock keeps its lock screen) are reported as skipped instead of failing the run.

```bash
# Tune the connected device; several connected pick from a list
npx solana-mobile@latest device tune

# Tune a specific device
npx solana-mobile@latest device tune --device SM02E4072816572

# Tune every connected device and emulator
npx solana-mobile@latest device tune --all

# Apply every tweak without prompting, for unattended runs
npx solana-mobile@latest device tune --device SM02E4072816572 --yes
```

### Install APKs

Installs local APK files, every `.apk` in a directory, or known ecosystem APKs by name from the built-in
catalog (currently `fakewallet`, the Mobile Wallet Adapter test wallet). Catalog downloads are cached, so
repeat installs skip the network. Installs continue past failures and report a summary at the end.

```bash
# Pick catalog APKs from a list
npx solana-mobile@latest device install

# Install a catalog APK by name
npx solana-mobile@latest device install fakewallet

# Install local APK files and every .apk in a directory
npx solana-mobile@latest device install app.apk ./builds/

# Install on every connected device
npx solana-mobile@latest device install fakewallet --all

# Allow version downgrades and grant all runtime permissions
npx solana-mobile@latest device install app.apk --downgrade --grant

# Re-download a catalog APK even when cached
npx solana-mobile@latest device install fakewallet --force

# List the APKs available in the catalog
npx solana-mobile@latest device install --list
```

### Run a local validator

Give apps running in an emulator or on a physical device access to a validator on your machine, so you can develop
against localnet instead of devnet.

```bash
# Start a validator, forward it to every connected device, and keep the forwards alive
npx solana-mobile@latest localnet

# Leave it running in the background
npx solana-mobile@latest localnet start --detach

# Use solana-test-validator instead of surfpool
npx solana-mobile@latest localnet start --engine test-validator

# Fork from a public cluster instead of starting an empty chain
npx solana-mobile@latest localnet start --network devnet

# Forward an already-running validator without starting one
npx solana-mobile@latest localnet forward

# Verify the validator is reachable from every device
npx solana-mobile@latest localnet check
npx solana-mobile@latest localnet check --json

# Show the validator and port forward status
npx solana-mobile@latest localnet status

# Print validator logs
npx solana-mobile@latest localnet logs

# Stop the validator and remove its port forwards
npx solana-mobile@latest localnet stop
```

The default engine is [surfpool](https://github.com/txtx/surfpool); `--engine test-validator` runs
`solana-test-validator` instead.

Without a datasource the validator starts as an empty, isolated chain. `--network devnet|mainnet|testnet` forks from
a public cluster instead, and `--rpc-url` does the same from any RPC endpoint. With surfpool, any account your app
touches — programs included, at their original addresses — is fetched from that cluster on first access, and the
validator reports the cluster's genesis hash. `solana-test-validator` does not fetch lazily, so there the datasource
is cloned from up front: name each account with `--clone` and each upgradeable program with
`--clone-upgradeable-program` (both repeatable).

```bash
# Local surfpool that lazily mirrors devnet
npx solana-mobile@latest localnet start --network devnet

# Fork from a custom endpoint instead of a public cluster
npx solana-mobile@latest localnet start --rpc-url https://my-rpc.example.com

# test-validator with a devnet program and account cloned in
npx solana-mobile@latest localnet start --engine test-validator --network devnet \
  --clone-upgradeable-program <PROGRAM_ADDRESS> --clone <ACCOUNT_ADDRESS>
```

The datasource is recorded on the container, so `localnet status` reports it and a later `localnet start` refuses a
datasource the running validator was not started with, instead of silently ignoring it.

`localnet` checks the RPC port before it starts anything. If a validator already answers there — a native build you
are running yourself, or one you started by hand — it attaches to that instead of starting a container, and reports
which one it found:

```
│  Found a validator already running on http://localhost:8899 (surfnet 0.12.0). Not starting a container.
```

This is what makes working on a validator itself practical: run your build, then forward it.

```bash
cargo run -- start --no-tui     # your own surfpool build on 8899
npx solana-mobile@latest localnet      # attaches to it, forwards it, no container
```

Docker is only needed when localnet actually has to start a container. It never stops a validator it did not start,
and `Ctrl-C` removes only the port forwards in that case.

Forwarding uses `adb reverse`, so the same URL works everywhere — on an emulator, on a USB device, and on your
machine. `localnet` prints the endpoints it set up:

```
RPC     http://localhost:8899
WS      ws://localhost:8900
Studio  http://localhost:18488
```

Point your app's RPC configuration at the RPC URL, whatever your project calls it. With surfpool, open the Studio URL
in your browser to inspect accounts, transactions, and logs.

Reverse forwards are removed whenever an emulator reboots, a device is unplugged, or `adb kill-server` runs. Watching
is on by default for `localnet` and `localnet start`, which re-applies them when a device connects, reconnects, or
reboots; pass `--no-watch` to disable it. Only forwards this session created are ever removed, so unrelated forwards
such as Metro on `8081` — and a reverse you had already set up on a localnet port — are left alone.

`--detach` is one-shot: it applies the forwards and exits, so nothing is left running to re-apply them. Re-run
`localnet forward` after a device reconnects or reboots, or keep `localnet` in the foreground to have it watched.
A detached run records which forwards it created in `~/.solana-mobile/localnet-forwards.json` so that a later
`localnet stop` removes exactly those and leaves everything else alone; `stop` deletes the file when it is done.

The validator is published on `127.0.0.1` only, so it is reachable from this machine and through `adb reverse`, but
not from the rest of the network.

`--port` moves the **host** port only. The device keeps seeing the canonical port, so app configuration never changes:

```bash
# Validator published on host port 9899; the device still uses http://localhost:8899
npx solana-mobile@latest localnet start --port 9899
```

`--engine` and the host port options are read back from the running container, so a detached session does not need
them repeated:

```bash
npx solana-mobile@latest localnet start --detach --engine test-validator --port 9899
npx solana-mobile@latest localnet status   # reports test-validator on 9899
```

`localnet check` verifies two things separately, because neither alone covers the path: a real JSON-RPC call from
your machine proves the validator is alive, and on the device side `adb reverse --list` is compared against the exact
host port expected before a TCP connect from inside the device proves the tunnel carries traffic. Checking the
mapping matters because `adbd` accepts on the device listener even when the reverse points at a dead host port.
Android ships no HTTP client, so the device leg cannot make an RPC call itself.

If `check` passes but your app still cannot connect, the usual cause is cleartext HTTP: Android blocks `http://` by
default from API 28. Allow it for local development with `android:usesCleartextTraffic="true"` or a network security
config in `AndroidManifest.xml`.

### Create a project

```bash
# Create a project interactively
npx solana-mobile@latest create

# Create a project with the minimal template
npx solana-mobile@latest create my-app --minimal

# Create a project in another directory; the last path segment becomes the project name
npx solana-mobile@latest create ./apps/my-app --minimal

# Create a project with a package manager
npx solana-mobile@latest create my-app --package-manager pnpm

# Create a project with a specific template
npx solana-mobile@latest create my-app --template expo-kit-wallet

# Create a project from a template on disk
npx solana-mobile@latest create my-app --template ../templates/mobile/expo-kit-wallet

# List template ids as JSON
npx solana-mobile@latest create --list-template-ids

# List templates
npx solana-mobile@latest create --list-templates
```

### Wrap a web app in an Android WebView shell

Wraps an existing web app or PWA in a native Android WebView project. The generated app opens `solana-wallet:` links
in the installed wallet app, so Mobile Wallet Adapter flows keep working inside the shell. `--manifest` accepts a web
`manifest.json` or a Bubblewrap `twa-manifest.json` (local path or URL) and seeds the app name, application id, icons,
and colors from it.

```bash
# Generate a project, answering prompts for the missing values
npx solana-mobile@latest webshell init my-app --url https://example.com

# Seed the project from a manifest instead
npx solana-mobile@latest webshell init my-app --manifest https://example.com/manifest.json

# Build the signed release APK
npx solana-mobile@latest webshell build my-app

# Build without password prompts (read the password once, unechoed, so it stays out of shell history)
read -rs SOLANA_MOBILE_KEYSTORE_PASSWORD && export SOLANA_MOBILE_KEYSTORE_PASSWORD
npx solana-mobile@latest webshell build my-app

# Show the full Gradle stack trace on failure
npx solana-mobile@latest webshell build my-app --stacktrace
```

Every value resolves flag > manifest > prompt, so `init` also takes `--app-name`, `--application-id`,
`--version-code`, `--version-name`, `--keystore-path`, and `--keystore-alias` (plus `--force` to overwrite a non-empty
directory) — anything still missing is prompted for. Without a terminal (CI, piped stdin) a prompt with a default
takes it: the application id derived from the URL, version `1`/`1.0`, `android.keystore` and alias `android`; the URL
and app name still have to come from a flag or manifest. A relative `--keystore-path` is resolved against the project
directory, not the shell cwd. The signing keystore is created when it does not exist yet, and
the passwords are read from `SOLANA_MOBILE_KEYSTORE_PASSWORD` and `SOLANA_MOBILE_KEY_PASSWORD` or prompted for; they
are never stored. Building runs the project's own Gradle wrapper and requires JDK 17+ and the Android SDK — the CLI
does not install them, so a missing toolchain surfaces as Gradle's own error.

The shell appends `Solana Mobile Web Shell` to the WebView user agent, so a page can tell when it runs inside the
shell:

```js
const inWebshell = navigator.userAgent.includes('Solana Mobile Web Shell')
if (inWebshell) {
  // Running inside the Android shell: skip browser-only setup, use native integrations.
} else {
  // Running in a regular browser.
}
```

### Check your environment

```bash
npx solana-mobile@latest doctor
npx solana-mobile@latest doctor --json
npx solana-mobile@latest doctor --verbose
```

Doctor checks the system, JavaScript tooling, Java/JDK, Android SDK components, emulators, and physical Android
devices. It reports separate readiness for project creation, Android builds, emulator workflows, and physical-device
workflows.

The command is diagnostic only and never installs or modifies dependencies. Missing required dependencies produce
exit code `1`; warnings do not.

### Check an app for a dApp Store release

```bash
# Check the Expo project in the current directory
npx solana-mobile@latest release check

# Check an app in a monorepo subdirectory
npx solana-mobile@latest release check apps/mobile

# Print a stable JSON report, or include diagnostic details
npx solana-mobile@latest release check --json
npx solana-mobile@latest release check --verbose

# Also check the APK you are about to submit
npx solana-mobile@latest release check --apk android/app/build/outputs/apk/release/app-release.apk
```

Checks an Expo project against what a Solana dApp Store release needs: an app name, a real `android.package` (not the
`com.anonymous.*` placeholder), `version`, a positive whole-number `android.versionCode`, and icon files that exist.
The app config is resolved with the project's own `expo config`, so `app.config.ts` is evaluated the way prebuild
evaluates it; without installed dependencies only a static `app.json` can be read.

Whenever `android/` exists, its `android/app/build.gradle` is read too, since that is what Gradle builds. A release
build type signed with the debug key fails the check, because the dApp Store rejects debug-signed APKs; one signed by
a config plugin passes. If git does not ignore `android/`, prebuild leaves it alone, so an `applicationId`,
`versionName` or `versionCode` that differs from the app config fails. If git ignores it, the directory is the output
of the last prebuild, and a difference only warns that it is stale. Before prebuild has run, the check warns that the
default template signs release builds with the debug key unless a config plugin changes it.

With `--apk`, the built APK is checked as well, since it is what the dApp Store receives: its package, `versionName`
and `versionCode` must match the app config, it must not be debuggable, and `apksigner verify` must accept its
signature and show a signer other than the Android debug certificate. The signer and its SHA-256 digest are listed
with `--verbose`. This replaces the reading of the project's signing config. It needs `aapt2` (or `aapt`) and
`apksigner` from the Android SDK Build-Tools, found under `ANDROID_HOME` or on `PATH`; a relative `--apk` path is
relative to the current directory.

The command is read-only: it never installs dependencies, runs prebuild or edits the project. A failed check produces
exit code `1`; warnings do not, but they keep the report from ending in the green verdict.

### Build an app for a dApp Store release

```bash
# Build, sign and check the release APK of the Expo project in the current directory
npx solana-mobile@latest release build --keystore-path release.jks --keystore-alias upload

# Build an app in a monorepo subdirectory without password prompts (read the password once, unechoed, so it stays out of shell history)
read -rs SOLANA_MOBILE_KEYSTORE_PASSWORD && export SOLANA_MOBILE_KEYSTORE_PASSWORD
npx solana-mobile@latest release build apps/mobile --keystore-path release.jks --keystore-alias upload

# Write the APK somewhere else, and show Gradle's stack trace on failure
npx solana-mobile@latest release build --keystore-path release.jks --keystore-alias upload --out dist/app.apk --stacktrace
```

Runs the `release check` project checks first and stops on any failure except the signing row, which the build handles
separately. Unless git tracks `android/`, `expo prebuild` regenerates it from the app config (it never installs
dependencies), then the project's own Gradle wrapper builds the release variant. With `--keystore-path` and
`--keystore-alias`, `apksigner` signs the APK with that key, replacing the debug signature the prebuild template gives
release builds; without them, the release build type has to carry its own signing config, for example from a config
plugin. The keystore is never created for you: the dApp Store key is one to make deliberately. The passwords are read
from `SOLANA_MOBILE_KEYSTORE_PASSWORD` and `SOLANA_MOBILE_KEY_PASSWORD` or prompted for, and never appear in a command
line.

The APK is written next to Gradle's output as `<package>-<version>-<versionCode>.apk`, or to `--out`, and is then
checked like `release check --apk`; a failed check exits `1`. When signing with a keystore, `--out` cannot be Gradle's
own APK output. Building needs JDK 17+, the Android SDK and its Build-Tools. Gradle reports its own toolchain errors;
when signing with a keystore, the CLI checks for `apksigner` before Gradle runs.

### Publish a release to the dApp Store

```bash
# Publish a local APK; the portal API key is read from DAPP_STORE_API_KEY or prompted for
export DAPP_STORE_API_KEY=...
npx solana-mobile@latest publish dist/app.apk --whats-new "Bug fixes" --keypair ~/.config/solana/publisher.json

# Let the portal download the APK from a public HTTPS URL instead of uploading it
npx solana-mobile@latest publish https://downloads.example.com/app-1.2.0.apk --whats-new "Bug fixes" --keypair publisher.json

# Pass the API key on stdin (for CI secrets) and print every identifier the portal hands out
printf '%s' "$PORTAL_KEY" | npx solana-mobile@latest publish dist/app.apk --whats-new "Bug fixes" --keypair publisher.json --api-key-stdin --verbose

# Pick up a publication that stopped after the portal created its release
npx solana-mobile@latest publish resume --release-id <release-id> --keypair publisher.json
```

Replaces the `dapp-store publish` command of `@solana-mobile/dapp-store-cli`. The app itself is set up once in the
[publisher portal](https://publish.solanamobile.com), which also issues the API key; the CLI then publishes releases of
it. The APK is uploaded to the portal (or fetched by it from the URL), the portal reads the package name, version and
certificate out of it, and the CLI waits for that to finish. It then signs the release NFT mint and the collection
verification transactions the portal prepares, checking them before signing: only the Compute Budget and Token Metadata
programs may appear, the fee payer and collection have to be the ones expected, and the mint has to belong to the app.
Finally it signs an attestation of the current block and submits the release for review, printing the release mint
address and the review ticket.

`--keypair` is the wallet that owns the app in the portal; the CLI refuses any other signer. Publishing pays for the
NFT mint, so the wallet needs about 0.016 SOL; the balance is checked on mainnet, or on `--rpc-url`, before anything is
sent to the portal. The portal is `DAPP_STORE_PORTAL_URL` or `--portal-url` (HTTPS only, except for `--local-dev`,
which allows a localhost portal over plain HTTP and skips the balance check). `--idempotency-key` lets a retried
command reuse the same portal ingestion instead of starting another.

A publication that fails after the portal created the release prints the release id and the `publish resume` command
to run; `resume` continues from the last step the portal recorded. A release that fails before it was submitted is
cleaned up in the portal automatically.

### Check a template repository

```bash
# Check the template repository in the current directory
npx solana-mobile@latest templates check

# Check a template repository somewhere else
npx solana-mobile@latest templates check --root ../solana-mobile-templates
```

The command reads the repository and reports every problem it finds — invalid template manifests, missing or
incorrectly sized `og-image.png` files, duplicate template names, and generated artifacts (`.github/workflows/templates.json`,
`TEMPLATES.md`, and `templates.json`) that are missing or out of date. Artifacts are only compared once the templates
themselves are valid. Nothing is written; problems produce exit code `1`, which makes it usable as a CI check.

### Generate template repository artifacts

```bash
# Generate artifacts for the template repository in the current directory
npx solana-mobile@latest templates generate

# Generate artifacts for a template repository somewhere else
npx solana-mobile@latest templates generate --root ../solana-mobile-templates
```

The command renders the same artifacts `templates check` compares against and writes the ones that are missing or out
of date, leaving already up-to-date files untouched. An invalid repository produces exit code `1` and nothing is
written, so `generate` never turns template problems into stale artifacts.

### Sync a template repository

```bash
# Preview a sync from the current directory into another template repository
npx solana-mobile@latest templates sync ../solana-foundation-templates --dry-run

# Sync the templates
npx solana-mobile@latest templates sync ../solana-foundation-templates

# Sync from a template repository somewhere else
npx solana-mobile@latest templates sync ../solana-foundation-templates --root ../solana-mobile-templates
```

The command mirrors every group declared in the source repository's `repokit.groups` into the target repository.
Groups are matched by `path`; the target must declare a matching group, and groups that only exist in the target are
left untouched. Within a synced group the source is authoritative: templates are added, updated, and removed so the
target matches the source exactly. Only files tracked by git in the source are ever copied, so gitignored files like
dependencies and build output never cross over — symlinks are recreated as symlinks and executable bits are
preserved. Files that are gitignored in the target (local env files, installed dependencies) are never deleted: they
survive template updates, and a removed template whose directory still contains ignored files is kept with a warning
instead of being deleted. The source repository must pass `templates check` before anything is written, the target
must have no uncommitted changes under the synced groups (override with `--force`), and generated artifacts have to
be regenerated in the target afterwards because template ids embed the repository name.

### Show command help

```bash
npx solana-mobile@latest
```

### Create options

- `--dry-run` — Print the resolved creation arguments without writing files
- `--list-template-ids` — List available template ids as a JSON array
- `--list-templates` — List available templates
- `--list-versions` — Verify local Anchor, AVM, Rust, and Solana versions
- `--minimal` — Use the minimal Solana Mobile template
- `--package-manager <packageManager>` — Use `bun`, `npm`, `pnpm`, or `yarn`
- `--skip-git` — Skip git initialization
- `--skip-init` — Skip the template init script
- `--skip-install` — Skip dependency installation
- `--template <templateName>` — Use a specific template
- `--verbose` — Print verbose output

### Templates check options

- `--root <path>` — Template repository root, defaults to the current directory

## Development

Install dependencies and run checks:

```bash
bun install
bun run ruler:apply  # apply AI agent rules
bun run check-types
bun run lint
bun test
```

### Test the local CLI

Run the source CLI while developing:

```bash
bun dev create --help
bun dev doctor
bun dev emulator list
```

Build and test the package artifact:

```bash
bun run build
node dist/cli.mjs create --help
node dist/cli.mjs doctor
```

## Testing

Unit tests (`bun test`) run without any external dependencies.

Integration tests boot each `localnet` engine for real and check it answers JSON-RPC, which the unit tests cannot
do — they only assert the `docker run` command we build, not that it works. Those require Docker:

```bash
bun run test:integration
```

They use their own container name and host ports, so running them will not disturb a `solana-mobile localnet`
session. CI runs them nightly and on pull requests that touch `src/localnet/`, because the images and their flags
can change with no commit on our side.

## License

Apache-2.0 – see [LICENSE](./LICENSE).
