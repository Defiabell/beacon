import { describe, expect, it } from "vitest";
import { env, SELF } from "cloudflare:test";
import { gamesRoute } from "../src/games/http";
import { collectGames } from "../src/games/collect";
import { loadGames, validRow, type Row } from "../src/games/data";
import { report } from "../src/games/report";
import { COLLECT_CRON, scheduledCollection } from "../src/schedule";

const now = new Date("2026-10-10T01:05:04Z");
const base = "https://beacon.example";
const localEnv = { ...env, GAME_IMPORT_TOKEN: "write-only" };
function submit(rows: unknown[], token: string = "write-only") {
  return gamesRoute(
    new Request(base + "/api/admin/games", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + token },
      body: JSON.stringify({ rows }),
    }),
    localEnv,
    now,
  );
}
const row: Row = { game: "doomsday", platform: "wx", day: "2026-10-09", metrics: { active: 12, adClicks: 0 } };
describe("private game reporting", () => {
  it("never serves private data from public or unauthenticated paths", async () => {
    const auth = { Authorization: "Bearer " + env.ADMIN_TOKEN };
    const ok = await SELF.fetch(base + "/games", { headers: auth });
    expect(ok.headers.get("cache-control")).toBe("private, no-store");
    expect(ok.headers.get("X-Robots-Tag")).toContain("noindex");
    expect(await ok.text()).toContain("游戏经营");
    for (const headers of [{ Authorization: "Bearer bad" }, { Authorization: "" }]) {
      const anon = await SELF.fetch(base + "/games", { headers, redirect: "manual" });
      expect(anon.status).toBe(303);
      expect(await anon.text()).not.toContain("游戏经营");
    }
    const unauth = await SELF.fetch(base + "/games", { redirect: "manual" });
    expect(unauth.status).toBe(303);
    const cookie = await SELF.fetch(base + "/games", { headers: { Cookie: "beacon_admin=" + env.ADMIN_TOKEN } });
    expect(await cookie.text()).toContain("游戏经营");
    expect((await SELF.fetch(base + "/api/admin/games", { headers: auth })).status).toBe(404);
    expect((await submit([row], "bad")).status).toBe(401);
    const read = await gamesRoute(
      new Request(base + "/games", { headers: { Authorization: "Bearer write-only" } }),
      localEnv,
      now,
    );
    expect(read.status).toBe(303);
  });
  it("rejects malformed submissions atomically and preserves missing vs zero", async () => {
    for (const r of [
      { day: "2026-02-30" },
      { day: "2026-10-11" },
      { metrics: { d1: 110 } },
      { metrics: { active: -1 } },
      { metrics: { email: "bad" } },
      { metrics: { active: null } },
      { platform: "constructor" },
      { game: "<script>" },
    ]) {
      expect((await submit([row, { ...row, ...r }])).status).toBe(400);
    }
    expect((await loadGames(env.DB, now)).rows).toEqual([]);
    for (const r of [row, row, { ...row, metrics: { newUsers: 1 } }]) expect((await submit([r])).status).toBe(200);
    const { rows } = await loadGames(env.DB, now);
    expect(rows).toEqual([{ ...row, metrics: { active: 12, newUsers: 1, adClicks: 0 } }]);
    expect(validRow({ ...row, metrics: { d1: "0" } })).toBe(false);
  });
  it("keeps release status outside the chart window without replaying old counts", async () => {
    await submit([
      { ...row, day: "2026-01-01", metrics: { status: 1, active: 1000 } },
      { ...row, day: "2026-02-01", metrics: { status: 2 } },
      row,
    ]);
    const data = await loadGames(env.DB, now);
    expect(data.rows[0]).toMatchObject({ day: "2026-02-01", metrics: { status: 2 } });
    expect(report(data.rows, data.today, 7).items[0].active).toBe(12);
  });
  it("uses observed cohort sizes and only boundary deltas", () => {
    const rows: Row[] = [
      { ...row, day: "2026-10-02", metrics: { revenueTotal: 3.23 } },
      { ...row, day: "2026-10-07", metrics: { newUsers: 3, d1: 0, active: 4 } },
      { ...row, day: "2026-10-08", metrics: { newUsers: 1, d1: 100, active: 2 } },
      { ...row, metrics: { active: 0, newUsers: 4, revenueTotal: 3.28 } },
      { ...row, day: "2026-10-10", metrics: { active: 999, revenueTotal: 10 } },
    ];
    expect(report(rows, "2026-10-10", 7).items[0]).toMatchObject({ revenue: 0.05, active: 2, d1: 25, growth: 8 });
    expect(report(rows, "2026-10-10", 30).items[0].revenue).toBeUndefined();
  });
  it("merges existing site traffic with action counts, never fabricates starts", async () => {
    await env.DB.prepare("INSERT INTO site_daily VALUES ('homeward.defiabell.com','2026-10-09',7,5)").run();
    const fake: typeof fetch = async (url) =>
      String(url).includes("itch.io")
        ? Response.json({ games: [{ id: 5683301, views_count: 9, downloads_count: 2, purchases_count: 1 }] })
        : Response.json({
            data: [{ day: "2026-10-09", site: "homeward.defiabell.com", action: "share", events: "1" }],
          });
    const config = { ...env, CLOUDFLARE_ACCOUNT_ID: "test", CLOUDFLARE_API_TOKEN: "secret", ITCH_API_KEY: "test" };
    await collectGames(config, now, fake);
    const result = await loadGames(env.DB, now);
    expect(result.rows.map((r) => r.metrics)).toEqual([
      { shares: 1, views: 7, visits: 5 },
      { viewsTotal: 9, downloadsTotal: 2, purchasesTotal: 1 },
    ]);
    await collectGames(config, now, async () => new Response("sensitive", { status: 403 }));
    const after = await loadGames(env.DB, now);
    expect(after.runs.map((r) => r.state)).toEqual(["failed", "failed"]);
    expect(after.rows).toEqual(result.rows);
    expect(JSON.stringify(after)).not.toContain("sensitive");
  });
  it("isolates the private sync slot and honors the previous trigger", () => {
    expect(scheduledCollection(COLLECT_CRON, +now).games).toBe(true);
    const old = COLLECT_CRON.replace("0,5,10", "0,10");
    expect(() => scheduledCollection(old, +now)).toThrow();
    expect(scheduledCollection(old, +now + 5 * 60000).sources).toEqual(["posts"]);
  });
});
