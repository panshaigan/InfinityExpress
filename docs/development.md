# Development

Contributor setup for **iNfinity eXpress**. End-user docs live in the root [README.md](../README.md). Agent workflow: [AGENTS.md](../AGENTS.md).

## Tech stack

- React 18 + TypeScript + Vite + Vitest
- **Tauri 2** (`src-tauri/`) — native webview; dialogs, FS, WeiDU install, backups, mod acquire

Domain and keyboard command resolution stay in pure TypeScript under `src/lib/` so the web and Tauri hosts share behaviour.

Curated data:

- `src/data/InstallSequence.xml`
- `src/data/mods.csv` (detail panel + Mods phase catalog)

## Editing the catalog in development

With `npm run dev` or `npm run tauri:dev` on localhost, saving either data file updates the running app. XML changes wait for blocking work to finish and reconcile the active project. Invalid XML leaves the current view intact until the next valid save.

To add or delete catalog rows, enable developer mode by Ctrl/Cmd+clicking **shaigan** in About. The Mods editor adds, edits, renames and deletes rows directly in `src/data/mods.csv`. Review the Git diff before committing. Deleting a mod also removes its components from InstallSequence.xml and requests removal of downloaded files on desktop. Removing files from disk alone keeps the row. Check XML references manually when renaming a mod. The component browser is read-only and project checkboxes only change project state.

Development ignores the old local catalog. Successful downloads and updates save version, release date, size and any missing author to `src/data/mods.csv`. Checking for updates can refresh the release date for an installed version, but finding a newer version leaves the row unchanged until download succeeds. Release and demo builds retain their existing profile storage. Recovery snapshots are still kept.

## Requirements

Linux integration status, native tools, and remaining limitations:
[Linux desktop support](linux.md).

- Node.js 22.12+ (Vite 8 requires a current Node runtime)
- For the desktop shell: Rust (rustup), MSVC C++ Build Tools, WebView2 (usually already on Windows 10/11)

The **Windows desktop app** ships with WeiDU and 7-Zip. Linux bundles native
x86_64 WeiDU; RAR extraction needs a system 7-Zip executable (see [Linux support](linux.md)).
Settings → App allows a custom WeiDU path override.

## Setup

```bash
npm install
npm run dev
```

Desktop shell (starts Vite, then opens the native window):

```bash
npm run tauri:dev
```

| Command | Description |
| --- | --- |
| `npm run dev` | Start the Vite development server (browser) |
| `npm run tauri:dev` | Start Vite + Tauri desktop window |
| `npm run tauri:build` | Production desktop bundle |
| `npm run build` | Typecheck (`tsc --noEmit`) then production web build |
| `npm run preview` | Serve the production build locally |
| `npm test` | Run the frontend (Vitest) suite once |
| `npm run test:watch` | Run Vitest in watch mode |
| `npm run test:coverage` | Run Vitest with V8 coverage reports and baseline coverage floors |
| `npm run test:rust` | Run Rust tests for the Tauri backend using the committed lockfile |
| `npm run test:coverage:rust` | Run instrumented Rust tests and generate LLVM coverage reports (requires cargo-llvm-cov and llvm-tools-preview) |
| `npm run test:all` | Run Vitest, typecheck/production web build, and Rust tests |
| `npm run test:desktop:windows` | Smoke-test the built production Windows executable and native IPC on temporary fixtures |
| `npm run test:installer:windows` | Install the isolated NSIS test package, exercise the installed app, and uninstall it |

### WSL / cross-OS installs

Native packages (Rollup, esbuild) are platform-specific. If `node_modules` was installed on Windows and you run the project under Linux/WSL (or the reverse), reinstall on the OS you are using:

```bash
rm -rf node_modules && npm install
```

Otherwise `npm test` / `npm run dev` may fail looking for the wrong `@rollup/rollup-*` binary.

## Testing

### Frontend (Vitest)

```bash
npm test
npm run test:watch
```

Tests live next to the code as `src/**/*.test.ts` / `src/**/*.test.tsx` and cover:

- Engine token matching (`matchEngine`)
- `alwaysIf` / `displayIf` condition parsing and evaluation
- Selection, station merge, alternatives, visibility, and install-order export
- Parsing the curated `InstallSequence.xml`
- Install plans, WeiDU log import, restore reconciliation, run-state persistence,
  logs, timings, and install status helpers
