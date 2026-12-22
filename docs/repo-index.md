# DockLite Web Repo Index

## What This App Is

DockLite Web is a local-first Docker UI for Ubuntu with two runtime parts:

- A React frontend served in the browser
- A lightweight local backend that talks to Docker over a Unix socket

It is no longer a mock-only prototype. The app can run against:

- A real local Docker Engine
- A mock backend for smoke tests and UI development

## Product Direction

The intended product remains:

- Faster and lighter than Docker Desktop
- Browser-based
- Same-device and local-first
- Compatible with the Docker CLI mental model

Important constraint:

- A browser cannot open `unix:///var/run/docker.sock` directly
- DockLite therefore needs the local backend bridge that exposes constrained HTTP/WebSocket APIs to the frontend

## Tech Stack

- Vite 8
- React 19
- TypeScript 7
- Tailwind CSS v4
- `shadcn/ui` and Radix UI
- React Router 7
- TanStack Query for resource queries and mutations
- Express 5 + `ws` for the local backend
- `dockerode` for Docker Engine access
- `argon2` + JWT (HS256) for local admin auth, with a loopback-gated login bypass
- Vitest + Testing Library
- Playwright for smoke coverage
- oxlint for linting
- pnpm 11 with supply-chain gates (`minimumReleaseAge`, `trustPolicy: no-downgrade` in `pnpm-workspace.yaml`)

## File Map

### Frontend Shell

- [`src/main.tsx`](../src/main.tsx): React bootstrap and font imports
- [`src/App.tsx`](../src/App.tsx): providers, router, and top-level routes
- [`src/components/AppLayout.tsx`](../src/components/AppLayout.tsx): shell layout with sidebar and routed content
- [`src/components/AppSidebar.tsx`](../src/components/AppSidebar.tsx): navigation and engine status indicator

### Frontend Pages

- [`src/pages/Dashboard.tsx`](../src/pages/Dashboard.tsx): engine summary, resource stats, and container actions
- [`src/pages/Containers.tsx`](../src/pages/Containers.tsx): filterable list, compose grouping, run/start/stop/restart/remove, logs, and terminal
- [`src/pages/Images.tsx`](../src/pages/Images.tsx): image list, pull, remove, copy image IDs, filter by use
- [`src/pages/Volumes.tsx`](../src/pages/Volumes.tsx): volume list with sizes, create, remove, filter by use
- [`src/pages/Networks.tsx`](../src/pages/Networks.tsx): network list, create, remove
- [`src/pages/DiskUsage.tsx`](../src/pages/DiskUsage.tsx): what Docker takes up, what is not in use, clearing the build cache
- [`src/pages/ContainerDetails.tsx`](../src/pages/ContainerDetails.tsx): per-container overview, inspect, stats, and shell tabs
- [`src/pages/Login.tsx`](../src/pages/Login.tsx): admin sign-in when login is required
- [`src/pages/DockerSettings.tsx`](../src/pages/DockerSettings.tsx): backend URL, engine target switching, connection test, admin credentials, require-login toggle

### Frontend Data Layer

- [`src/lib/api/types.ts`](../src/lib/api/types.ts): shared frontend/backend API contracts
- [`src/lib/api/client.ts`](../src/lib/api/client.ts): HTTP client and base URL persistence
- [`src/lib/api/resources.ts`](../src/lib/api/resources.ts): resource-level request helpers
- [`src/hooks/use-engine.ts`](../src/hooks/use-engine.ts): engine queries and mutations
- [`src/hooks/use-containers.ts`](../src/hooks/use-containers.ts): container and compose actions
- [`src/hooks/use-images.ts`](../src/hooks/use-images.ts): image queries and mutations
- [`src/hooks/use-volumes.ts`](../src/hooks/use-volumes.ts): volume queries and mutations
- [`src/hooks/use-networks.ts`](../src/hooks/use-networks.ts): network queries and mutations
- [`src/hooks/use-disk-usage.ts`](../src/hooks/use-disk-usage.ts): disk usage, marking it out of date, clearing the build cache
- [`src/hooks/use-live-updates.ts`](../src/hooks/use-live-updates.ts): refreshes the lists when the engine reports a change
- [`src/hooks/use-auth.ts`](../src/hooks/use-auth.ts): session, login, credential, and require-login mutations
- [`src/components/ShutdownProvider.tsx`](../src/components/ShutdownProvider.tsx): in-app Quit and the post-shutdown terminal screen
- [`src/lib/mock-data.ts`](../src/lib/mock-data.ts): fixture data used by the mock adapter

### Backend

