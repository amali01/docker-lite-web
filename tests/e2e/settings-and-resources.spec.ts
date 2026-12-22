import { expect, test } from "@playwright/test";
import { signIn } from "./helpers";

test("tests backend connectivity from settings", async ({ page }) => {
  await signIn(page);
  await page.goto("/settings");

  await expect(page.getByRole("heading", { name: "Settings" })).toBeVisible();

  await page.getByRole("button", { name: "Test Connection" }).click();

  await expect(page.getByText("Connection succeeded")).toBeVisible();
});

test("creates and removes a volume", async ({ page }) => {
  const volumeName = `playwright-volume-${Date.now()}`;

  await signIn(page);
  await page.goto("/volumes");

  await expect(page.getByRole("heading", { name: "Volumes" })).toBeVisible();

  await page.getByRole("button", { name: "Create Volume" }).click();

  const dialog = page.getByRole("dialog");
  await dialog.getByPlaceholder("e.g. postgres-data").fill(volumeName);
  await dialog.getByRole("button", { name: "Create Volume" }).click();

  await expect(page.getByText(`Created ${volumeName}`)).toBeVisible();

  const volumeRow = page.locator("tr", { hasText: volumeName });
  await expect(volumeRow).toBeVisible();

  // Deleting a volume is permanent data loss, so it goes through a
  // confirmation. Cancel first: the row must survive.
  await volumeRow.locator("button").last().click();

  const confirmation = page.getByRole("alertdialog");
  await expect(confirmation.getByText("Delete volume?")).toBeVisible();
  await expect(confirmation.getByText(volumeName)).toBeVisible();
  await confirmation.getByRole("button", { name: "Cancel" }).click();

  await expect(page.getByRole("alertdialog")).toHaveCount(0);
  await expect(volumeRow).toHaveCount(1);

  await volumeRow.locator("button").last().click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Delete volume" }).click();

  await expect(volumeRow).toHaveCount(0);
});

test("finds what takes up disk space and clears the build cache", async ({ page }) => {
  await signIn(page);
  await page.getByRole("link", { name: "Disk usage", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Disk usage" })).toBeVisible();

  await page.getByRole("link", { name: "Review unused volumes" }).click();
  await expect(page.getByText("backup-vol", { exact: true })).toBeVisible();
  await expect(page.getByText("postgres-data", { exact: true })).toHaveCount(0);

  // Deleting something has to show when coming back, or it looks as if it failed.
  await page.getByRole("button", { name: "Remove backup-vol" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Delete volume" }).click();
  await expect(page.getByText("Removed backup-vol")).toBeVisible();
  await page.getByRole("link", { name: "Disk usage", exact: true }).click();
  await expect(page.getByText("89 MB not used by any container")).toBeVisible();
  await page.getByRole("button", { name: "Clear build cache" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Clear build cache" }).click();
  await expect(page.getByText("Freed 3.2 GB")).toBeVisible();
  await expect(page.getByRole("button", { name: "Clear build cache" })).toHaveCount(0);
});
