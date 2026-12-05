import { expect, test, type Page } from "@playwright/test";
import { createState, projectFrame } from "../../apps/server/src/state.ts";
import { advanceWorld, snapshot } from "../../packages/sim/src/index.ts";

const desktopSizes = [
  { width: 1920, height: 1080 },
  { width: 1280, height: 720 },
  { width: 1600, height: 900 },
];

async function expectViewportFit(page: Page, selector: string) {
  const layout = await page.locator(selector).evaluate((container) => {
    const root = document.documentElement;
    const outside = [container, ...container.querySelectorAll(".panel, .drawer-section, .drawer-heading")]
      .filter((element) => element.getClientRects().length)
      .filter((element) => {
        const rect = element.getBoundingClientRect();
        return rect.top < -1 || rect.left < -1 || rect.bottom > root.clientHeight + 1 || rect.right > root.clientWidth + 1;
      })
      .map((element) => element.getAttribute("aria-label") ?? element.className);
    return {
      outside,
      documentOverflow: [root.scrollWidth - root.clientWidth, root.scrollHeight - root.clientHeight],
      containerOverflow: [container.scrollWidth - container.clientWidth, container.scrollHeight - container.clientHeight],
    };
  });
  expect(layout).toEqual({ outside: [], documentOverflow: [0, 0], containerOverflow: [0, 0] });
}

test("16:9 Dashboard views and Factory fit while long lists scroll independently", async ({ page }) => {
  const room = createState("RULES");
  for (let index = 1; index <= 40; index += 1) {
    advanceWorld(room.world);
    const world = snapshot(room.world);
    room.history.push({ tick: world.tick, time: world.simTime, metrics: world.metrics });
    room.trace.push({ id: index, tick: world.tick, kind: "world", label: "Telemetry sample", detail: "Lunar campus operating snapshot." });
  }
  room.message = "Cooling anomaly detected. Localizing the fault.";
  const frame = projectFrame(room, null);
  await page.route("**/api/bootstrap", (route) => route.fulfill({ json: { frame, operator: true } }));
  await page.route("**/api/ws-ticket", (route) => {
    const streamUrl = new URL("/api/stream", route.request().url());
    streamUrl.protocol = "ws:";
    return route.fulfill({ json: { url: streamUrl.href, token: "layout-test" } });
  });
  await page.routeWebSocket("**/api/stream", (socket) => socket.send(JSON.stringify(frame)));

  await page.setViewportSize(desktopSizes[0]);
  await page.goto("/?skipIntro=1");
  await page.getByRole("tab", { name: "Dashboard" }).click();
  await expect(page.getByText("Telemetry online", { exact: true })).toBeVisible();

  const verifyDashboard = () => expectViewportFit(page, "#dashboard-panel");
  for (const size of desktopSizes) {
    await test.step(`${size.width}×${size.height}`, async () => {
      await page.setViewportSize(size);
      await page.getByRole("tab", { name: "Overview" }).click();
      for (const view of ["Health & operations", "Business & recovery", "Missions & activity"]) {
        await page.getByRole("button", { name: view, exact: true }).click();
        await verifyDashboard();
      }
      await page.getByRole("button", { name: "Health & operations", exact: true }).click();
      if (size.height === 1080) {
        await expect(page.getByRole("img", { name: /history \(/ })).toHaveCount(4);
      } else {
        await page.getByRole("button", { name: "Power & revenue", exact: true }).click();
      }
      const revenueChart = page.getByRole("img", { name: /^Revenue & costs history/ });
      await expect(revenueChart).toBeVisible();
      expect((await revenueChart.boundingBox())?.height).toBeGreaterThan(80);
      await verifyDashboard();
      await page.getByRole("button", { name: "Expand Revenue & costs" }).click();
      await verifyDashboard();
      await page.getByRole("button", { name: "Collapse Revenue & costs" }).click();

      await page.getByRole("tab", { name: "Metrics Explorer" }).click();
      await expect(page.getByRole("img", { name: /history \(/ })).toHaveCount(6);
      await verifyDashboard();
      await page.getByRole("button", { name: "Expand Compute delivery" }).click();
      await verifyDashboard();
      await page.getByRole("button", { name: "Collapse Compute delivery" }).click();

      await page.getByRole("tab", { name: /^Alerts & SLO/ }).click();
      await verifyDashboard();
      await page.getByRole("button", { name: "Recovery & agents" }).click();
      const policies = page.getByRole("region", { name: "Alert policy list" });
      expect((await policies.boundingBox())?.height).toBeGreaterThan(100);
      await verifyDashboard();

      await page.getByRole("tab", { name: "Infrastructure" }).click();
      await page.getByRole("combobox", { name: "Inspect asset" }).selectOption({ label: "Grid" });
      await expect(page.getByText("Waiting on", { exact: true })).toBeInViewport();
      await verifyDashboard();

      await page.getByRole("tab", { name: "Logs Explorer" }).click();
      await verifyDashboard();
      const logs = page.getByRole("list").filter({ has: page.getByText("Telemetry sample").first() });
      await logs.hover();
      await page.mouse.wheel(0, 250);
      await expect.poll(() => logs.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
      await verifyDashboard();

      await page.getByRole("button", { name: "Open Factory", exact: true }).click();
      const factory = page.getByRole("dialog", { name: "Software Factory" });
      await expect(factory).toBeVisible();
      await expectViewportFit(page, "dialog[open]");
      await page.keyboard.press("Escape");
      await expect(factory).toBeHidden();
    });
  }
});
