# Architecture

Stack: React 18 + TypeScript + Vite + Vitest; Tauri 2 desktop shell. Pure domain in `src/lib/`; FS / WeiDU / acquire in `src-tauri/` + thin `src/lib/desktop/` wrappers.

## Folders

| Path | Role |
| --- | --- |
| `src/data/` | Curated `InstallSequence.xml`, `mods.csv` |
| `src/lib/xml/` | Parse, merge duplicate stations, content remap |
| `src/lib/selection/` | Toggle, visibility, conditions, recommended presets |
| `src/lib/engine/` | Engine token allow-lists |
| `src/lib/mods/` | Catalog, disk presence, acquire helpers |
| `src/lib/presets/` | Selection + recommended/package snapshots |
| `src/lib/export/` | Install-order text (`id;label`) |
| `src/lib/install/` | Plan, WeiDU resolve, console/log |
| `src/lib/desktop/` | Tauri dialogs / invoke wrappers |
| `src/lib/ui/` | Prefs, hotkey resolvers |
| `src/ui/` | Stations, dialogs, install / mods UI |
| `src/hooks/` | Nav, presets, install run, catalog |
| `src-tauri/` | Rust: WeiDU install, backups, mod FS/acquire |

## Phases

1. **Components** — XML stations in `STATION_ORDER` (`base` … `adjustments`) after Presets. Content has main/sub branch nav after remap. Engine is chosen once per **Project** (not a station).
2. **Mods** — Packaged builds use a working copy of `mods.csv` (localStorage overlays). [Local development](development.md#editing-the-catalog-in-development) edits the source CSV directly. Desktop: scan `{mainData}/mods` by Download ID (subdir name); acquire / remove-from-disk. Completing last Components station can open Mods in journey mode. Secret About Ctrl/Cmd+click on the author name toggles persisted developer mode, which is required to add or delete any catalog row, including in local development.
3. **Install** — Plan/run WeiDU steps; **cursor** (`InstallRun.cursor`) marks the current package in the table; **vanilla** (app-wide) + named snapshots under the data root (see [weidu-install.md](weidu-install.md)); console dock. EET splits Pre-EET (`eet1`) vs EET (`eet`).

## Projects

A **Project** is one install universe: locked engine, component selection / presets, install run state, and **destination** game folder(s) (live/modded). Multiple projects can share the same engine (different mod lists / destinations).

- **Boot:** If no projects exist → **New project** wizard; otherwise Project hub → open existing or create new (engine → vanilla if missing → destinations).
- **Destinations:** Empty folder → copy from app-wide vanilla; non-empty → must contain the game exe (existing `WeiDU.log` is allowed; installed components are reverse-mapped into Components checkboxes and install-step `alreadyInstalled` status, and the identified set is stored on the project session). Vanilla backups still reject a `WeiDU.log`.
- **Vanilla:** App-wide per `bg1`/`bg2`/`iwd`/`pst` (managed under `{dataRoot}/backups/{key}/vanilla` preferred; external folder allowed). EET needs both BG1 and BG2 vanillas. Settings → Vanilla backups lists **set** bindings as cards (⋮: choose another clean folder, or copy elsewhere and rebind); first-time creation is in the new-project wizard.
- **Persistence:** Project meta + session in localStorage (`infinity-express.projects-v1`). Legacy per-game `infinity-express.app-session` buckets migrate once into projects. Install **run state** (statuses, cursor, durations, breakpoints, log paths) lives on disk as `{backupDir}/projects/{folderName}/{runId}/run-state.json`; the project session keeps only a thin `installRef` (`runId` + `logDir`).
- **Update safety:** Canonical `InstallSequence.xml` defines every project's display and plan. Project open reconciles saved choices and records the applied `catalogRevision`; saved runs refresh with a previous-state archive. Changed `mods.csv` rows override stale local metadata and hide markers; unchanged local edits, custom mods, and download state survive. XML snapshots remain in app-local `catalogs/` (browser: IndexedDB) for recovery. Startup prepares snapshots/checkpoints before importing App and running migrations. Core storage and run-state read failures preserve original data and stop loading. See [update-safety.md](update-safety.md) for recovery, merging, and release compatibility requirements.

Settings (top bar): **Project** (per-project modded destination folders), **Vanilla backups** + **App** (main data folder for backups/logs/projects/mods, WeiDU, GitHub token). Opening Settings defaults to **Project** on Components, **App** on Mods, and **Vanilla backups** on Install. The new-project wizard opens on Vanilla backups and hides the Project tab.

The top-bar **Mod component browser** is a read-only developer aid for downloaded mods. It scans `{mainData}/mods` for download folders and TP2 candidates, asks the configured WeiDU executable for translated component metadata, and can copy a ready-to-paste `<component />` tag. Browsing never stages files into a game directory. It can also be opened for a specific download from the Mods table right-click menu, or for a specific XML component from the Components tree or Install step right-click menu. Targeted component opens match by LABEL or numbered fallback and highlight the matching WeiDU row.

**Session restore:** Selection, station done marks, active preset id/baseline, and install table/cursor live on the active project. The **user preset library** (named snapshots) is engine-scoped in localStorage (`infinity-express.selection-presets-v1`) and shared across projects of the same engine. On project open, install state is loaded from `run-state.json` (legacy inlined localStorage `install` blobs migrate once). Install console tails are **not** in localStorage — on project open they are reloaded from `{backupDir}/projects/{folderName}/{runId}/run-*.log` (last ~800 lines / 512 KiB per tab).

### Fresh install (clear projects + Settings)

Dev helper — see **[dev-fresh-install.md](dev-fresh-install.md)** for the PowerShell command (`IE_FRESH_INSTALL=1`) and DevTools `__ieClearFreshInstall()`. Disk game/mod folders are never deleted.

## UI confirmations

Destructive or rollback actions (install Previous / uninstall-back, backup delete, mod remove-from-disk) use [`src/ui/ConfirmDialog.tsx`](src/ui/ConfirmDialog.tsx): `confirm-dialog-backdrop` + `confirm-dialog`, cancel focused by default, `danger` prop for the primary confirm button.

## Data flow

```text
InstallSequence.xml → parseInstallSequence() → fold siblings → remap content (UI)
        → createInitialSelection() / toggleNode() / buildDisplayTree()
        → export install-order  OR  buildInstallPlan() → stage → resolve → run WeiDU
```

Selection is a `Set` of **component ids** (XML `id`), not tree keys. Detail panel joins `modId` → `mods.csv` Codename.

## Parse / merge / remap (UI)

- Root `<installSequence>`; known station tags only at top level.
- Duplicate station tags **merge for nav**; export / install order still uses each component’s document `orderIndex`.
- Same-tag nested containers reunite except `group`, `mod`, `component`, `alternatives`.
- Content remount (UI only): commons fold into game buckets (`bg1`/`bg2`/`iwd`/`eet`/`pst` rules in `remapContentForGame.ts`).

## Primary modules

| Area | Module |
| --- | --- |
| Parse / types | `xml/parseInstallSequence.ts`, `xml/schema.ts` |
| Fold / remap | `xml/foldSiblings.ts`, `xml/remapContentForGame.ts` |
| Engine | `engine/matchEngine.ts` |
| Selection / visibility | `selection/selectionEngine.ts`, `visibility.ts`, `conditions.ts` |
| Recommended presets | `selection/selectionRecommended.ts` |
| Presets | `presets/selectionPresets.ts` |
| Export | `export/installOrder.ts` |
| Install | `install/planBuilder.ts`, `weiduResolution.ts`, `hooks/useInstallRun.ts` |
| Shell | `App.tsx`, `ui/*` |

Further behaviour: [selection.md](selection.md), [install-sequence-schema.md](install-sequence-schema.md), [weidu-install.md](weidu-install.md).

## Browser demo

Vite mode `demo` builds the Components-only browser demo for GitHub Pages under `/InfinityExpress/`. It shares project and preset persistence and selection logic. Boot opens the hub even with no projects; the wizard asks only for engine and name. Desktop phase transitions and setup/component-browser actions are guarded, and route completion opens the existing export dialog with CSV filenames. The persistent banner explains browser-local saving and links to desktop releases. See [development.md](development.md#browser-demo-github-pages) for preview and deployment.
