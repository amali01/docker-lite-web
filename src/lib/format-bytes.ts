export function formatBytes(value: number | null | undefined) {
  if (!value || value <= 0) {
    return "0 B";
  }

  const units = ["B", "KB", "MB", "GB", "TB"];
  let size = value;
  let unitIndex = 0;

  while (size >= 1024 && unitIndex < units.length - 1) {
    size /= 1024;
    unitIndex += 1;
  }

  return `${size.toFixed(size >= 10 || unitIndex === 0 ? 0 : 1)} ${units[unitIndex]}`;
}

/** The sum of a selection; "at least" when some sizes in it are not known. */
export function formatDiskTotal(sizes: Array<number | undefined>) {
  const total = sizes.reduce<number>((sum, size) => sum + (size ?? 0), 0);
  return (sizes.includes(undefined) ? "at least " : "") + formatDiskBytes(total);
}

/** Sizes on disk, counted in thousands and with three digits, so they read the same as in the docker CLI. */
export function formatDiskBytes(value: number | null | undefined) {
  if (!value || value <= 0) {
    return "0 B";
  }

  const units = ["B", "kB", "MB", "GB", "TB"];
  // Rounded before the unit is chosen: 999,999 bytes is 1 MB, not 1000 kB.
  let size = Number(value.toPrecision(3));
  let unitIndex = 0;

  while (size >= 1000 && unitIndex < units.length - 1) {
    size /= 1000;
    unitIndex += 1;
  }

  return `${Number(size.toPrecision(3))} ${units[unitIndex]}`;
}
