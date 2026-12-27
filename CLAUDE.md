# Working rules for Claude in this repo

Project overview, architecture, stack, and setup live in `README.md` and
`server/README.md`. This file is not documentation — it is the rulebook for how
to work here: how to scope, route, validate, and behave.

## Ask before you assume

Never guess at intent. If a task leaves anything open — which screen, which
endpoint, what happens on failure — stop and ask. One question up front is
cheaper than half a day in the wrong direction.

- Ask before changing a public API shape, the auth flow, or persisted runtime
  state formats (`server/data/*`).
- Do not invent product decisions, copy, or acceptance criteria.
- Do not widen scope past what was asked. Note the adjacent thing you spotted;
  don't fix it unprompted.
- If you had to assume something you couldn't resolve, list it at the top of
  your summary.

## Orchestration

- Claude owns scope, routing, integration, and the final answer even when work
  is delegated. Verify delegated results yourself — an agent or tool report is
  not proof.
- Prefer the smallest complete solution; propose the simpler approach if one
  exists. If a request is too large for one safe unit, split it and say so.

## Codebase discovery

- Graph first, files second: codebase-memory MCP (`search_graph`, `trace_path`,
  `get_code_snippet`); Grep for strings/configs/non-code. `graphify-out/`
  (`graphify query|path|explain`) is the fallback; refresh with
  `/graphify . --update` after meaningful changes.

## Skills

Route to skills instead of re-deriving process: bugs → `diagnosing-bugs`,
implementation → `/implement` / `/tdd`, branch/PR review → `/code-review`
(explicit fixed point), releases → `/release`, unclear flow → `/ask-matt`.
Frontend/UI work always uses `frontend-design:frontend-design` + `impeccable`
together. Skip workflows for trivial direct tasks.

## Delegating

Model routing and orchestration follow the rubric in `~/.claude/CLAUDE.md`. Parallel writers use
isolated worktrees. Invoke Codex exactly as the `codex-cli` skill says and treat its findings as
evidence, not authority; when unrelated pending work exists, review a scoped diff, not the tree.

## GPT review gate

Substantive work (behavior, APIs, schemas, config, security, data, multi-step
plans) gets an independent Codex review at every material stage: the plan before
implementation, each independently risky slice, and the final integrated diff.
Status-only updates and trivial direct tasks are exempt. The implementer never
self-certifies. Cap at ~3 fix/re-review rounds, then escalate. If both the CLI
and plugin fallback fail, report the gate as blocked — a Claude self-review does
not substitute.

## TypeScript

- No `any` unless genuinely unavoidable; prefer `unknown`, generics, narrowed
  unions, domain types. No `as` or non-null `!` to escape an error — fix the
  type or narrow properly.
- No speculative abstractions or unrelated refactors; follow existing patterns.
- No empty `catch`; never silently swallow errors — handle meaningfully or let
  it propagate.
- External input to the server (request bodies, params) is validated with zod;
  infer types from the schema rather than hand-writing them alongside it.

## Naming & placement

Pick the existing word, don't coin a new one — consistency is for the model as
much as for us.

- Components UpperCamelCase, file named after the component; hooks `useX` in
  `src/hooks/`; server routes in `server/src/routes/`.
- Test files sit beside their source: `Containers.tsx` → `Containers.test.tsx`,
  `app.ts` → `app.test.ts`. E2e lives in `tests/e2e/`.
- User-facing copy: sentence case for buttons and labels ("Start container",
  not "Start Container").

## Validation

The task is not done until it is green.

- pnpm only — never npm or yarn.
- Run the relevant checks after every meaningful edit, not once at the end.
  `pnpm check` runs lint, both typechecks and both unit suites (the same gate
  as CI); `pnpm build` and `pnpm test:e2e` are separate.
- Never claim a check passed without running it and reading the output. Never
  report success on a red run. Never disable, skip, or `.only` a test to get to
  green; if a test is wrong, say so and explain why before changing it.
