# DockLite Backend

The backend is a lightweight local bridge between the browser UI and Docker on Linux.

## Modes

- Default: real Docker adapter over `/var/run/docker.sock`
- Mock: in-memory adapter for tests and smoke runs

## Run

```bash
pnpm server:dev
```

Mock mode:

```bash
pnpm server:dev:mock
```

## Defaults

- Binds `127.0.0.1:9001` in development. The installed desktop app uses port `9010`.
- Seeds an admin from `DOCKLITE_ADMIN_USERNAME` / `DOCKLITE_ADMIN_PASSWORD`, falling back to `admin` / `admin`.
- On a loopback bind, a fresh install skips the login wall (see `runtime/config.ts` `allowAuthBypass`). A non-loopback bind always requires login.
- A non-loopback bind additionally refuses to start while the seeded password is still the built-in `admin` (see `runtime/config.ts` `assertBindIsServable`). Set `DOCKLITE_ADMIN_PASSWORD` before the first boot, or bind loopback and change the password under Settings.

## Security rules

Whoever controls DockLite controls the Docker socket, which with a normal Docker install means root on the host. Keep these true when changing the server:

- **The bind address decides who may skip login**, never a request header. A forwarded header is not proof that a request is local.
- **Every state-changing request and every terminal checks the `Origin` a browser sends** (`http/origin.ts`). CORS does not cover WebSockets.
- **The sign-in token never goes in a URL.** While login is on, log streams and terminals use a single-use ticket that expires in 30 seconds.
- **The browser stores the sign-in token and nothing else secret.** Login and engine responses never include password hashes or
  credential paths. Container details do show whatever Docker reports, including environment variables.
- **Changing the password ends every other sign-in, and turning login back on ends all of them.** Terminals and log streams that are already open stay open until they are closed.
- **`auth-config.json` is written for its owner only.** The server refuses to start if its permissions let other users edit it, or if
  another user owns it. As root, which is how Compose runs it, the owner is not checked.
- **After 5 failed logins in a minute, an IP address has to wait.** Proxy headers are ignored, so everyone behind one proxy shares
  that limit.
- **Remote engines use SSH or TCP with TLS.** Plain TCP is rejected, and an SSH host must match `known_hosts`.
- **SSH and TLS file paths entered in the browser must be inside `DOCKLITE_CREDENTIAL_DIRS`.** Most failed connection tests
  return one general message and log the reason, so they say little about the network or the host's files.

DockLite has no HTTPS of its own, and over plain HTTP the password and token cross the network readable. To use it from
another machine, prefer an SSH tunnel to a loopback bind. An HTTPS proxy also works in front of the installed app, or of a server
running with `DOCKLITE_REMOTE_ENABLED=1`, if it passes the original `Host` header and WebSockets. **A proxy in front of a
loopback bind publishes DockLite without a login**, because a fresh install skips it: change the default password and turn on
**Require login** first.

Auth, remote engine targets, and the desktop app install are covered in the [root README](../README.md).