- Project storage/migration, presets, mod catalog and component-browser helpers
- React hook integration for navigation, buffered console output, and backup restore
- Project wizard validation/preparation/retry, session isolation across project
  switches, pending-save cancellation, and unload persistence
- Rendered component-tree selection with cores, conditional visibility, mixed
  parent checkboxes, alternative radios, and finished/installed selection locks
- Install-controller pause/resume, pending-pause cancellation, Stop/rollback/retry,
  failure retry, auto-skip, warning pauses, compatibility preflight, duplicate
  Play protection, and interactive input using deferred native responses
- Rendered confirmation-dialog interactions: initial Cancel focus, explicit
  confirmation, Escape, backdrop clicks, drag-selection dismissal protection,
  and listener cleanup
- Native-dialog wrapper options, cancellation, Unicode paths, save filters, write
  failures, browser guards, and directory-field Browse mapping/typed paths

Install persistence scheduler tests use fake timers and controlled disk-write
promises to check debounce, cancellation, flush, serialization, and recovery
after a write error. React tests use React DOM and jsdom; they do not launch a
browser or native webview.

### Coverage reports

Coverage reports are opt-in local checks. `npm run test:coverage` writes HTML
(`coverage/frontend/index.html`), LCOV, and JSON summaries under
`coverage/frontend/`. It includes unimported application
source, so untested UI contributes zero coverage. Tests, test helpers, static
curated data, declaration files, and the `main.tsx` mounting entry point are
excluded. Initial measured line coverage on Windows is about 38% overall and
75% for `src/lib/`. Baseline floors are enforced for the whole frontend
(37% lines, 36% statements, 33% functions/branches) and separately for libraries
(75% lines, 71% statements, 77% functions, 65% branches). Raise these floors as
coverage improves; do not exclude untested application code to meet them.

For backend reports, install the optional coverage tooling once:

```bash
rustup component add llvm-tools-preview
cargo install cargo-llvm-cov --version 0.9.1 --locked
npm run test:coverage:rust
```

The Rust command runs tests once, then renders LCOV (`coverage/rust/lcov.info`),
JSON (`coverage/rust/summary.json`), and HTML (`coverage/rust/html/index.html`)
from the same instrumentation data. Build-script code is excluded. The initial
Windows backend line coverage is about 28%; no Rust percentage floor is set
until Linux and Windows baselines have both been measured. Packaged-app smoke
tests run separately and are not included in either unit-suite coverage report.

### Desktop / Rust (`src-tauri`)

Tests for Tauri backend logic live as `#[cfg(test)]` modules next to the Rust sources (not a separate `tests/` crate). From the repo root:

```bash
npm run test:rust
```

This runs `cargo test --manifest-path src-tauri/Cargo.toml --locked`.

Covered modules today:

| File | Focus |
| --- | --- |
| `src-tauri/src/mod_fs.rs` | Folder-name validation and log-tail reads |
| `src-tauri/src/mod_acquire.rs` | Release asset selection, archive recognition, and page metadata |
| `src-tauri/src/weidu_install.rs` | TP2 discovery/containment, WeiDU metadata/log parsing, cleanup, and process-output batching |
| `src-tauri/src/weidu_backup.rs` | Manifest discovery/migration, corrupt manifests, canonical path guards, media exclusions, and directory cleanup using temporary fixtures; symlink escape test on Unix |
| `src-tauri/src/install_compatibility.rs` | Executable-platform compatibility checks |
| `src-tauri/src/dev_reset.rs` | Fresh-install environment flag parsing |

The backup tests exercise filesystem helpers; they do not run the complete
AppHandle-driven backup/restore commands.

### CI and remaining coverage

GitHub workflows use the current stable action majors with Node 24 runtimes
(checkout/setup-node/upload-artifact v7, configure-pages v6, and Pages
upload/deploy v5). These action runtimes are separate from the project Node
version selected by `node-version: lts/*`. Pages runs on explicit Ubuntu 24.04
LTS to avoid automatic `ubuntu-latest` migrations; native Linux builds retain
Ubuntu 22.04 as their compatibility baseline. The release workflow uses Tauri
action v1.0.0 with its `uploadUpdaterJson` input. Windows builds target NSIS
only in `src-tauri/tauri.windows.conf.json`. The release publishes the
`-setup.exe` installer, its updater signature, and `latest.json`.