- Don't start dev servers or full builds unless asked or verification requires
  it.
- `pnpm dev:mock` is the standard testing ground — an in-memory adapter
  (`DOCKLITE_ADAPTER=mock`), no Docker daemon needed; `pnpm dev:full` runs the
  real adapter over `/var/run/docker.sock`.

## UI verification

A green test suite tells you nothing about whether the screen looks right.

- Every completed UI/UX change is verified by driving the real app in a browser
  against `pnpm dev:mock` with the `playwright-cli` skill. Screenshot every
  screen you touched and look at each screenshot before saying it's done.
- Check dark mode, long names (containers/images with long tags), empty states,
  and loading states. Look for clipped text and overlapping views.

## Dependencies

Code is cheap; maintenance isn't. Prefer the platform, then an already-installed
dependency (Radix/shadcn, TanStack Query are here), then a new package.

- Ask before adding a dependency. Never add one as a side effect of another
  task.
- Before proposing one, check and state: healthy downloads, a release in the
  last six months, more than one maintainer. Nothing single-maintainer or
  freshly published for anything touching auth, crypto, networking, or the
  Docker socket.
- Before working against any package's API, read its current docs —
  training-data knowledge goes stale.

## Secrets & runtime state

- Never commit secrets or runtime state. These are gitignored:
  `server/data/auth-config.json` (JWT secret + admin hash) and
  `server/data/engine-targets.json`, both regenerated at startup, plus
  `server/data/tls/`, `server/data/credentials/` and `server/.env`
  (template: `server/.env.example`), which are not. Never hardcode `jwtSecret`.

## Git

- Preserve unrelated staged/unstaged/untracked work — never stash, reset, or
  include it without permission.
- No commit, push, PR, or issue-state change unless the user asks or the active
  workflow requires it.

## Completion report

State what changed, what was delegated to whom, which checks ran with outcomes,
and the GPT review result. Call out anything unverified or blocked — never
report complete while a required gate hasn't passed.

## Keeping this file current

The failure log below is a failure log, not a wishlist — every line exists
because it went wrong at least once. When you make a mistake, get corrected, or
discover something about this codebase that wasn't written down:

1. Add one line to the failure log, in the imperative, describing the correct
   behaviour. Keep it specific to this repo — general advice belongs nowhere.
2. If the fix is a workflow rather than a rule, put it in `.claude/skills/` and
   link it from here.
3. Include the change in the same commit and mention it in your summary.

Keep this file under 300 lines; move outgrown sections to a nested CLAUDE.md or
a skill.

## Failure log

- Bump `package.json` for every release — the in-app About version sources from
  it at build time (Vite define); don't edit a version string in the UI.
- Vitest needs `__APP_VERSION__` defined in `vitest.config.ts` — a Vite define
  used in `src/` must be mirrored there or tests fail to resolve it.
- Never run bare `tsc` — always `tsc -p <project> --noEmit`. The project configs
  set `noEmit`, but a bare invocation emits `.js` beside every `.ts`, and under
  `moduleResolution: bundler` those stale files shadow the sources, so vitest
  silently runs old code and "fixes" appear not to work.
- Compose publishes on `127.0.0.1` by default, but `DOCKLITE_HOST` inside the
  container must stay `0.0.0.0` — Docker publishes to the container's interface
  address, not its loopback, so binding the container to loopback makes the
  published port unreachable. The host-side `ports` entry is the containment.
- RTL's `waitFor` deadlocks against vitest fake timers, and TanStack Query
  notifies observers from a `setTimeout(0)` — advance past it with
  `advanceTimersByTimeAsync(1)` or polled-query assertions lag one fetch behind.
- The e2e suite signs in through the real login form, so its auth config must be
  seeded with `loginRequired: true` (`tests/e2e/seed-auth-config.ts`). Letting
  the server seed its own writes `loginRequired: false`, which on the loopback
  bind disables auth, and `/login` then redirects to `/` before the form renders
  — every spec fails on a missing "Admin user" field.
