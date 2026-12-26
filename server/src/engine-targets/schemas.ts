import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, delimiter, dirname, isAbsolute, join, resolve, sep } from "node:path";
import { z } from "zod";

const nonEmptyString = z.string().trim().min(1);

/**
 * Credential paths come from the client, so each must resolve inside an allowlisted directory. Otherwise the
 * distinct errors for missing, unreadable and wrong-type files become a file-existence oracle.
 * DOCKLITE_CREDENTIAL_DIRS (path.delimiter-separated) replaces the defaults: ~/.ssh and server/data/credentials.
 */
export const CREDENTIAL_PATH_MESSAGE = "Credential path is not inside an allowed directory";

export function getCredentialDirectories(): string[] {
  const configured = process.env.DOCKLITE_CREDENTIAL_DIRS;
  const directories = configured
    ? configured.split(delimiter).map((entry) => entry.trim()).filter(Boolean)
    : [join(homedir(), ".ssh"), join(process.cwd(), "server", "data", "credentials")];

  return directories.map((directory) => resolveSymlinks(resolve(directory)));
}

/** realpath() of the deepest existing ancestor, so symlinks cannot escape, without requiring the target to exist. */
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

function isAllowedCredentialPath(value: string): boolean {
  // A relative path would resolve against the server's working directory, which
  // is never what a user means here. `resolve` also collapses "..", so traversal
  // is judged on where the path actually lands, not on how it is spelled.
  if (!isAbsolute(value)) {
    return false;
  }

  const resolved = resolveSymlinks(resolve(value));
  return getCredentialDirectories().some(
    (directory) => resolved === directory || resolved.startsWith(directory + sep),
  );
}

/** A client-supplied path to a TLS certificate/key or an SSH key/known_hosts file. */
export const credentialPathSchema = nonEmptyString.refine(isAllowedCredentialPath, {
  message: CREDENTIAL_PATH_MESSAGE,
});

export const engineTargetKindSchema = z.union([z.literal("local"), z.literal("ssh"), z.literal("tcpTls")]);
export const engineTargetHealthStatusSchema = z.union([
  z.literal("healthy"),
  z.literal("degraded"),
  z.literal("unhealthy"),
  z.literal("unknown"),
]);
export const engineTargetSourceSchema = z.union([z.literal("builtin"), z.literal("saved")]);

export const engineTargetHealthSchema = z
  .object({
    status: engineTargetHealthStatusSchema,
    message: z.string().optional(),
    checkedAt: z.string().datetime().optional(),
  })
  .strict();

const remoteConnectionSchema = z
  .object({
    host: nonEmptyString,
    port: z.number().int().positive(),
  })
  .strict();

const engineTargetBaseProfileSchema = z
  .object({
    id: nonEmptyString,
    label: nonEmptyString,
    kind: engineTargetKindSchema,
    source: engineTargetSourceSchema,
    enabled: z.boolean(),
    lastHealth: engineTargetHealthSchema.nullable(),
    createdAt: z.string().datetime(),
    updatedAt: z.string().datetime(),
  })
  .strict();

const localEngineTargetProfileSchema = engineTargetBaseProfileSchema
  .extend({
    kind: z.literal("local"),
    connection: z
      .object({
        socketPath: nonEmptyString,
      })
      .strict(),
  })
  .strict();

const sshEngineTargetProfileSchema = engineTargetBaseProfileSchema
  .extend({
    kind: z.literal("ssh"),
    connection: remoteConnectionSchema,
    ssh: z
      .object({
        username: nonEmptyString,
        authMode: z.union([z.literal("agent"), z.literal("keyFile")]),
        keyPath: z.string().trim().min(1).nullable(),
        knownHostsPath: z.string().trim().min(1).nullable(),
        dockerHostOverride: z.string().trim().min(1).nullable(),
      })
      .strict(),
  })
  .strict();

const tcpTlsEngineTargetProfileSchema = engineTargetBaseProfileSchema
  .extend({
    kind: z.literal("tcpTls"),
    connection: remoteConnectionSchema,
    tls: z
      .object({
        serverName: z.string().trim().min(1).nullable(),
        tlsMode: z.union([z.literal("serverOnly"), z.literal("mtls")]),
        caPath: z.string().trim().min(1).nullable(),
        certPath: z.string().trim().min(1).nullable(),
        keyPath: z.string().trim().min(1).nullable(),
      })
      .strict(),
  })
  .strict();

export const engineTargetProfileSchema = z.union([
  localEngineTargetProfileSchema,
  sshEngineTargetProfileSchema,
  tcpTlsEngineTargetProfileSchema,
]);

const engineTargetInputBase = {
  id: z.string().trim().min(1).optional(),
  label: nonEmptyString,
  enabled: z.boolean().optional(),
  lastHealth: engineTargetHealthSchema.nullable().optional(),
};

export const engineTargetProfileInputSchema = z.union([
  z
    .object({
      ...engineTargetInputBase,
      kind: z.literal("local"),
      connection: z
        .object({
          socketPath: nonEmptyString,
        })
        .strict(),
    })
    .strict(),
  z
    .object({
      ...engineTargetInputBase,
      kind: z.literal("ssh"),
      connection: remoteConnectionSchema,
      ssh: z
        .object({
          username: nonEmptyString,
          authMode: z.union([z.literal("agent"), z.literal("keyFile")]),
          keyPath: z.string().trim().min(1).nullable().optional(),
          knownHostsPath: z.string().trim().min(1).nullable().optional(),
          dockerHostOverride: z.string().trim().min(1).nullable().optional(),
        })
        .strict(),
    })
    .strict(),
  z
    .object({
      ...engineTargetInputBase,
      kind: z.literal("tcpTls"),
      connection: remoteConnectionSchema,
      tls: z
        .object({
          serverName: z.string().trim().min(1).nullable().optional(),
          tlsMode: z.union([z.literal("serverOnly"), z.literal("mtls")]),
          caPath: z.string().trim().min(1).nullable().optional(),
          certPath: z.string().trim().min(1).nullable().optional(),
          keyPath: z.string().trim().min(1).nullable().optional(),
        })
        .strict(),
    })
    .strict(),
]);

export const engineTargetStoreStateSchema = z
  .object({
    version: z.number().int().positive().optional(),
    activeTargetId: z.string().trim().min(1).nullable(),
    savedTargets: z.array(engineTargetProfileSchema),
  })
  .strict();

/** Shared by the schema path and the connection tester, so classification never matches error text. */
export const INSECURE_TCP_CODE = "insecure_tcp_not_supported" as const;
export const INSECURE_TCP_MESSAGE = "Plain TCP Docker targets are not supported. Use tcpTls instead.";

export function parseEngineTargetProfileInput(input: unknown) {
  if (
    typeof input === "object" &&
    input !== null &&
    "kind" in input &&
    (input as { kind?: unknown }).kind === "tcp"
  ) {
    throw new z.ZodError([
      {
        code: z.ZodIssueCode.custom,
        path: ["kind"],
        message: INSECURE_TCP_MESSAGE,
      },
    ]);
  }

  return engineTargetProfileInputSchema.parse(input);
}