Run all CI checks for the current operating system with:

```sh
npm run check:ci
```

Run `npm ci` first and install the desktop prerequisites described above. On
Windows, this includes the isolated NSIS installer lifecycle test and requires
an interactive desktop with WebView2. On Linux, install the packages listed in
`scripts/linux/install-ci-deps.sh --smoke`. The Linux command includes package,
signing, and AppImage smoke checks for local Linux validation.
The command stops at the first failure and does not publish or deploy anything.
Use `npm run check:ci -- --dry-run` to list the steps without executing them.
Frontend and Rust tests each run once. The checks also build the desktop app and demo.
Release signing and GitHub artifact uploads remain CI operations.

For the quicker frontend/build/Rust suite without packaging or desktop smoke
tests, use the existing `npm run test:all`.

Active GitHub workflows run only when a version tag matching `v*` is pushed.
Pushing to `main` or any other branch does not trigger CI, builds, or deployment;
pull requests and manual dispatch do not trigger workflows either. Version tags
run Vitest, the production web build (including TypeScript checking),
and Rust tests on Windows. Run local checks before tagging. Linux desktop CI and
release builds are paused. See [Linux checks](linux.md) for local validation.

Native compilation dominates these checks. Check and release jobs share an
OS-specific Rust cache and preserve compiled dependencies even after a later
failure. There is no cache
warmer on `main`. GitHub isolates caches between different tags, so a new tag
may require a cold native build. The same tag also builds release packages and
deploys the browser demo; those workflows do not rerun the test suites or
automatically gate on Windows checks.

Desktop checks use Tauri's existing frontend build hook instead of building the
same web assets immediately before it. Linux dependency setup uses only Ubuntu
repositories for system packages, skips optional recommended packages, and bounds network retries, lock
waits, and command time. Smoke setup also installs the official Minisign 0.12
static binary with a pinned SHA-256 checksum because Ubuntu 22.04 does not
provide the executable package.

The Windows workflow builds an unsigned NSIS package with a separate
`InfinityExpress Smoke Test` product name and `com.infinityexpress.smoketest`
identity, then runs `npm run test:installer:windows`. It silently installs per
user into an ignored workspace fixture, checks the application/tool payloads,
uninstall registration and shortcut targets, and runs the full desktop smoke
suite against the **installed** executable. It then uninstalls and checks that
resources, registration, and shortcuts were removed while sibling player data
survived. Existing smoke identities are refused rather than overwritten.
Normal InfinityExpress installations use a different identity.

The desktop smoke suite starts the actual React/WebView2 app with a
temporary profile, verifies bundled tools, and exercises compatibility checks,
destination preparation, mod staging, real WeiDU install/reinstall/uninstall,
snapshots, and vanilla restore through Tauri IPC. It also creates two projects
through the actual wizard and switches between them through the App shell,
checking that their preset selections stay independent. It saves a screenshot, native
log, and result JSON under `.cache/windows-check/` when run directly, then removes its temporary
game/profile fixtures. No real game folders or existing app profile are used.

Native dialogs are opened through the actual Tauri dialog plugin. A bounded
Windows UI Automation helper selects only fixture items or sends OK/Cancel to
the test process's exact, uniquely titled dialog window. Checks include folder
and file selection, save/cancel, Unicode paths, UTF-8 output, and plugin-fs
denying writes to an unselected sibling path. No global keystrokes are sent.
An interactive Windows desktop is required for these checks.

To reproduce on Windows with WebView2 installed:

```powershell
npm run tauri:build -- --no-bundle --features desktop-smoke
npm run test:desktop:windows
```

