<p align="center">
  <img src="docs/assets/hero.svg" alt="DockLite, a native Docker GUI for Linux with no virtual machine" width="900">
</p>

<p align="center">
  <strong>DockLite</strong> is a browser-based Docker GUI for Linux. It drives the Docker Engine you already
  run, so there is no Electron shell and no virtual machine to boot.
</p>

<p align="center">
  <a href="docs/assets/docklite-explainer.mp4">
    <img src="docs/assets/docklite-explainer-poster.jpg" alt="DockLite explainer video: 26 MB, in your browser" width="720">
  </a>
  <br>
  <sub>▶ <a href="docs/assets/docklite-explainer.mp4">Watch the 1-minute explainer</a>: why DockLite exists, how it works, and a quick tour of the app.</sub>
</p>

---

## Why DockLite?

On Linux, Docker Desktop doesn't run Docker directly. It runs it inside its own Linux virtual machine.
That VM is a multi-gigabyte disk image with a second kernel, a second copy of `dockerd`, and its own
isolated image and volume storage. Anything you pull or build is stored inside the VM, kept separate from
the host you actually boot.

Removing it made the cost concrete. A single machine gave back:

```text
/opt/docker-desktop                    the Electron app
/usr/lib/docker/cli-plugins            bundled compose/buildx plugins
/usr/local/bin/com.docker.cli          the desktop CLI shim
~/.docker/desktop                      the 64 GB Linux VM disk image  <-- the big one
```

DockLite takes a different route. It is a small local bridge plus a browser UI that talks to the **native
Docker Engine** (`/var/run/docker.sock`) already on your host. There is no VM to boot and no storage to
duplicate.

<p align="center">
  <img src="docs/assets/storage.svg" alt="Docker Desktop's 64 GB VM image versus DockLite's 26 MB install, about 2,500 times lighter" width="820">
</p>

|  | Docker Desktop (Linux) | DockLite |
|---|---|---|
| Runs the engine in | a bundled Linux VM | the native host engine (no VM) |
| Disk footprint | **~64 GB** VM disk image | **~26 MB** app; the prebuilt release adds its own Node runtime (~145 MB) |
| Image & volume storage | separate, inside the VM | shared host storage, nothing duplicated |
| Always-on cost | the VM runs whenever Docker is up | just the `dockerd` you already run |
| Interface | Electron desktop shell | your browser |
| Launch model | always-on tray app | on demand; close the tab and the engine stays up |

---

## Architecture

The layer DockLite removes is the point of the whole thing: no guest VM sits between the UI and your
containers.

<p align="center">
  <img src="docs/assets/architecture.svg" alt="Docker Desktop for Linux runs the engine inside a Linux VM with its own separate 64 GB disk; DockLite drives the native host dockerd through a 26 MB bridge and shares host storage" width="840">
</p>

A browser can't open `unix:///var/run/docker.sock` on its own, so DockLite ships a thin backend that
exposes a constrained HTTP/WebSocket API to the frontend. That bridge is the only moving part it adds.

---

## Install as a desktop app (Linux)

**Requires Docker** installed and running, with your user in the `docker` group.

### Option A — prebuilt release (no clone, no build)

