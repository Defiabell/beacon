import { isAuthed, timingSafeEqual } from "../auth";
import type { Env } from "../types";
import { loadGames, storeRows, validRow, dateAt } from "./data";
import { renderGames } from "./view";

const headers = {
  "Cache-Control": "private, no-store",
  "X-Robots-Tag": "noindex, nofollow",
  "Referrer-Policy": "no-referrer",
};
export async function gamesRoute(req: Request, env: Env, now = new Date()) {
  const url = new URL(req.url);
  const result = (status: number, message: string) => Response.json({ message }, { status, headers });
  if (url.pathname === "/games" && req.method === "GET") {
    if (!isAuthed(req, env))
      return new Response(null, { status: 303, headers: { ...headers, Location: "/login" } });
    return new Response(renderGames(await loadGames(env.DB, now), url.searchParams), {
      headers: {
        ...headers,
        "Content-Type": "text/html; charset=utf-8",
        "Content-Security-Policy":
          "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'",
      },
    });
  }
  if (url.pathname !== "/api/admin/games" || req.method !== "POST") return result(404, "not found");
  const auth = req.headers.get("Authorization") ?? "";
  if (
    !auth.startsWith("Bearer ") ||
    ![env.GAME_IMPORT_TOKEN, env.ADMIN_TOKEN].some((t) => t && timingSafeEqual(auth.slice(7), t))
  )
    return result(401, "unauthorized");
  if (req.headers.get("Content-Type")?.split(";")[0] !== "application/json")
    return result(415, "expected application/json");
  if (Number(req.headers.get("Content-Length")) > 262144) return result(413, "batch too large");
  const data = await req.json<unknown>().catch(() => null);
  if (!data || typeof data !== "object" || !("rows" in data) || !Array.isArray(data.rows))
    return result(400, "expected rows");
  const { rows } = data;
  const today = dateAt(now, 8 / 24);
  if (rows.length > 200 || !rows.every((r) => validRow(r) && r.day <= today)) return result(400, "invalid report");
  const states = "states" in data ? data.states : {};
  if (!states || typeof states !== "object" || Array.isArray(states)) return result(400, "invalid states");
  const runs = Object.entries(states).map(([source, state]) => ({ source, state, checked: now.toISOString() }));
  if (
    (!rows.length && !runs.length) ||
    runs.some(
      (r) =>
        !["wx", "xhs", "note", "gamepix", "itch"].includes(r.source) ||
        !["ok", "failed", "empty"].includes(r.state) ||
        (r.state === "ok" && !rows.some((row) => row.platform === r.source)),
    )
  )
    return result(400, "invalid source report");
  await storeRows(env.DB, rows, runs);
  return Response.json({ accepted: rows.length }, { headers });
}