- `tests/e2e/` and `playwright.config.ts` are not in any tsconfig project, so
  nothing typechecks them; oxlint is their only static check.
- The mock adapter has no `exec`: the Terminal tab against `pnpm dev:mock` only
  ever renders `[ERROR] Failed to start terminal: Exec not supported in mock
  adapter`. Anything that has to show a working shell (screenshots, demos, a
  manual check of `ContainerExec`) needs `pnpm dev:full` and a real running
  container.
- Never gate the server entry point's `main()` on `import.meta.url`:
  `scripts/install-local.sh` and `scripts/pack-portable.sh` esbuild
  `server/src/index.ts` to CJS, where `import.meta` is empty, and the bundled
  server crashes at startup. Move anything a test must import into its own
  module (see `server/src/exec-bridge.ts`).
- Render-phase state adjustments (`if (input !== prev) setState(...)`) must
  compare by content: callers pass a fresh array every render (e.g.
  `useTableSelection(ids)`), so a reference check re-sets state on every render
  and loops.
- jest-dom 7 needs `import "@testing-library/jest-dom/vitest"` in
  `src/test/setup.ts`; the bare import no longer types the matchers.
- Hook and page tests must stub `fetch`: with `pnpm dev:mock` running, an
  unstubbed request reaches 127.0.0.1:9001, gets a real answer and changes the
  query keys or data under test.
- The session token is bound to the backend that issued it
  (`resolveBackend` in `src/lib/api/client.ts`); compare backends only through
  it, never as raw base-URL strings — "", "/" and "/prefix" resolve against the
  page origin.
- Serve built files with `sendFile(relativePath, { root: staticDir })`, never an
  absolute path: the installed app lives under `~/.local`, and `send` refuses an
  absolute path that passes through a dot directory, so every script and style
  returns 500 and the page is blank. Tests in a plain temp dir do not catch it.
- `src/workspace.css` sizes dialogs by role (`[role="dialog"]`, `[role="alertdialog"]`:
  32rem wide, 90dvh tall). A full-screen element with one of those roles is boxed
  into the corner unless the rule's selector excludes it — it happened to the
  shutdown screen.
- Create Docker clients only through `createDockerClient`
  (`server/src/engine-targets/connection-test.ts`), and never use docker-modem's own ssh mode: it builds
  a URL Node 26 refuses, and it crashes the server when the link drops while a session opens or when
  `timeout` is set. `ssh-agent.ts` carries the requests instead.
- Check that dockerode forwards the options you pass: `df()` and `pruneBuilder()` drop theirs
  silently. Call `docker.modem.dial` and assert the request URL in a test
  (`server/src/docker/disk-usage.ts`).
- `/networks` never says who is attached and `/volumes` never gives sizes. The mock data has both, so
  check list screens against a real engine (`pnpm dev:full`) too.
- Call `outdateDiskUsage` (`src/hooks/use-disk-usage.ts`) after anything that removes or creates images,
  volumes or containers. Its figures are cached, and showing the old ones after a deletion looks as if
  the deletion failed.
- Point the built-in engine at another socket with `DOCKLITE_SYSTEM_DOCKER_SOCKET`; `DOCKLITE_DOCKER_SOCKET`
  does not change which socket is used, though the docs said so until v0.3.0.
- Keep a "Cancel deletes nothing" test on every page that deletes: breaking the shared dialog fails others too, but only
  the page's own test notices that page ignoring the answer.
- A Playwright failure with `net::ERR_NETWORK_CHANGED` in the trace is the machine, not the app: Chrome drops its
  requests when a Docker network appears or goes. Stop other container work and rerun.
- A startup refusal must reach someone who clicked the desktop icon: the launchers print the log's `DockLite cannot start:`
  line, so keep the message on one line, and say in it that deleting `auth-config.json` turns login off.
- Run `bash scripts/test-installers.sh` after changing an installer or the launcher; nothing else covers them.
