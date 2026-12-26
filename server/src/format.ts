export function formatPercentage(value?: number | null) {
  if (value == null || Number.isNaN(value)) {
    return null;
  }

  return Number(value.toFixed(2));
}

export function formatUnixDate(timestampSeconds?: number) {
  if (!timestampSeconds) {
    return new Date().toISOString();
  }

  return new Date(timestampSeconds * 1000).toISOString();
}

export function formatPorts(ports: Array<{ IP?: string; PublicPort?: number; PrivatePort?: number; Type?: string }> | undefined) {
  if (!ports) {
    return "";
  }

  return ports
    .map((port) => {
      if (port.PublicPort) {
        return `${port.IP || "0.0.0.0"}:${port.PublicPort}->${port.PrivatePort}/${port.Type ?? "tcp"}`;
      }

      return `${port.PrivatePort}/${port.Type ?? "tcp"}`;
    })
    .join(", ");
}

export function formatCreatedDate(createdAt: string) {
  return createdAt.slice(0, 10);
}
