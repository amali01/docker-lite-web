/// <reference types="node" />
import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { PromptDialog } from "@/components/PromptDialog";
import { watchUnhandledRejections } from "@/test/render";

describe("PromptDialog", () => {
  it("clears the typed value after closing and reopening", () => {
    const props = { title: "Create Volume", label: "Volume name", placeholder: "Volume name", confirmLabel: "Create", onOpenChange: vi.fn(), onSubmit: vi.fn() };
    const { rerender } = render(<PromptDialog {...props} open />);
    fireEvent.change(screen.getByPlaceholderText("Volume name"), { target: { value: "my-volume" } });
    rerender(<PromptDialog {...props} open={false} />);
    rerender(<PromptDialog {...props} open />);
    expect(screen.getByPlaceholderText("Volume name")).toHaveValue("");
  });
  it("stays open with the typed value and clears pending when onSubmit rejects", async () => {
    const onSubmit = vi.fn().mockRejectedValue(new Error("boom"));
    const onOpenChange = vi.fn();

    // Async onClick rejections surface as a Node unhandledRejection, not a jsdom event.
    const rejections = watchUnhandledRejections();

    const { rerender } = render(
      <PromptDialog
        open
        title="Create Volume"
        label="Volume name"
        placeholder="e.g. postgres-data"
        confirmLabel="Create Volume"
        pending={false}
        onOpenChange={onOpenChange}
        onSubmit={onSubmit}
      />,
    );

    fireEvent.change(screen.getByPlaceholderText("e.g. postgres-data"), {
      target: { value: "my-volume" },
    });

    fireEvent.click(screen.getByRole("button", { name: "Create Volume" }));

    await waitFor(() => expect(onSubmit).toHaveBeenCalledWith("my-volume"));

    // Caller clears `pending` once its mutation settles (success or failure).
    rerender(
      <PromptDialog
        open
        title="Create Volume"
        label="Volume name"
        placeholder="e.g. postgres-data"
        confirmLabel="Create Volume"
        pending={false}
        onOpenChange={onOpenChange}
        onSubmit={onSubmit}
      />,
    );

    // Dialog must not have closed on failure, and the typed value must survive.
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
    expect(screen.getByPlaceholderText("e.g. postgres-data")).toHaveValue("my-volume");

    await rejections.stop();
    expect(rejections.reasons).toHaveLength(0);
  });
});
