import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { RunContainerDialog } from "./RunContainerDialog";

it("blocks incomplete port and volume rows and identifies the missing fields", () => {
  const onRun = vi.fn();
  render(<RunContainerDialog open onOpenChange={() => {}} onRun={onRun} />);
  fireEvent.change(screen.getByTestId("image-input"), { target: { value: "nginx" } });
  fireEvent.change(screen.getByPlaceholderText("Host port"), { target: { value: "8080" } });
  fireEvent.change(screen.getByPlaceholderText("Container path"), { target: { value: "/data" } });
  fireEvent.click(screen.getByRole("button", { name: "Run Container" }));
  expect(onRun).not.toHaveBeenCalled();
  expect(screen.getByText("Port row 1: Container port is required")).toBeInTheDocument();
  expect(screen.getByText("Volume row 1: Host path or volume is required")).toBeInTheDocument();
  // Each error is tied to the blank field, not the filled one.
  expect(screen.getByPlaceholderText("Container port")).toHaveAttribute("aria-invalid", "true");
  expect(screen.getByPlaceholderText("Container port")).toHaveAccessibleDescription("Port row 1: Container port is required");
  expect(screen.getByPlaceholderText("Host port")).not.toHaveAttribute("aria-invalid");
  expect(screen.getByPlaceholderText("Host path or volume")).toHaveAccessibleDescription("Volume row 1: Host path or volume is required");
});