Grab the portable bundle from [Releases](https://github.com/amali01/docker-lite-web/releases), extract, and
install under `~/.local`. It ships its own Node runtime, so nothing else is needed:

```bash
tar -xzf docklite-portable-x86_64.tar.gz
cd DockLite && ./install-portable.sh
```

Works on x86_64 Linux with glibc ≥ 2.34 (Ubuntu 22.04+, Fedora 35+, and newer).

### Option B — build from this repo

Build a standalone release and install it under `~/.local` with a launcher icon. The installed app runs
independently of this repo:

```bash
pnpm app:install
```

To produce the portable bundle yourself (e.g. to carry to another machine), run `pnpm app:pack` — it emits
`dist-portable/docklite-portable-<arch>.tar.gz`.

<p align="center">
  <img src="docs/assets/launch.svg" alt="Running docklite starts the server on 127.0.0.1:9010 and opens the browser" width="680">
</p>

Clicking the **DockLite** icon in your app grid or dock (or running `docklite`) starts the server on
`http://127.0.0.1:9010` if it isn't already up, then opens it in your browser. Close the tab and the
server keeps running. The engine is never touched.

<p align="center">
  <img src="docs/assets/launch-flow.svg" alt="Clicking the DockLite icon starts the server on 127.0.0.1:9010 if it is not already running, then opens a browser tab; closing the tab keeps the server running, Quit stops it" width="900">
</p>

**Command line**

```bash
docklite          # start if needed, then open the browser
docklite start    # start in the background, don't open a tab
docklite stop     # stop the background server
```

**What it installs**

| Path | Purpose |
|---|---|
| `~/.local/share/docklite/app` | the built frontend and bundled server (replaced on upgrade) |
| `~/.local/share/docklite/data` | credentials and saved engine targets, kept across upgrades |
| `~/.local/bin/docklite` | the launcher command |
| `~/.local/share/applications/docklite.desktop` | app-grid / dock entry, with a **Quit** action |

**Upgrade** by re-running `pnpm app:install`. It stops the old version, swaps in the new build, and
restarts it if it was running. Your data is left in place.

**Uninstall**

```bash
docklite stop
rm -rf ~/.local/share/docklite            # drop this line to keep your data
rm -f  ~/.local/bin/docklite \
       ~/.local/share/applications/docklite.desktop \
       ~/.local/share/icons/hicolor/scalable/apps/docklite.svg
```

---

## Local by default

DockLite is built to run on your own machine, so a fresh install skips the login wall and opens straight
to the dashboard. That shortcut is gated, not blanket:

- The login bypass applies only when the server is bound to a loopback address (`127.0.0.1` or `::1`),
  which is how the desktop launcher runs it. Bind it to anything reachable off-box and login comes back,
  no matter what the setting says.
- You can turn the login wall back on any time in **Settings → Require login**. Re-enabling it revokes
  existing sessions.
- Existing installs keep whatever they had. The new default applies to brand-new installs only.

To reach DockLite from another machine, build the frontend for same-origin use and run the server in remote
mode with a non-loopback bind. Login is then enforced automatically, and so is a real password:

```bash
VITE_API_BASE_URL="" pnpm build
DOCKLITE_ADMIN_PASSWORD='choose-a-real-password' \
DOCKLITE_REMOTE_ENABLED=1 DOCKLITE_HOST=0.0.0.0 pnpm server:dev
```

The first boot seeds an admin from `DOCKLITE_ADMIN_USERNAME` and `DOCKLITE_ADMIN_PASSWORD`, falling back
to `admin` / `admin`. **The server refuses to start on a non-loopback bind while that built-in password is
still active** — it would hand the Docker socket, and therefore host root, to anyone who can reach the
port. Set `DOCKLITE_ADMIN_PASSWORD` before the first boot, or change the password under Settings on a
loopback bind first. `DOCKLITE_ADMIN_PASSWORD` is read only when the admin is seeded; delete
`server/data/auth-config.json` to re-seed an existing install.

`docker compose up` publishes both services on `127.0.0.1` only. Set `DOCKLITE_BIND_ADDRESS=0.0.0.0` to
expose them deliberately; see the comments at the top of `docker-compose.yml`.

DockLite has no HTTPS of its own, so use an SSH tunnel or an HTTPS proxy on any network you do not trust. Before you put
a proxy in front, change the default password and turn on **Require login**: a fresh desktop install
has no login, and the proxy would publish it that way. See the [security rules](./server/README.md#security-rules).

---

## What works

- Engine and system information
- Containers: list, run, start, stop, restart, remove, streaming logs, interactive shell
- Compose projects: grouped view with start, stop, and remove, in dependency order; start waits for health checks
- Images: list, pull, remove, and find the unused ones
- Volumes: list with sizes, create, remove, and find the unused ones
- Networks: list, create, remove
- Disk usage: what Docker takes up and what is not in use, and clearing the build cache
- Live updates: containers, images, volumes and networks changed from a terminal or another tool show up at once
- Multiple engine targets (local socket, SSH and TCP with TLS), switchable from the UI. An SSH host needs the
  Docker command line installed and its key in `known_hosts`
- In-app **Quit**, and a **mock backend** mode for smoke tests and UI development

### Container monitoring

On Dashboard or Containers, click an empty part of a container row or the activity icon beside its ID to open **Monitoring options**. The container name still opens full details.

**Auto-restart** edits Docker’s restart policy. Choose Off, On failure (with a retry limit), Unless stopped or Always, then apply the change. Docker manages restarts even when DockLite is closed. For Compose workloads, also update your Compose file to retain the policy when the container is recreated.

**Monitor logs** watches new output on the selected engine. Enter up to 12 comma-separated phrases of at most 80 characters each. Save to start monitoring. Matches ignore case and count once per line. The row shows the count and the panel shows the last pattern and time. To try it with the mock engine, watch `heartbeat` on a running container.

The server watches up to 64 containers per engine. It stores rules by target and container ID beside the engine targets file. Avoid entering secrets as patterns. Counts stay in memory and reset when watches restart. Closing the browser leaves monitoring active. Switching engines or stopping the server stops the stream. When DockLite reconnects it follows new output without replaying missed lines. Recreated containers have new IDs and need new rules.

---

## Develop

```bash
pnpm install

pnpm dev:mock     # frontend + in-memory backend (no Docker daemon needed)
pnpm dev:full     # frontend + real Docker backend over /var/run/docker.sock
pnpm dev          # frontend only
pnpm server:dev   # backend only
```

`pnpm dev:mock` is the standard testing ground: an in-memory adapter, no daemon required. To run the
frontend and backend together in containers, use `DOCKLITE_ADMIN_PASSWORD='choose-a-real-password' make compose-up`
(the backend refuses to start on the built-in password there), and `make compose-down` to stop.

**Dependency policy.** Installs are gated by supply-chain rules in `pnpm-workspace.yaml`: package
versions younger than 7 days are refused (`minimumReleaseAge`), and a package whose trust signals weaken
between updates fails the install (`trustPolicy: no-downgrade`). Most npm malware is published and pulled
within days, so the delay means it never reaches this repo. If `pnpm add` rejects a fresh release you
need today, add an exact-version entry to the exclusion list in `pnpm-workspace.yaml` and delete it once
the version clears the window.

Check Docker access before running the real backend:

```bash
./server/scripts/check-docker-access.sh
# if your user can't reach Docker:
sudo usermod -aG docker "$USER"   # then re-login
```

**Validation**

```bash
pnpm lint
pnpm exec tsc -p tsconfig.app.json --noEmit
pnpm server:typecheck
pnpm test
pnpm server:test
pnpm build
pnpm test:e2e
```

---

## Configuration

| Variable | Default | Purpose |
|---|---|---|
| `DOCKLITE_PORT` | `9001` dev, `9010` installed app | server port |
| `DOCKLITE_HOST` | `127.0.0.1`; `0.0.0.0` in remote mode | bind address; a non-loopback value forces login, and refuses to start on the built-in password |
| `DOCKLITE_REMOTE_ENABLED` | `0` | serve the built frontend same-origin |
| `DOCKLITE_SYSTEM_DOCKER_SOCKET` | `/var/run/docker.sock` | Docker socket of the built-in engine |
| `DOCKLITE_CREDENTIAL_DIRS` | `~/.ssh` and `server/data/credentials` | folders SSH and TLS files may be read from, separated by `:` |
| `DOCKLITE_ADAPTER` | real | set to `mock` for the in-memory adapter |
| `DOCKLITE_ADMIN_USERNAME` / `DOCKLITE_ADMIN_PASSWORD` | `admin` / `admin` | seeded admin credentials; a real password is required for a non-loopback bind |
| `DOCKLITE_BIND_ADDRESS` | `127.0.0.1` | compose only: host address the published ports bind to |
| `DOCKLITE_AUTH_JWT_SECRET` | generated | JWT signing secret (never commit it) |

Runtime state lives in `server/data/`. `auth-config.json` and `engine-targets.json` are generated at startup;
SSH and TLS files are yours to add. All of it is gitignored. Never commit it.

---

## Docs

- [Repo Index](./docs/repo-index.md)
- [Product Vision](./docs/product-vision.md)
- [Local Dev](./docs/local-dev.md)
