import type {
  EngineTarget,
  EngineTargetHealth,
  EngineTargetProfile,
  EngineTargetProfileInput,
  EngineTargetSource,
} from "./types";

/** Builds and projects EngineTargetProfile: per-kind construction, endpoint, availability, redacted public view. */

export interface ProfileMeta {
  id: string;
  source: EngineTargetSource;
  enabled: boolean;
  lastHealth: EngineTargetHealth | null;
  createdAt: string;
  updatedAt: string;
}

/** Construct a typed profile from validated kind-specific input plus resolved metadata. */
export function buildProfile(input: EngineTargetProfileInput, meta: ProfileMeta): EngineTargetProfile {
  const base = {
    id: meta.id,
    label: input.label,
    source: meta.source,
    enabled: meta.enabled,
    lastHealth: meta.lastHealth,
    createdAt: meta.createdAt,
    updatedAt: meta.updatedAt,
  };

  if (input.kind === "local") {
    return {
      ...base,
      kind: "local",
      connection: {
        socketPath: input.connection.socketPath,
      },
    };
  }

  if (input.kind === "ssh") {
    return {
      ...base,
      kind: "ssh",
      connection: {
        host: input.connection.host,
        port: input.connection.port,
      },
      ssh: {
        username: input.ssh.username,
        authMode: input.ssh.authMode,
        keyPath: input.ssh.keyPath ?? null,
        knownHostsPath: input.ssh.knownHostsPath ?? null,
        dockerHostOverride: input.ssh.dockerHostOverride ?? null,
      },
    };
  }

  return {
    ...base,
    kind: "tcpTls",
    connection: {
      host: input.connection.host,
      port: input.connection.port,
    },
    tls: {
      serverName: input.tls.serverName ?? null,
      tlsMode: input.tls.tlsMode,
      caPath: input.tls.caPath ?? null,
      certPath: input.tls.certPath ?? null,
      keyPath: input.tls.keyPath ?? null,
    },
  };
}

/**
 * Strips credential paths from health messages before they are stored or returned. Matches the exact configured
 * paths first, then a generic absolute-path regex. Classify on the raw message, never on this output.
 */
export function sanitizeHealthMessage(message: string, secretPaths: Array<string | null | undefined> = []): string {
  let result = message;

  // Redact longest paths first so a nested path is not partially masked by a
  // shorter prefix (e.g. redacting "/a/b" before "/a/b/key.pem" would leave the
  // "/key.pem" suffix exposed).
  const orderedPaths = secretPaths
    .filter((secretPath): secretPath is string => Boolean(secretPath && secretPath.trim()))
    .sort((a, b) => b.length - a.length);

  for (const secretPath of orderedPaths) {
    result = result.split(secretPath).join("<path>");
  }

  return result
    // Windows drive paths: C:\Users\...\client-key.pem
    .replace(/[A-Za-z]:\\[^\s'"]+/g, "<path>")
    // Unix absolute / home paths, only after a boundary so substrings like
    // "Hostname/IP" are left intact.
    .replace(/(^|[\s'"(:=])(~?\/[A-Za-z0-9._/-]+)/g, "$1<path>");
}

/** Credential path fields of a profile that must never surface in a health message. */
export function profileSecretPaths(profile: EngineTargetProfile): string[] {
  if (profile.kind === "ssh") {
    return [profile.ssh.keyPath, profile.ssh.knownHostsPath].filter((path): path is string => Boolean(path));
  }

  if (profile.kind === "tcpTls") {
    return [profile.tls.caPath, profile.tls.certPath, profile.tls.keyPath].filter((path): path is string => Boolean(path));
  }

  return [];
}

export function getEndpoint(profile: EngineTargetProfile): string {
  if (profile.kind === "local") {
    return `unix://${profile.connection.socketPath}`;
  }

  if (profile.kind === "ssh") {
    return `ssh://${profile.ssh.username}@${profile.connection.host}`;
  }

  return `tcp://${profile.connection.host}:${profile.connection.port}`;
}

export function isAvailable(profile: EngineTargetProfile): boolean {
  if (!profile.enabled) {
    return false;
  }

  if (profile.kind === "local") {
    return profile.lastHealth?.status !== "unhealthy";
  }

  return profile.lastHealth?.status === "healthy";
}

/**
 * Allowlist rebuild, so no credential field or key path leaves the server. Keep it that way: do not switch to
 * clone-then-delete. `endpoint` is the human-readable summary the Settings UI shows.
 */
export function toPublicTarget(profile: EngineTargetProfile, activeTargetId: string | null): EngineTarget {
  return {
    id: profile.id,
    label: profile.label,
    endpoint: getEndpoint(profile),
    active: profile.id === activeTargetId,
    available: isAvailable(profile),
    kind: profile.kind,
    source: profile.source,
    lastHealth: profile.lastHealth
      ? {
          status: profile.lastHealth.status,
          ...(profile.lastHealth.message !== undefined
            ? { message: sanitizeHealthMessage(profile.lastHealth.message, profileSecretPaths(profile)) }
            : {}),
          ...(profile.lastHealth.checkedAt !== undefined ? { checkedAt: profile.lastHealth.checkedAt } : {}),
        }
      : null,
  };
}
