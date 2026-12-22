import { dateAt, type Row, type Key, type Metrics } from "./data";

export function sum(rows: Row[], key: Key) {
  const values = rows.flatMap((r) => r.metrics[key] ?? []);
  return values.length ? values.reduce((a, b) => a + b, 0) : undefined;
}

export function change(rows: Row[], start: string, end: string, key: Key) {
  const a = rows.find((r) => r.day === dateAt(new Date(start), -1))?.metrics[key];
  const b = rows.find((r) => r.day === end)?.metrics[key];
  return a === undefined || b === undefined ? undefined : Math.round((b - a) * 100) / 100;
}

function weighted(rows: Row[], key: Key, weight: Key) {
  const valid = rows.filter((r) => r.metrics[key] != null && !!r.metrics[weight]);
  const count = sum(valid, weight);
  if (!count) return undefined;
  return valid.reduce((n, r) => n + r.metrics[key]! * r.metrics[weight]!, 0) / count;
}

export function report(rows: Row[], today: string, days: number) {
  const dates = Array.from({ length: days }, (_, i) => dateAt(new Date(today), i - days));
  const end = dates[days - 1],
    start = dates[0];
  const groups = new Map<string, Row[]>();
  for (const row of rows) {
    const key = row.platform + "/" + row.game;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(row);
  }
  const items = [...groups.values()].map((history) => {
    const { game, platform, day } = history.at(-1)!;
    const latest: Metrics = {};
    const asOf: Partial<Record<Key, string>> = {};
    for (const r of history) {
      Object.assign(latest, r.metrics);
      for (const k of Object.keys(r.metrics)) asOf[k as Key] = r.day;
    }
    const period = history.filter((r) => r.day >= start && r.day <= end);
    const count = (key: Key) => period.filter((r) => r.metrics[key] != null).length;
    const active = sum(period, "active"),
      starts = sum(period, "starts");
    const revenue = change(history, start, end, "revenueTotal");
    const spend = sum(period, "spend");
    const newUsers = sum(period, "newUsers");
    const users = change(history, start, end, "usersTotal");
    const d1 = platform === "wx" ? weighted(period, "d1", "newUsers") : latest.d1Avg7;
    const seconds = weighted(period, "seconds", "active");
    const priorEnd = dateAt(new Date(start), -1);
    const priorStart = dateAt(new Date(start), -days);
    const prior = history.filter((r) => r.day >= priorStart && r.day <= priorEnd);
    const comparison = (key: Key) => {
      const total = sum(period, key),
        prev = sum(prior, key);
      if (
        total == null ||
        !prev ||
        count(key) !== days ||
        prior.filter((r) => r.metrics[key] != null).length !== days
      )
        return undefined;
      return ((total - prev) / prev) * 100;
    };
    const previousRevenue = change(history, priorStart, priorEnd, "revenueTotal");
    const rpm = revenue != null && starts && count("starts") === days ? (revenue * 1000) / starts : undefined;
    const roi =
      revenue != null && spend && count("spend") === days ? ((revenue - spend) * 100) / spend : undefined;
    return {
      game,
      platform,
      day,
      latest,
      asOf,
      period,
      history,
      count,
      comparison,
      starts,
      revenue,
      previousRevenue,
      spend,
      roi,
      rpm,
      d1,
      seconds,
      active: active === undefined ? undefined : active / count("active"),
      growth: newUsers ?? users,
    };
  });
  return { dates, start, end, items };
}
