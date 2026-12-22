import type { Env } from "../types";
import { dateAt, sites, storeRows, validRow, type Row, type Game, type Key } from "./data";

const itchGames = new Map<number, Game>([
  [5683301, "homeward"],
  [5683334, "reborn"],
  [5681600, "catflash"],
  [5619209, "sleepcats"],
]);
export async function itchRows(token: string, now: Date, request: typeof fetch): Promise<Row[]> {
  const response = await request("https://api.itch.io/profile/games", {
    headers: { Authorization: "Bearer " + token },
    redirect: "error",
  });
  if (!response.ok) throw Error("itch request failed");
  const { games } = await response.json<{
    games: { id: number; views_count: number; downloads_count: number; purchases_count: number }[];
  }>();
  const rows: Row[] = [];
  for (const item of games) {
    const game = itchGames.get(item.id);
    if (game)
      rows.push({
        game,
        platform: "itch",
        day: dateAt(now, 8 / 24),
        metrics: {
          viewsTotal: item.views_count,
          downloadsTotal: item.downloads_count,
          purchasesTotal: item.purchases_count,
        },
      });
  }
  if (!rows.length) throw Error("no matching games");
  return rows;
}

export async function actionRows(account: string, token: string, now: Date, request: typeof fetch) {
  const response = await request(
    "https://api.cloudflare.com/client/v4/accounts/" + account + "/analytics_engine/sql",
    {
      method: "POST",
      redirect: "error",
      headers: { Authorization: "Bearer " + token },
      body: `SELECT toDate(timestamp) AS day,index1 AS site,blob1 AS action,SUM(_sample_interval) AS events
          FROM world_actions WHERE timestamp >= toDateTime('${dateAt(now, -7)} 00:00:00')
          AND timestamp < toDateTime('${dateAt(now)} 00:00:00')
          GROUP BY day,site,action FORMAT JSON`,
    },
  );
  if (!response.ok) throw Error("analytics request failed");
  const { data } = await response.json<{
    data: { site: string; day: string; action: string; events: string }[];
  }>();
  const rows: Row[] = [];
  const mapping = new Map<string, Key>([
    ["start", "starts"],
    ["complete", "finishes"],
    ["share", "shares"],
    ["retry", "retries"],
  ]);
  for (const entry of data) {
    const game = sites.get(entry.site),
      field = mapping.get(entry.action);
    if (game && field)
      rows.push({ game, platform: "web", day: entry.day, metrics: { [field]: Number(entry.events) } });
  }
  return rows;
}

export async function collectGames(env: Env, now: Date, request: typeof fetch = fetch) {
  const { CLOUDFLARE_ACCOUNT_ID: account, CLOUDFLARE_API_TOKEN: token, ITCH_API_KEY: key } = env;
  const collect = async (source: string, get?: () => Promise<Row[]>) => {
    const checked = now.toISOString();
    if (get) {
      try {
        const rows = await get();
        if (!rows.every(validRow)) throw Error("invalid report");
        await storeRows(env.DB, rows, [{ source, checked, state: rows.length ? "ok" : "empty" }]);
        return;
      } catch {
        await storeRows(env.DB, [], [{ source, checked, state: "failed" }]);
        return;
      }
    }
    await storeRows(env.DB, [], [{ source, checked, state: "disabled" }]);
  };
  await Promise.all([
    collect("actions", account && token ? () => actionRows(account, token, now, request) : undefined),
    collect("itch-api", key ? () => itchRows(key, now, request) : undefined),
  ]);
}
