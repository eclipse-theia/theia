# NPM upgrade

- **Packages:** all of them: `package-lock.json`, the ranges in every workspace `package.json`, root `overrides` and `allowScripts`
- **Cadence:** after every minor release on master (one PR per release); not on release branches
- **Docs:** [doc/Publishing.md 3.7 NPM Upgrade](../../../../../doc/Publishing.md#37-npm-upgrade), [doc/lockfile-maintenance.md](../../../../../doc/lockfile-maintenance.md), [doc/pull-requests.md](../../../../../doc/pull-requests.md) (license check), [dash-licenses Node.js wrapper](https://github.com/eclipse-dash/nodejs-wrapper)

Split this file into `ISSUES.md` and `LOG.md` next to it once a section gets too long to scan.

## Steps

1. Work on the branch the user has checked out (based on master after the release, see SKILL.md Branches). Use the npm bundled with a supported Node.js (npm 11.19+), never an older global npm (see Known issues).
   Take the vulnerability baseline first ([deps/vulnerabilities](../vulnerabilities/GUIDE.md) step 1).
2. Run `npm upgrade --save` at the root (Publishing 3.7). It rewrites the lockfile and aligns the ranges in all `package.json` files with the resolved versions.
3. Review the `package.json` diff by hand and revert ranges that must not move:
   - `@types/vscode` in `sample-plugins/*/*`: keep the floor at the `engines.vscode` value (#18005).
   - Exact pins and tilde ranges that exist on purpose (e.g. `ssh-config` `~5.0.x` in `@theia/remote`, `diff`/`@types/diff` 5.x in `@theia/scm`, `perfect-scrollbar` `1.5.5` override). Check `git log -S'<pkg>' -- '<file>'` before changing one.
4. Root `overrides`: only for transitive packages no range bump can reach. Scope them to the parent when possible (`"nx": { "axios": … }`). Remove an override once nothing needs it any more (efcce0a7b dropped `yauzl`).
   After adding or changing an override, regenerate the lockfile: npm does not re-resolve a locked edge for a new override (#18005, #18149). Delete `node_modules` too (root and workspaces), not only `package-lock.json`, see Known issues. Confirm with `npm ls <pkg>` (no `invalid`) and that `grep -c '"resolved":' package-lock.json` is close to the old count.
5. Sync `allowScripts` in the root `package.json` with every lockfile entry that has `hasInstallScript` (`true` if needed, `false` if cosmetic), see lockfile-maintenance.md.
6. Fix compile errors and failing tests caused by new transitive types (see Known issues). Keep code changes minimal and comment casts.
7. Commit the regenerated `packages/core/README.md` (re-export versions, rewritten by `afterInstall` → `generate-theia-re-exports`).
8. Reduce the remaining vulnerabilities ([deps/vulnerabilities](../vulnerabilities/GUIDE.md) steps 3 to 7).
9. Packages that cannot be upgraded (major with API changes, ESM-only, breaks types): leave them, list them under "Currently not fixable" in the PR body, follow up separately. The Electron version moves in its own update (deps/electron), not here.
10. Commit `chore(deps): NPM upgrade after <version>` with a flat bullet list: ranges aligned, overrides added/removed (`override <pkg> (<parent>) to patched versions`), code adaptations, `reduces npm audit from <n> to <m>`. Unrelated cleanups found on the way (tooling removal, doc fixes) get their own commit (#18005).
    PR body (template): "What it does" with the same bullets plus the audit counts before/after, then "Currently not fixable" (package, severity, reason); "Follow-ups" with the issues for replacements and migrations; Attribution: ask the user who the contribution is on behalf of, leave it empty if nobody. Examples: #18005 (detailed), #18149 (short).
11. License check: run `npm run license:check:review` locally with a committer's Eclipse GitLab PAT in `DASH_TOKEN`. It opens one IP Lab ticket per unvetted package; post the ticket links as a PR comment. Merge only once the "3PP License Check" workflow is green (all tickets approved).

## Coupled versions

| When this changes | Also update |
| --- | --- |
| A resolved version in `package-lock.json` | The range in the declaring `package.json` (done by `--save`), `packages/core/README.md` for re-exported packages |
| A dependency gains or loses an install script | `allowScripts` in the root `package.json` |
| An override is added or changed | Full lockfile regeneration; floors of root overrides should not lag behind the package's own range (e.g. `dompurify`) |
| `engines.vscode` in sample plugins | Floor of `@types/vscode` there |
| dash-licenses snapshot version | `scripts/fetch-dash-licenses-jar.js`, `configs/license-check-config.json` |

## Checks

- `node scripts/verify-lockfile-platforms.js` (`libc` fields, `allowScripts` cross-check; also runs in CI).
- `git diff --stat <start commit>`: besides the lockfile only `package.json` files, `packages/core/README.md` and intended code fixes.
- `npm ci`, `npm run lint`, `npm run build`, `npm run test` (unit tests changed in #15688 because of new HTML attribute order).
- `npm run build:browser-only` if `@theia/filesystem` browser-only deps moved (`tar-stream`, #18005).
- `npm ls` for every package in `overrides`.
- `npm run license:check` (and `:review`, step 10).
- Smoke test: start browser and Electron examples; open the search-in-workspace input, SCM commit box and a notebook cell (React typing fixes landed there); if the MCP SDK moved, call the sample `test-tool` via the Theia MCP server.

## Known issues

### `node-gyp@13.2.0` fails extracting Node headers when an unscoped or `lerna`-scoped `tar` 7.x override is present

`node-gyp@13.2.0` moved to `tar@^8.0.2` and passes `input` (async iterator) to `tar.extract()` instead of piping to a stream. An unscoped `"tar": "^7.x"` override downgrades `node-gyp@13`'s `tar` to 7.x and fails with `There was a fatal problem while downloading/extracting the tarball`. A parent-scoped `"lerna": { "tar": "^7.x" }` override has the same effect because `lerna` transitively depends on `@npmcli/run-script` → `node-gyp@^13.0.0` → `tar@^8.0.2`, and npm cascades parent-scoped overrides across the entire `lerna` subtree. Remove the unscoped `tar` override and scope it strictly to `"scanoss": { "tar": "^7.5.24" }` (`scanoss` does not depend on `node-gyp` or `tar@8`), so `node-gyp@13` resolves `tar@8` (`node_modules/node-gyp/node_modules/tar`) while `scanoss` moves off `7.5.7`. (after 1.78.0)

### Scoped `lerna.minimatch` cascades across majors into `@npmcli/arborist`

npm applies a parent-scoped override (`"lerna": { "minimatch": "^11.0.20" }`) to the entire subtree beneath `lerna`, including `@npmcli/arborist` (which declares `minimatch@^10.0.3`). To patch only `lerna`/`nx`/`@nx/devkit`'s pinned `11.0.8` without crossing a major in `@npmcli/arborist`, use an exact-spec override (`"minimatch@11.0.8": "^11.0.20"`). (after 1.78.0)

### Unscoped `js-yaml` `^4.x` override makes `mocha@12` invalid

`mocha@12` declares `js-yaml@^5.0.0`, so an unscoped `"js-yaml": "^4.3.1"` override causes `npm ls js-yaml` to report `mocha/node_modules/js-yaml@5.x` as `invalid`. Scope the override to `"@istanbuljs/load-nyc-config": { "js-yaml": "^4.3.3" }` (the only remaining `js-yaml@3` consumer). (after 1.78.0)

### `npm ci` fails on Alpine / macOS / Windows CI after regenerating the lockfile

npm 10 (Node 22) pruned platform-specific optional deps (`@esbuild/*`, `@nx/nx-*`, `@parcel/watcher-*`) and `libc` fields for other platforms. Regenerate with the npm bundled with Node 24+; `verify-lockfile-platforms.js` catches missing `libc` fields. (#17741, 5ef180bee, 75c28f857)

### Override in `package.json` but `npm ls` still shows the old version as `invalid`

npm keeps the already locked edge when an override is added. Delete `package-lock.json` and regenerate. (#18005 for `uuid` under `trash`, #18149 for `uuid` and `@tootallnate/once`)

### Regenerated lockfile lacks `resolved`/`integrity` and overrides still `invalid`

Deleting only `package-lock.json` and running `npm install` with `node_modules` present builds the lockfile from the installed tree: ~1,950 of ~2,140 entries lost `resolved`/`integrity`, and the hoisted `@tootallnate/once` stayed at 1.1.2 despite the override. Remove `node_modules` (root and workspaces) as well, or run `npm install --package-lock-only` without `node_modules`. (after 1.77.0)

### `npm install` fails in `@theia/core` `afterInstall` without network access to schemastore.org

`download:json-schema` cannot fetch `catalog.json`; the lockfile and `packages/core/README.md` are already written by then. Locally an existing `packages/core/lib/browser/catalog.json` is enough for compile and tests; CI has network access. (after 1.77.0)

### `npm ci` fails on `native-keymap` without X11 headers and no root access

Install with `npm ci --ignore-scripts`, run `npm rebuild` for every `allowScripts` entry set to `true` except `native-keymap`, then `npx theia-patch`, `npm run -s compute-references` and `npx lerna run afterInstall`. Compile, lint and unit tests work; the Electron build and tests need the real native module. (after 1.77.0)

### `vsce package` of the sample plugins refuses: `@types/vscode` greater than `engines.vscode`

`--save` raised the `@types/vscode` floor above `engines.vscode`. Revert to the engine version; the caret still installs newer types. (#18005)

### React compile errors around `onResize` and `TextareaAutosize` props

`@types/react` updates changed the DOM prop types. Drop `onResize` filtering, pass `onPointerEnterCapture={undefined}` etc. (#13748, #15688)

### Duplicate `@types/express` / `@types/express-serve-static-core` type conflicts

While Theia was on Express 4, dependencies declaring `"@types/express": "*"` pulled 5.x next to 4.x, requiring `@types/express` pinned to `^4.17.x` in root devDependencies (#15147, #15415). With the upgrade to Express 5 (`@types/express` 5.0.6), `@modelcontextprotocol/sdk` and `@theia/core` share Express 5 and `qs` deduplicates without an `overrides.express.qs` entry.

### `entry.end()` in the browser-only download service no longer compiles

`tar-stream` 3.2.1 ships its own types (via `streamx`) that shadow `@types/tar-stream`. Call `entry.end(undefined)`. (#18005)

### MCP `registerTool` `inputSchema` no longer type-checks

`@modelcontextprotocol/sdk` resolves `zod/v4/core` through the hoisted zod 3.25 while `@theia/ai-mcp-server` uses zod 4. Cast to the SDK's `AnySchema`; pass a raw shape (`{}`) instead of `z.object({})` in the sample. (#17741)

### `@theia/scm` stops compiling after hoisting `diff` 8/9

Hoisting `diff` 8+ (e.g. via an override, Sinon 22, or Mocha 12) shadows `@types/diff@5` with `diff`'s bundled types (`ArrayDiff` missing). Mapping `"diff": ["../../node_modules/@types/diff/index.d.ts"]` in `packages/scm/tsconfig.json` keeps `@theia/scm` compiling against `@types/diff@5` until `@theia/scm` migrates off `diff@5`. (#17909, #18005)

### Build breaks after `ssh-config` minor bump

`ssh-config` 5.1+ breaks the `@theia/remote` build; keep `~5.0.x`. (#17151)

### `npm install` fails on a fresh checkout because of an ESLint plugin

`eslint-plugin-no-unsanitized` 4.1.5 dropped ESLint 8 while declared as `latest` (#17151); it was removed together with `eslint-plugin-react` and `configs/xss.eslintrc.json` during the ESLint 10 flat-config migration. Keep `eslint-plugin-no-null` pinned at `1.0.2`.

### ESLint 10 flat-config `RuleTester` and `Linter` failures on custom rules

In ESLint 9/10 flat config, `RuleTester` mounts the tested rule under the `rule-to-test/` prefix (so inline disable directives in tests must reference `rule-to-test/<rule>`), and `new Linter()` refuses to match filenames outside `cwd` (pass `new Linter({ cwd: path.dirname(filename) })` for temp-dir tests). Also set `linterOptions: { reportUnusedDisableDirectives: 'off' }` in `configs/base.eslint.mjs` so directives for `warnings.eslint.mjs` rules (like `@typescript-eslint/no-deprecated`) do not warn during `build.eslint.mjs` runs.

### Root `eslint.config.mjs` breaks `examples/api-tests/src/typescript.spec.js` (`Can execute code actions`)

Because `dbaeumer.vscode-eslint` is loaded in `test:browser`, a root `eslint.config.mjs` that matches `examples/api-tests/test-ts-workspace/demo-file.ts` causes ESLint to flag `@stylistic/quotes` on line 30 and insert an ESLint quick fix ahead of TypeScript's "Convert to namespace import" code action. Exclude `examples/api-tests/**` (and `sample-plugins/**`) in root `eslint.config.mjs` `ignores`. (#18418, #18453)

### Lerna 10 `--scope "@theia/!(example-)*"` includes `@theia/example-*` packages

Under Lerna 10 (`minimatch` 11), `--scope "@theia/!(example-)*"` matches `@theia/example-browser` and `@theia/example-electron`, causing `test:theia` to run browser/Electron integration tests during headless unit tests. Use `--scope "@theia/*" --ignore "@theia/example-*"` instead. (#18418, #18453)

### `theiaext test` still runs Mocha 11 after bumping Mocha 12 in `@theia/cli`

`electron-mocha@13.1.0` in root `devDependencies` pulls `mocha@11`, which npm hoists to root `node_modules/.bin/mocha` unless `mocha@^12` is also declared in root `devDependencies`. Declare `mocha@^12` at root so Mocha 12 is hoisted and `electron-mocha` nests Mocha 11. (#18418)

### CJS `dev-packages/*` and plain CJS scripts consuming ESM-only dependencies on Node >=24

Node >=24's native `require(esm)` sets `__esModule: true` on the returned module namespace object, so TypeScript's `tslib.__importDefault(require('esm-pkg'))` works in CommonJS `dev-packages/*` compiled with `NodeNext`. Plain JS CommonJS scripts must unwrap `.default` (e.g. `require('chalk').default`), except for packages like `yargs@18` that export `export { Yargs as 'module.exports' }` and return the function directly. For ESM-only re-exports in `@theia/core`/`@theia/electron`, `@theia/re-exports` emits `index.js` + `index.d.ts` stubs and `node scripts/esm/package-exports.mjs <pkg-dirs>` updates the package `exports` map. (#18418)

### `filenamify` 7 turns empty strings into the replacement character

Unlike `filenamify` 4 (which returned `''` for empty input), `filenamify` 7 returns the replacement character (`'_'`). Guard empty/whitespace-only inputs before calling `filenamify` (see `PluginDirectoryNamingImpl.directoryName`). (#18418)

### Electron postinstall fails sporadically on Node 24 (`extract-zip` race)

`yauzl` 3.4.0 reintroduced the race; the override was held at `~3.3.2` and removed once Electron 42.4 dropped `extract-zip`. (#17741, 98c400291, efcce0a7b)

### License check cannot download `dash-licenses.jar`

The wrapper used a broken Nexus 2 URL after the repo.eclipse.org upgrade, and 1.1.0 reports workspace packages as restricted. `scripts/fetch-dash-licenses-jar.js` (run by `license:check*`) pre-downloads 1.1.1-SNAPSHOT. (#17169, #17718)

### License check blocked for weeks by IP review of a new transitive package

`@vscode/vsce-sign-*` needed a "works with" approval. The tool was pinned to an older version, later removed from the lockfile entirely (fetched via `npx @vscode/vsce@3`). Prefer dropping dev tooling over waiting for IP review. (#13748, #18005)

## Log

Newest first. One entry per merged update and target branch.

| Date | Branch | From → To | PR | Notes |
| --- | --- | --- | --- | --- |
| 2026-12-21 | master | after 1.78.0 | TBD | Ranges aligned (incl. nested `undici` `^7.30.5` in `@theia/request` and `@theia/ai-core`); `opfs-worker` `2.3.1` → `2.4.0` (`@theia/filesystem`), `unzipper` `^0.9.15` → `^0.12.5` (`@theia/ffmpeg`); removed obsolete `dompurify` override; scoped `js-yaml` override to `@istanbuljs/load-nyc-config` (fixes `mocha@12` invalid edge); scoped `tar` override to `scanoss` (`^7.5.24`, lets `node-gyp@13.2.0` use `tar@8`); added `minimatch@11.0.8` → `^11.0.20` and scoped overrides for `open-collaboration-protocol` (`semver`) and `lerna` (`npm-packlist`, `semver`); `@types/vscode` held in sample plugins; reduces npm audit from 33 to 17 (0 critical). |
| 2026-11-26 | master | major upgrades after 1.77.0 | #18418 | Lerna 10 (drops `lerna`/`nx` overrides), ESLint 10 flat config (`eslint-plugin-import-x`, drops `xss.eslintrc.json`/`eslint-plugin-react`/`eslint-plugin-no-unsanitized`), Sinon 22, Mocha 12, Chai 6 (drops `chai-string`/`chai-spies`), jsdom 31, unused `http(s)-proxy-agent` removed, ESM-only runtime/dev deps (`uuid` 14, `cookie` 2, `p-debounce` 6, `filenamify` 7, `valid-filename` 5, `trash` 10, `mime` 4, `archiver` 8, `string-argv` 0.4, `fix-path` 5, `mermaid` 12, `electron-store` 12, `yargs` 18, `chalk` 6, `log-update` 8, `escape-string-regexp` 5, `write-json-file` 7), `@theia/re-exports` ESM stub support, and Express 5 (`body-parser` 2, drops `express.qs` override). Excluded: TypeScript 7, InversifyJS 8. |
| 2026-11-17 | master | after 1.77.0 | #18420 | Ranges aligned; puppeteer 25.17.0, minimatch 11, rimraf 6, zod floor 4.6.7 (drops zod 3); override `follow-redirects` (nx); `jsondiffpatch` override removed; `@types/vscode` held in sample plugins. Clean regen needed `node_modules` removed. Held back: `@vscode/proxy-agent`, `diff`, `mermaid` 12, lerna 10, TypeScript 7. |
| 2026-10-12 | master | after 1.76.0 | #18149 | Ranges aligned (incl. `@playwright/test` 1.63.0), `simple-git` 4.0.2 in ai-ide, scoped overrides for `axios` (nx) and `basic-ftp`, full regen so `uuid`/`@tootallnate/once` overrides apply. |
| 2026-09-15 | master | after 1.75.0 | #18005 | Overrides `pacote` (lerna), `smol-toml` (nx), `jsondiffpatch`, `qs` (express), `@tootallnate/once`; `tar-stream` type fix; `@types/vscode` held in sample plugins; `@vscode/vsce` dev dep and platform-restore tooling dropped. Held back: `decompress` (needs replacement), `ai`/`@ai-sdk/*` (v5 migration), `diff`, `stream-json` via `scanoss`. |
| 2026-08-12 | master | after 1.74.x | #17909 | Unused `less` removed; overrides `tar`, `adm-zip`, `uuid`, `serialize-javascript`, `js-yaml`, `dompurify`; `brace-expansion`/`@typescript-eslint/utils` overrides scoped. Held back: `electron` (own update), `@vscode/proxy-agent` (API change in `plugin-host-proxy.ts`), `diff`, `decompress`. |
| 2026-07-13 | master | after 1.73.x | #17741 | MCP SDK typing fixes; `yauzl` override `~3.3.2`; majors: esbuild 0.28, mocha 11, electron-mocha 13, nyc 18, dockerode 5, copy/compression-webpack-plugin, scanoss, vsce 3; lockfile-maintenance.md added. |
| 2026-06-18 | master | after 1.72.x | #17589 | Ranges aligned; ~40 IP tickets. |
| 2026-05-08 | master | after 1.71.x | #17446 | Ranges aligned; rebased over the esbuild switch. |
| 2026-04-10 | master | after 1.70.x | #17282 | First upgrade with range alignment. |
| 2026-03-13 | master | range alignment | #17151 | Root ranges aligned, `ssh-config` `~5.0.3`, ESLint plugins pinned, `@types/node` 22; jar download broken, checked locally. |
| 2026-03-03 | master | after 1.68.x | #16920 | Lockfile only. |
| 2025-11-17 | master | after 1.66.x | #16516 | Lockfile only. |
| 2025-10-03 | master | after 1.65.x | #16357 | Lockfile only. |
| 2025-09-11 | master | after 1.64.1 | #16264 | After Node 18 drop; `minimatch` in ai-ide aligned down to the repo version (mocha). |
| 2025-08-13 | master | after 1.62.0 | #15688 | `@types/react` fixes (notebook cell editor, search textarea), test assertions; IP review took ~2 months. |
| 2025-04-15 | master | after 1.60.0 | #15415 | Removed `@types/express-serve-static-core` pin. |
| 2025-03-12 | master | after 1.59.0 | #15147 | `@types/express` pinned; `preload.ts` typings, `Buffer` conversion in remote. |
| 2024-12-11 | master | after 1.50.0 | #13748 | `yarn upgrade`; `TextareaAutosize` props, dockerode stream check; open ~6 months (IP review of `vsce-sign-*`). |
| 2024-05-10 | master | after ~1.46.0 | #13423 | `yarn upgrade`, lockfile only. |
| 2024-02-21 | master | after 1.46.0 | #13312 | `yarn upgrade`, lockfile only. |
