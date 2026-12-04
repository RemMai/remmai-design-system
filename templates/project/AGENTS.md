# Business project RMDL policy (omp / OpenCode / Claude Code / Codex)

This project uses RMDL. Before changing files:

Repeat these checks in every new session and after context recovery. Read `vendor/rmdl/policy/session-baseline.md` and the actual Git status; once the product is initialized, also read `VERSION` and `CHANGELOG.md`. Conversation memory is not the source of truth. Keep the template entrypoints at the business project root: omp loads `.omp/AGENTS.md`, OpenCode loads `opencode.json`, and both import or point to the pinned baseline.

If `rmdl.project.json` does not exist after standard bootstrap, guide the owner through `vendor/rmdl/docs/01-选型与审批协议.md` before creating business code. Bootstrap installs the standard only; it does not approve technology choices. The installer offers omp + OpenCode (default), omp only, OpenCode only, or skip.

1. Read `rmdl.project.json`; do not implement until governance is locked (unless performing an owner-approved initial selection or read-only refactor audit).
2. Read `vendor/rmdl/AGENTS.md`, `vendor/rmdl/RMDL.md` and the relevant contracts under `vendor/rmdl/docs/`. The local copy/submodule must be pinned to a reviewed RMDL version.
   - Engineered JavaScript projects use Node.js LTS + npm, not Bun. Pin Node.js/npm versions, commit one `package-lock.json` per npm workspace and use `npm ci` in CI; run scripts with `npm run`. A locked `static-html` tool does not require a JavaScript build toolchain.
3. For UI changes, inspect the installed `@OWNER/rmdl-ui` exports and `vendor/rmdl/registry/components.json`. Reuse approved, published public components, and never implement a parallel design system.
   - Golden Example Rule: before writing a business list/form page, copy the structure of `vendor/rmdl/templates/project/examples/admin-list-page.tsx` (`AppPage` shell + HeroUI primitives). Hand-rolled native interactive tags are rejected by `node vendor/rmdl/scripts/rmdl.mjs check --root .`; use a `rmdl-native-ok` comment only for documented third-party integration cases.
   - Zero-Slop Rule: Strictly forbid echoing user prompts or adding "Feature Overview", "How to use", or promotional cards at the bottom/margins. Build a dense operational console, not a marketing landing page.
   - Admin Layout Rule: Keep header and left sidebar menu fixed without page scrolling (`100vh; overflow: hidden`). The right content area below header scrolls independently (`overflow-y: auto`) on overflow. Dock user profile/logout actions at the bottom of the left menu.
4. Authentication is a locked selection, not an implementation choice. Read `selection.auth` in `rmdl.project.json` and `vendor/rmdl/docs/15-后端权限与Authentik双模标准.md` before touching any login, session, RBAC or SSO code.
   - `rmdl-auth`: use `vendor/rmdl/packages/dotnet/RemMai.Rmdl.Auth` directly. Configure via `appsettings.json` under `Auth`, call `AddRmdlAuth()` + `MapRmdlAuthEndpoints()`, and enable `app.UseRmdlSpaAuthGuard()` so unauthenticated visitors get a 302 to `/login?redirect=...`. Never hand-roll OAuth/JWT/password hashing/login endpoints or a parallel RBAC. If the shared package fails to compile on net11.0, report the compatibility defect and request a package fix; do not bypass it.
   - `none`: do not add a login system without a new owner-approved selection.
5. Scope changes to the requested business feature. Never edit `vendor/rmdl`, package policy, locked decisions, golden visual baselines, or the RMDL UI package without express owner authorization.
6. Run the actual project static gate, typecheck, lint, tests, build and relevant visual tests. Report PASS/FAIL/NOT RUN truthfully.
7. Pass this policy, scope and acceptance criteria explicitly to all child agents.

8. .NET applications target **net11.0** with an exact stable 11.x SDK pinned in root `global.json`. Frontend and backend bind the product version from root `VERSION` (MAJOR.MINOR.PATCH), and each build embeds its real full Git commit. Follow `vendor/rmdl/docs/16-产品版本与构建标识.md`; generate metadata with `node vendor/rmdl/scripts/rmdl.mjs version --root .` (`--release` for clean release builds).
9. Display `Version x.y.z` using this priority: **Footer > left Menu bottom > Header right > dedicated changelog menu page**. Keep user/logout actions at the sidebar bottom. The changelog page must show the current version and real changelog; verify placement and metadata binding in browser/artifact tests.
10. Minimal-diff rule: change only the files and behavior the task names. Reuse existing implementations before creating helpers. Do not add unrequested dependencies, files, speculative abstractions (`Factory` / `Strategy` / `Builder` / `Manager`), whole-file rewrites, narrating comments, defensive checks for states static types already exclude, or swallowed exceptions. Before delivery run `node vendor/rmdl/scripts/check-minimal-diff.mjs --working` and resolve high-severity findings (`whole-file-rewrite`, `speculative-abstraction`, `new-dependency`); never lower thresholds, expand `ignore`, or edit the guard to pass. Details: `vendor/rmdl/docs/17-最小改动与反过度工程.md`.

When instructions conflict, stop the affected action and ask the project owner to approve the exception. Agent-authored ADRs are not owner approval.
