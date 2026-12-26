import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import { StatusBadge } from "@/components/StatusBadge";
import type { ContainerStatus } from "@/lib/api/types";

const labels: Array<[ContainerStatus, string]> = [
  ["running", "Running"],
  ["stopped", "Stopped"],
  ["paused", "Paused"],
  ["restarting", "Restarting"],
];

describe("StatusBadge", () => {
  it.each(labels)("renders %s status as %s", (status, label) => {
    render(<StatusBadge status={status} />);
    expect(screen.getByText(label)).toBeInTheDocument();
  });
});