`IE_SMOKE_BINARY` can select another production executable, and
`IE_SMOKE_RESULT_DIR` changes the artifact directory. Elevated WebView2 hosts
[ignore environment overrides](https://learn.microsoft.com/microsoft-edge/webview2/concepts/security#for-an-elevated-host-app-use-appropriate-override-flags),
so Windows smoke builds enable the `desktop-smoke` Cargo feature and pass the
fixture's port/profile through Tauri's WebView2 API using `IE_SMOKE_DEBUG_PORT`
and `IE_SMOKE_PROFILE`. The isolated NSIS config enables this feature too.
Normal release builds omit that code. The test removes inherited `WEBVIEW2_*`
overrides so local and CI runs exercise the same API configuration path. It
needs no downloaded browser driver.

To reproduce the installer lifecycle check (WebView2 must already be installed):

```powershell
npm run tauri:build -- --bundles nsis --config scripts/windows/tauri.smoke.conf.json
npm run test:installer:windows
```

Its report and nested desktop artifacts are under `.cache/windows-installer/`.
The test config disables updater artifacts and WebView2 installation; it does
not use production signing keys or alter release configuration. NSIS intentionally
patches its bundle-type marker into the packaged executable, so payload hashing
normalizes that single marker while comparing the rest of the binary exactly.

CI checks/installs the Evergreen WebView2 Runtime before building the test
installer. Locally, `powershell -NoProfile -ExecutionPolicy Bypass -File
scripts/windows/ensure-webview2.ps1 -Install` installs it only if missing. The
desktop smoke test checks the runtime before launching the app, so a missing
prerequisite fails immediately instead of timing out on the debugging endpoint.
Microsoft Edge Stable by itself does not satisfy this prerequisite.

Remaining gaps include upgrades from older MSI installs, native dialogs on Linux,
acquisition cancellation/network failures, broader rendered UI coverage, and
real-game mod lists. A passing fixture suite does not establish compatibility
with every game/mod.

## Releases

Follow the [README release steps](../README.md#releasing-a-new-version) to bump the version, commit, tag, and push.

Saved-data compatibility and the required previous-version upgrade check:
[Updates and saved data](update-safety.md). Keep the desktop identity and WebView
origin stable; project XML snapshots and profile checkpoints must survive upgrades.

Production builds bundle WeiDU and 7-Zip, check for app updates on startup (About → **Check for updates**), and block the native WebView right-click menu.

Release builds use GitHub Actions (`.github/workflows/release.yml`). Maintainers: see [src-tauri/keys/README.md](../src-tauri/keys/README.md) for updater signing key setup before tagging a version.

## Domain documentation

| Doc | Topic |
| --- | --- |
| [AGENTS.md](../AGENTS.md) | Agent entry: when to load which doc |
| [architecture.md](architecture.md) | Stack, phases, data flow, key modules |
| [selection.md](selection.md) | Visibility, selection rules, presets, export |
| [install-sequence-schema.md](install-sequence-schema.md) | XML tags and attributes |
| [weidu-install.md](weidu-install.md) | Install plan, WeiDU IDs, run, backups |
| [keyboard.md](keyboard.md) | Tree and chrome keyboard bindings |
| [ui.md](ui.md) | Tooltips, inputs, scrollbars, collapsible chrome |
| [dev-fresh-install.md](dev-fresh-install.md) | Clear projects / Settings for a fresh local install |

## Browser demo (GitHub Pages)

Run `npm run dev:demo` and open `http://localhost:5173/InfinityExpress/`.
Build with `npm run build:demo`; preview with `npm run preview -- --base /InfinityExpress/` and open the same path on the preview port.
The demo starts in the project hub, creates projects with name and engine only, and saves projects/presets in browser localStorage. Components share the desktop selection/export logic. Desktop phases and setup controls are disabled; completion opens export. Demo exports use `.csv` filenames with the existing semicolon-separated `componentId;label` format and EET phase tabs.

One-time deployment setup: in the GitHub repository, open Settings → Pages and select **GitHub Actions** as the source. In Settings → Environments → `github-pages`, allow tags matching `v*` under **Deployment branches and tags** (select **Selected branches and tags** and add a **Tag** rule). Replace any branch-only restriction that would block tags.

The `Browser demo` workflow builds and deploys the tagged commit only when a version tag matching `v*` is pushed. Branch pushes, pull requests, and manual runs do not trigger this workflow. Frontend tests run in the separate Windows checks for the same tag. Pages deployment waits for the demo build and runs independently of the Windows checks. The site is served at `https://panshaigan.github.io/InfinityExpress/`; no custom domain or backend is required. A public repository supports Pages on GitHub Free.

Normal `dev`, `build`, and Tauri commands keep desktop behavior. Demo restrictions are selected explicitly by Vite mode `demo` (`src/lib/runtime.ts`). Screen navigation stays within the single page so reloads work on Pages without route rewrites.
