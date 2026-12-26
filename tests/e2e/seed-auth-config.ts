import { realpathSync } from "node:fs";
import { chmod, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { hashSeedPassword } from "../../server/src/auth/password";

/**
 * Seeds the e2e auth config with loginRequired: true. A self-seeding server writes
 * loginRequired: false, which on a loopback bind skips the login form the specs use.
 */

/** realpath() of the deepest existing ancestor, so a symlink cannot aim the write outside the temp directory. */
function resolveSymlinks(target: string): string {
  const tail: string[] = [];
  let head = target;

  for (;;) {
    try {
      return join(realpathSync(head), ...tail);
    } catch {
      const parent = dirname(head);
      if (parent === head) {
        return target;
      }
      tail.unshift(basename(head));
      head = parent;
    }
  }
}

async function main() {
  const requestedPath = process.env.DOCKLITE_AUTH_CONFIG_PATH;

  if (!requestedPath) {
    throw new Error("DOCKLITE_AUTH_CONFIG_PATH must be set when seeding the e2e auth config");
  }

  // Writes a public JWT secret and admin password: refuse anything outside the temp directory. Both sides are realpath'd.
  const filePath = resolveSymlinks(resolve(requestedPath));
  const temporaryRoot = resolveSymlinks(resolve(tmpdir()));
  const relativeToTemp = relative(temporaryRoot, filePath);

  if (relativeToTemp.startsWith("..") || relativeToTemp.split(sep).includes("..") || filePath === temporaryRoot) {
    throw new Error(
      `Refusing to seed test credentials at ${filePath}: it is outside ${temporaryRoot}. ` +
        "This script writes a known secret and is only ever for the e2e server.",
    );
  }

  const config = {
    adminUsername: "admin",
    adminPasswordHash: await hashSeedPassword("admin"),
    authVersion: 1,
    // Fixed so tokens survive a restart within one run; test-only.
    jwtSecret: "docklite-e2e-jwt-secret-not-for-real-use",
    // auth.spec.ts asserts the "Default credentials are active." notice.
    defaultCredentialsActive: true,
    loginRequired: true,
    updatedAt: new Date().toISOString(),
  };

  await mkdir(dirname(filePath), { recursive: true, mode: 0o700 });
  await chmod(dirname(filePath), 0o700);
  await writeFile(filePath, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
  await chmod(filePath, 0o600);

  console.log(`Seeded e2e auth config at ${filePath} (login required)`);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