- [`server/src/index.ts`](../server/src/index.ts): HTTP server bootstrap and terminal WebSocket upgrade handling
- [`server/src/app.ts`](../server/src/app.ts): Express app, routing, CORS, error handling
- [`server/src/engine-manager.ts`](../server/src/engine-manager.ts): engine target registry and per-request backend resolution
- [`server/src/docker/client.ts`](../server/src/docker/client.ts): real Docker adapter and mock adapter
- [`server/src/docker/changes.ts`](../server/src/docker/changes.ts): turns engine events into the lists they make out of date
- [`server/src/docker/disk-usage.ts`](../server/src/docker/disk-usage.ts): disk usage figures and clearing the build cache
- [`server/src/routes/engine.ts`](../server/src/routes/engine.ts): engine info and target selection routes
- [`src/components/MonitoringRow.tsx`](../src/components/MonitoringRow.tsx) edits restart policy and log watches in the inventory.
- [`server/src/monitoring.ts`](../server/src/monitoring.ts) owns active-engine log watches, persisted patterns and match counts.
- [`server/src/routes/containers.ts`](../server/src/routes/containers.ts): container and compose routes
- [`server/src/routes/logs.ts`](../server/src/routes/logs.ts): SSE log streaming
- [`server/src/routes/events.ts`](../server/src/routes/events.ts): SSE stream of changed lists
- [`server/src/routes/disk-usage.ts`](../server/src/routes/disk-usage.ts): disk usage and build cache routes
- [`server/src/http/event-stream.ts`](../server/src/http/event-stream.ts): the SSE connection handling both streams share
- [`server/src/routes/images.ts`](../server/src/routes/images.ts): image routes
- [`server/src/routes/volumes.ts`](../server/src/routes/volumes.ts): volume routes
- [`server/src/routes/networks.ts`](../server/src/routes/networks.ts): network routes
- [`server/src/routes/auth.ts`](../server/src/routes/auth.ts): login, credential, and require-login routes
- [`server/src/auth/`](../server/src/auth): config store, argon2 password hashing, and JWT middleware
- [`server/src/runtime/config.ts`](../server/src/runtime/config.ts): host/port/remote-mode + the `allowAuthBypass` loopback gate
- [`server/src/engine-targets/store.ts`](../server/src/engine-targets/store.ts): persisted engine targets
- [`server/src/engine-targets/connection-test.ts`](../server/src/engine-targets/connection-test.ts): creates every Docker client, tests connections, verifies SSH host keys
- [`server/src/engine-targets/ssh-agent.ts`](../server/src/engine-targets/ssh-agent.ts): carries Docker requests over a shared SSH login

### Packaging

- [`scripts/install-local.sh`](../scripts/install-local.sh): builds a standalone release and installs the Linux desktop app (`pnpm app:install`)
- [`scripts/pack-portable.sh`](../scripts/pack-portable.sh): builds the portable release bundle (`pnpm app:pack`)
- [`scripts/install-portable.sh`](../scripts/install-portable.sh): the installer inside that bundle

## Current Runtime Behavior

### Desktop app & auth

- `pnpm app:install` builds a self-contained release under `~/.local/share/docklite` with a dock launcher; the installed app binds `127.0.0.1:9010` and serves the frontend same-origin.
- Fresh installs default to login-off for zero-friction local use; the bypass is honored only on a loopback bind (`allowAuthBypass`), so a network-exposed instance always requires login. The wall can be re-enabled in Settings.

### Engine

- The frontend polls engine info every 30 seconds
- Lists refresh as soon as the engine reports a change, over SSE; polling (containers every 10 seconds, the other lists every 30) stays as the fallback
- Settings can list and switch between discovered engine targets
- The system Docker socket and a Docker Desktop for Linux entry are listed from the start; users can also add and save SSH and TCP/TLS remote engine targets from Settings

### Containers

- Dashboard and Containers share a paged inventory. Project actions use Docker Compose labels and check the membership shown to the user.
- Supports run, start, stop, restart, remove, and compose-group start/stop/remove. Compose groups follow `depends_on`, and start waits for health checks
- Streams logs over SSE
- Opens an interactive shell over WebSocket when the container is running
- Shows CPU, memory, and network stats when the real adapter can collect them

### Images, Volumes, Networks

- Images: list all tags, pull with progress, remove one of several tags or the image
- Volumes: list with measured sizes, create, remove
- Networks: list, create, remove
- Mock mode supports the same surface area with in-memory fixture state

### Settings

- Persists the backend base URL in local storage
- Can test backend connectivity
- Exposes the selected Docker endpoint and API version

## Current Gaps

### Product Gaps

- No build progress UI
- No Compose project inspect/details view (container inspect exists; compose is still group actions only)
- Confirmations show the affected resources. Resource requests carry a revision of the selected backend.

### UX follow-up

- Check the responsive workflows on physical devices and with a screen reader.
- Disconnected and permission states exist, but the diagnostics are still basic
- Terminal behavior is functional but not yet deeply productized

### Engineering Gaps

- The production frontend bundle is large enough to trigger Vite chunk warnings

## Testing Status

Current automated coverage includes:

- Frontend tests cover the shell, pages, hooks, logs, confirmations and resource selection.
- Backend tests cover routes, adapters, authentication, engine revisions and stale project membership.
- Playwright covers auth, engine targets, resources, detail tabs, responsive actions, failure isolation and stack scope.

Important caveat:

- The Playwright specs run against the mock backend, not a real Docker daemon on the machine

## Suggested Near-Term Work

1. Add an inspect/details flow for Compose projects (containers already have one).
2. Repeat the daemon benchmark on disposable local and remote targets.
3. Reduce the large frontend bundle with route or feature-level code splitting.
4. Broaden Playwright coverage against a real Docker daemon, not just the mock backend.
