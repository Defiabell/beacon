// Run outside the Worker. Keep browser sessions, tokens and raw exports local.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

function collect(script) {
  const child = spawnSync(process.execPath, [fileURLToPath(new URL(script, import.meta.url))], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
    timeout: 130000,
    env: Object.fromEntries(["HOME", "PATH", "TMPDIR", "USER", "LANG"].map((k) => [k, process.env[k]])),
  });
  if (child.status !== 0) return [];
  return JSON.parse(child.stdout);
}

const files = process.argv.slice(2).filter((a) => a !== "--send");
const send = process.argv.includes("--send");
const token = process.env.GAME_IMPORT_TOKEN;
const endpoint = new URL("/api/admin/games", process.env.BEACON_URL || "http://127.0.0.1:48794");
if (send && (!token || !["http://127.0.0.1:48794", "https://beacon.defiabell.com"].includes(endpoint.origin)))
  throw Error("Missing GAME_IMPORT_TOKEN or unsupported Beacon origin");

const rows = files.length
  ? files.flatMap((path) => JSON.parse(readFileSync(path, "utf8")))
  : [...collect("portals.mjs"), ...collect("wechat.mjs")];
const states = {};
if (!files.length) {
  for (const source of ["wx", "xhs", "note", "itch", "gamepix"]) {
    const data = rows.filter((row) => row.platform === source);
    const games = new Set(data.map((row) => row.game));
    const required = { wx: 1, xhs: 4, note: 2, itch: 4, gamepix: 1 };
    const complete =
      games.size >= required[source] &&
      (source !== "wx" ||
        (data.some((r) => r.metrics.d1 != null) && data.some((r) => r.metrics.revenueTotal != null))) &&
      (source !== "xhs" ||
        ["reborn", "shelter"].every((g) => data.some((r) => r.game === g && r.metrics.active != null)));
    states[source] = complete ? "ok" : "failed";
  }
}
if (!send) {
  console.log(JSON.stringify({ rows, states }));
} else {
  if (rows.length > 200) throw Error("Split files into batches of 200 rows or fewer");
  const res = await fetch(endpoint, {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(20000),
    headers: { "Content-Type": "application/json", Authorization: "Bearer " + token },
    body: JSON.stringify({ rows, states }),
  });
  if (!res.ok) throw Error("Beacon rejected import (HTTP " + res.status + ")");
  console.log(new Date().toISOString(), (await res.json()).accepted, "rows accepted", states);
  if (Object.values(states).includes("failed")) process.exitCode = 1;
}
