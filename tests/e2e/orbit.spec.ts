import { expect, test } from "@playwright/test";
import type { Bootstrap, Frame, StreamTicket } from "../../packages/contracts/src/index.ts";
import { PART_PRICE_USD } from "../../packages/sim/src/scenario.ts";

test("two viewers share a city, deterministic recovery and verified replay", async ({ browser, request }) => {
  test.setTimeout(185_000);
  const trace: Frame[] = [];
  const otherTrace: Frame[] = [];
  const first = await browser.newPage();
  const second = await browser.newPage();
  for (const [page, messages] of [[first, trace], [second, otherTrace]] as const) {
    page.on("websocket", (ws) => {
      if (new URL(ws.url()).pathname !== "/api/stream") return;
      ws.on("framereceived", ({ payload }) => {
        if (typeof payload === "string") messages.push(JSON.parse(payload) as Frame);
      });
    });
  }
  await Promise.all([first.goto("/?skipIntro=1"), second.goto("/?skipIntro=1")]);
  await expect(first.getByRole("tab", { name: "World" })).toBeVisible();
  await second.getByRole("tab", { name: "Dashboard" }).click();
  await expect(second.getByRole("tab", { name: "Dashboard" })).toHaveAttribute("aria-selected", "true");
  const started = await request.post("/api/control", { data: { action: "start", mode: "RULES", seed: 20261205 } });
  expect(started.ok()).toBeTruthy();
  const { frame }: Bootstrap = await started.json();
  const id = frame.world.simulationId;
  const speed = await request.post("/api/control", { data: { action: "speed", speed: 2, simulationId: id } });
  expect(speed.ok()).toBeTruthy();
  await expect.poll(() => trace.some((message) => message.world.simulationId === id && message.world.tick > 5)).toBe(true);
  await expect.poll(() => otherTrace.some((message) => message.world.simulationId === id && message.world.tick > 5)).toBe(true);
  await first.getByRole("button", { name: "Open Factory" }).click();
  await expect(first.getByRole("dialog", { name: "Software Factory" })).toBeVisible();
  await Promise.all([first.close(), second.close()]);
  await expect.poll(async () => {
    const { frame: current }: Bootstrap = await (await request.get("/api/bootstrap")).json();
    return current.replayAvailable ? current.plan?.phase : current.message;
  }, { timeout: 80_000, intervals: [400, 1000] }).toBe("RECOVERED");
  const archived = await request.get("/api/artifacts");
  expect(archived.ok()).toBeTruthy();
  const { current, recording } = await archived.json();
  expect(current.plan.report.passed).toBe(true);
  expect(current.plan.approval.planHash).toBe(current.plan.hash);
  expect(current.plan.approval.reviewer).not.toBe(current.plan.author);
  expect(new Set(current.plan.plan.steps.map((step: { role: string }) => step.role)).size).toBeGreaterThanOrEqual(3);
  expect(current.world.metrics.partsCost).toBe(PART_PRICE_USD);
  expect(current.comparison.revenueDeltaUsd).toBeGreaterThan(0);
  expect(recording.actions.length).toBeGreaterThan(6);
  expect(recording.roleStations).toBe(true);
  const rovers: Bootstrap["frame"]["world"]["rovers"] = current.world.rovers;
  for (const { x, z, station, state } of rovers) {
    expect(station).toEqual({ x, z });
    expect(state).toBe("at station");
  }
  const replay = await request.post("/api/control", { data: { action: "start", mode: "REPLAY" } });
  const { frame: replayFrame }: Bootstrap = await replay.json();
  expect(replayFrame.mode).toBe("REPLAY");
  const replaySpeed = await request.post("/api/control", { data: { action: "speed", speed: 2, simulationId: replayFrame.world.simulationId } });
  expect(replaySpeed.ok()).toBeTruthy();
  await expect.poll(async () => {
    const { frame: current }: Bootstrap = await (await request.get("/api/bootstrap")).json();
    return current.message;
  }, { timeout: 80_000, intervals: [500, 1000] }).toBe("Replay matched the recorded physical and financial state.");
});

test("displays the mission briefing intro on load and transitions into the World console", async ({ page }) => {
  await page.goto("/");
  const dialog = page.getByRole("dialog", { name: "Mission briefing" });
  await expect(dialog).toBeVisible();
  await page.getByRole("button", { name: /Skip briefing/i }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole("tab", { name: "World" })).toBeVisible();
});

test("a stream ticket works once and direct controls require the gateway", async ({ page, request }) => {
  const response = await request.post("/api/ws-ticket");
  const ticket: StreamTicket = await response.json();
  await page.goto("/?skipIntro=1");
  const connects = await page.evaluate(async ({ url, token }) => {
    const connect = () => new Promise<boolean>((resolve) => {
      const socket = new WebSocket(url, ["orbit.v1", token]);
      socket.onopen = () => { socket.close(); resolve(true); };
      socket.onerror = () => resolve(false);
    });
    return [await connect(), await connect()];
  }, ticket);
  expect(connects).toEqual([true, false]);
  const direct = await request.post(new URL("/api/control", ticket.url.replace(/^ws/, "http")).href, {
    data: { action: "start", mode: "RULES" },
  });
  expect(direct.status()).toBe(401);
});
