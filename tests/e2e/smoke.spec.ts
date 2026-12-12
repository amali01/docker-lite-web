import { test, expect } from "@playwright/test";
import { signIn } from "./helpers";

test("loads dashboard and performs a safe container mutation", async ({ page }) => {
  await signIn(page);
  await page.goto("/");

  await expect(page.getByRole("heading", { name: "Dashboard" })).toBeVisible();

  await page.getByRole("link", { name: "Containers", exact: true }).click();

  await expect(page.getByText("worker-queue")).toBeVisible();

  const workerRow = page.locator("tr", { hasText: "worker-queue" });
  await workerRow.getByRole("button", { name: "Start container worker-queue", exact: true }).click();

  await expect(page.getByText("Started worker-queue")).toBeVisible();
});
