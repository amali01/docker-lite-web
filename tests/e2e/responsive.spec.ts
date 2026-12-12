import { test, expect } from "@playwright/test";
import { signIn } from "./helpers";

test("inferred container names never grant stack actions", async ({ page }) => {
  await signIn(page);
  await page.route("**/api/containers", async (route) => {
    const source = await route.fetch();
    const [first] = await source.json();
    await route.fulfill({
      json: ["billing-api", "billing-db"].map((name, id) => ({
        ...first,
        name,
        id: String(id),
        composeProject: null,
        composeService: null,
      })),
    });
  });
  for (const path of ["/", "/containers"]) {
    await page.goto(path);
    await expect(page.getByText("billing-db")).toBeVisible();
    await expect(page.getByTitle("Delete stack")).toHaveCount(0);
    await expect(page.getByTitle("Stop stack")).toHaveCount(0);
  }
});

test("resource failure leaves other panels actionable", async ({ page }) => {
  await signIn(page);
  await page.route("**/api/images", (r) => r.fulfill({ status: 503, json: { error: { message: "Offline" } } }));
  await page.goto("/");
  await expect(page.getByRole("button", { name: "Retry Images" })).toBeVisible();
  await expect(page.getByText("nginx-proxy")).toBeVisible();
});

test("the compact inventory keeps state visible and opens logs from More", async ({ page }) => {
  await signIn(page);
  await page.goto("/containers");
  for (const width of [280, 320, 375, 390, 412, 768, 820, 1024, 1280, 1440]) {
    await page.setViewportSize({ width, height: width === 820 ? 390 : 812 });
    const row = page.getByRole("row").filter({ hasText: "nginx-proxy" });
    await expect(row.getByText("Running", { exact: true }).filter({ visible: true }).first()).toBeVisible();
    const size = await row.locator("a").first().boundingBox();
    expect(size?.width).toBeGreaterThan(68);
    expect(await page.locator(".table-frame").evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  }
  await page.setViewportSize({ width: 320, height: 680 });
  await page.getByRole("button", { name: "More actions for nginx-proxy" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Logs", exact: true }).click();
  await expect(page.getByTestId("container-logs")).toBeVisible();
});

test("select all omits attached volumes", async ({ page }) => {
  await signIn(page);
  await page.goto("/volumes");
  await page.getByLabel("Select all", { exact: true }).click();
  await page.getByTitle("Delete selected").click();
  const modal = page.getByRole("alertdialog");
  await expect(modal).toContainText("backup-vol");
  await expect(modal).not.toContainText("postgres-data");
  await modal.getByRole("button", { name: "Cancel" }).click();
});

test("overview skips secondary requests and closing logs restores the search", async ({ page }) => {
  await signIn(page);
  const secondary: string[] = [];
  page.on("request", (r) => {
    if (/\/containers\/[^/]+\/(inspect|stats)$/.test(r.url())) secondary.push(r.url());
  });
  await page.goto("/containers");
  await page.getByPlaceholder("Filter containers...").pressSequentially("nginx");
  await expect(page.getByPlaceholder("Filter containers...")).toHaveValue("nginx");
  await page.getByRole("link", { name: "nginx-proxy", exact: true }).click();
  await expect(page.getByText("Standalone container")).toBeVisible();
  expect(secondary).toHaveLength(0);
  await page.getByRole("tab", { name: "Logs" }).click();
  await page.getByTitle("Close", { exact: true }).click();
  await expect(page.getByRole("tab", { name: "Overview" })).toHaveAttribute("aria-selected", "true");
  await page.getByRole("link", { name: "Back to containers" }).click();
  await expect(page.getByPlaceholder("Filter containers...")).toHaveValue("nginx");
});

test("pulling an image by keyboard displays its result", async ({ page }) => {
  await signIn(page);
  await page.goto("/images");
  await page.getByRole("button", { name: "Pull Image" }).click();
  const image = page.getByRole("dialog").getByRole("textbox", { name: "Image" });
  await image.fill("docklite-review:demo");
  await image.press("Enter");
  await expect(page.getByTitle("docklite-review:demo")).toBeVisible();
});

test("a 500-row response stays bounded after searching and clearing", async ({ page }) => {
  await signIn(page);
  await page.route("**/api/containers", async (route) => {
    const rows = await (await route.fetch()).json();
    await route.fulfill({
      json: Array.from({ length: 500 }, (_, i) => ({
        ...rows[0],
        name: "api-worker-" + i,
        id: String(100000000000 + i),
        composeProject: null,
        composeService: null,
      })),
    });
  });
  await page.goto("/containers");
  const filter = page.getByPlaceholder("Filter containers...");
  await expect(page.locator("tbody tr")).toHaveCount(32);
  await filter.fill("worker-99");
  await expect(page.getByText("api-worker-99", { exact: true })).toBeVisible();
  await filter.clear();
  await expect(page.locator("tbody tr")).toHaveCount(32);
  expect(await page.locator("*").count()).toBeLessThan(6000);
});

test("Compose headers toggle from the row and keyboard independently of selection and actions", async ({ page }) => {
  await signIn(page);
  for (const route of ["/", "/containers"]) {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(route);
    const stack = page.getByRole("row").filter({ hasText: "app-stack" }).first();
    const toggle = stack.getByRole("button", { name: /compose stack app-stack/i });
    const child = page.getByRole("link", { name: "postgres-db", exact: true });
    await expect(child).toBeVisible();
    await stack.getByText("3 of 3 running").click();
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect(child).toHaveCount(0);
    await toggle.press("Enter");
    await expect(child).toBeVisible();
    await stack.getByRole("checkbox").click();
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await expect(child.locator("xpath=ancestor::tr").getByRole("checkbox")).toBeChecked();
    await stack.getByRole("checkbox").click();
    await stack.getByTitle("Delete stack").click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Cancel" }).click();
    await expect(child).toBeVisible();
    await page.setViewportSize({ width: 320, height: 680 });
    await stack
      .locator("td")
      .nth(1)
      .click({ position: { x: 2, y: 3 } });
    await expect(child).toHaveCount(0);
    await toggle.click();
    await expect(child).toBeVisible();
  }
});

test("row monitoring applies Docker policy and matches logs after collapse", async ({ page }) => {
  test.setTimeout(45000);
  await signIn(page);
  await page.goto("/containers");
  const row = page.getByRole("row").filter({ hasText: "nginx-proxy" }).first();
  await row.locator(".image-col").click();
  const policy = page.getByLabel("Auto-restart");
  await expect(policy).toBeVisible();
  await policy.selectOption("on-failure");
  await page.getByLabel("Maximum retries").fill("3");
  await page.getByRole("button", { name: "Apply restart policy" }).click();
  await expect(page.getByText("Docker restart policy updated.")).toBeVisible();
  await page.getByRole("checkbox", { name: "Monitor logs" }).check();
  await page.getByLabel("Log patterns").fill("HEARTBEAT");
  await page.getByRole("button", { name: "Save log monitoring" }).click();
  await expect(page.getByText("Log monitoring updated.")).toBeVisible();
  await page.getByRole("button", { name: "Close monitoring options" }).click();
  await expect(policy).toHaveCount(0);
  await expect(row.getByRole("button", { name: /[1-9]\d* match/ })).toBeVisible({ timeout: 12500 });
  await page.setViewportSize({ width: 320, height: 660 });
  await page.goto("/");
  const button = page.getByRole("button", { name: "Monitoring options for nginx-proxy" });
  await button.press("Enter");
  await expect(policy).toHaveValue("on-failure");
  await expect(page.getByLabel("Maximum retries")).toHaveValue("3");
  await expect(page.getByText(/Last match/)).toBeVisible();
  await expect(page.getByLabel("Log patterns")).toHaveValue("HEARTBEAT");
  expect(await page.locator(".table-frame").evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  const nameBox = await page.getByRole("link", { name: "nginx-proxy", exact: true }).boundingBox();
  expect(nameBox?.width).toBeGreaterThan(90);
  await page.getByRole("checkbox", { name: "Monitor logs" }).uncheck();
  await page.getByRole("button", { name: "Stop monitoring", exact: true }).click();
  await expect(page.getByText("Log monitoring updated.")).toBeVisible();
  await expect(policy).toHaveValue("on-failure");
  await policy.selectOption("no");
  await page.getByRole("button", { name: "Apply restart policy" }).click();
  await expect(page.getByText("Docker restart policy updated.")).toBeVisible();
});

test("sidebar, stack and bulk controls use the same DockLite states on desktop and mobile", async ({ page }) => {
  await signIn(page);
  await page.goto("/containers");
  const active = page
    .getByRole("navigation", { name: "Primary navigation" })
    .getByRole("link", { name: "Containers", exact: true });
  for (const width of [1366, 320]) {
    await page.setViewportSize({ width, height: 800 });
    if (width < 1024) {
      await expect(page.locator('header img[src="/docklite-icon.svg"]')).toBeVisible();
      await page.getByRole("button", { name: "Open navigation menu" }).click();
    }
    await expect(active).toHaveAttribute("aria-current", "page");
    await expect(active).toHaveCSS("box-shadow", "none");
    await expect(active).toHaveCSS("border-left-width", "0px");
    if (width < 1024) {
      await page.keyboard.press("Escape");
      await expect(active).toBeHidden();
    }
    const rowStop = page.getByRole("button", { name: "Stop container nginx-proxy", exact: true });
    const rowStart = page.getByRole("button", { name: "Start container worker-queue", exact: true });
    await expect(rowStop).toBeVisible();
    const stop = await rowStop.evaluate((el) => getComputedStyle(el).color);
    const start = await rowStart.evaluate((el) => getComputedStyle(el).color);
    const rgb = (color: string) => color.match(/\d+/g)!.map(Number);
    expect(rgb(stop)[0]).toBeGreaterThan(rgb(stop)[1]);
    expect(rgb(start)[1]).toBeGreaterThan(rgb(start)[0]);
    await expect(page.getByTitle("Stop stack")).toHaveCSS("color", stop);
    const select = page.getByRole("checkbox", { name: "Select container nginx-proxy", exact: true });
    await select.check();
    await expect(page.getByTitle("Start selected containers", { exact: true })).toHaveCSS("color", start);
    await expect(page.getByTitle("Stop selected containers", { exact: true })).toHaveCSS("color", stop);
    await select.uncheck();
  }
});
