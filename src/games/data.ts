export const titles = {
  doomsday: "末日生存指南",
  shelter: "末世避难所",
  reborn: "投胎成动物",
  catflash: "全员睁眼",
  homeward: "各回各家",
  sleepcats: "别吵醒猫",
  snowball: "圣诞雪仗",
  mendel: "孟德尔的秘密花园",
  minute: "一分钟小游戏",
  vision: "动物眼里的世界",
  illusion: "眼见为假",
  sky: "生日天文馆",
  kin: "几亿年前是一家",
  glyphs: "三千年前的字",
  all: "全账号",
};
export type Game = keyof typeof titles;
export const sites = new Map<string, Game>(
  (
    [
      "shelter",
      "catflash",
      "homeward",
      "snowball",
      "mendel",
      "minute",
      "vision",
      "illusion",
      "sky",
      "kin",
      "glyphs",
    ] as Game[]
  ).map((game) => [game + ".defiabell.com", game]),
);
export const channels = {
  wx: "微信",
  xhs: "小红书",
  note: "小红书笔记",
  web: "个人站",
  itch: "itch.io",
  gamepix: "GamePix",
  poki: "Poki",
  coolmath: "Coolmath",
};
export type Channel = keyof typeof channels;
export const fields = {
  active: "日活",
  visits: "访问",
  newUsers: "新增注册",
  usersTotal: "累计人数",
  uses: "使用次数",
  usesTotal: "累计使用",
  seconds: "人均秒数",
  d1: "次留 %",
  d1Avg7: "近 7 日次留均值 %",
  revenueTotal: "累计收入 ¥",
  adShows: "广告曝光",
  adClicks: "广告点击",
  impressionsTotal: "累计曝光",
  viewsTotal: "累计观看",
  likesTotal: "赞",
  savesTotal: "收藏",
  commentsTotal: "评论",
  ctr: "点击率 %",
  impressions7: "7 日曝光",
  playsTotal: "累计游玩",
  plays30: "30 日游玩",
  revenue30: "30 日收入 €",
  downloadsTotal: "累计下载",
  purchasesTotal: "累计购买",
  views: "网页浏览",
  starts: "开局",
  finishes: "完成",
  shares: "分享",
  retries: "重玩",
  clicks: "链接点击",
  spend: "推广花费 ¥",
  status: "发布状态",
};
export type Key = keyof typeof fields;
export type Metrics = Partial<Record<Key, number>>;
export interface Row {
  game: Game;
  platform: Channel;
  day: string;
  metrics: Metrics;
}
export interface Sync {
  source: string;
  checked: string;
  state: string;
}
export const releases = ["待提交", "已提交", "已上线", "已暂停"];
export const allowed: Record<Channel, Key[]> = {
  wx: [
    "active",
    "visits",
    "newUsers",
    "usersTotal",
    "seconds",
    "d1",
    "revenueTotal",
    "adShows",
    "adClicks",
    "starts",
    "retries",
    "spend",
  ],
  xhs: ["active", "uses", "usersTotal", "usesTotal", "d1", "d1Avg7"],
  note: ["impressionsTotal", "viewsTotal", "likesTotal", "savesTotal", "commentsTotal", "ctr", "clicks", "spend"],
  itch: ["impressions7", "viewsTotal", "playsTotal", "downloadsTotal", "purchasesTotal", "ctr"],
  gamepix: ["plays30", "revenue30"],
  web: ["views", "visits", "starts", "finishes", "shares", "retries", "clicks", "spend"],
  poki: [],
  coolmath: [],
};
export function dateAt(now: Date, offset = 0) {
  return new Date(+now + offset * 86400000).toISOString().slice(0, 10);
}
export function validRow(value: unknown): value is Row {
  if (!value || typeof value !== "object") return false;
  const { game, platform, day, metrics } = value as Row;
  if (
    typeof game !== "string" ||
    !Object.hasOwn(titles, game) ||
    typeof platform !== "string" ||
    !Object.hasOwn(channels, platform) ||
    typeof day !== "string" ||
    !/^20\d\d-\d\d-\d\d$/.test(day) ||
    !Number.isFinite(Date.parse(day)) ||
    dateAt(new Date(day)) !== day ||
    !metrics ||
    typeof metrics !== "object" ||
    Array.isArray(metrics) ||
    !Object.keys(metrics).length
  )
    return false;
  if (game === "all" && platform !== "gamepix") return false;
  if (platform === "wx" && game !== "doomsday") return false;
  if (platform === "gamepix" && game !== "all" && ("plays30" in metrics || "revenue30" in metrics)) return false;
  return Object.entries(metrics).every(([k, n]) => {
    if (!Number.isFinite(n) || n < 0 || n > Number.MAX_SAFE_INTEGER) return false;
    if (k === "status") return Number.isInteger(n) && n < releases.length;
    if (!allowed[platform].includes(k as Key)) return false;
    if (["d1", "d1Avg7", "ctr"].includes(k)) return n <= 100;
    return ["revenueTotal", "revenue30", "spend", "seconds"].includes(k) || Number.isInteger(n);
  });
}

// Merge fields within the same report date. Collection retries must neither
// double-count nor erase fields supplied separately (e.g. portal vs API).
export async function storeRows(db: D1Database, rows: Row[], sync: Sync[] = []) {
  const writes = rows.map((r) =>
    db
      .prepare(
        `INSERT INTO game_daily(game,platform,day,metrics) VALUES (?,?,?,?)
    ON CONFLICT(day,game,platform) DO UPDATE SET metrics=json_patch(game_daily.metrics,excluded.metrics)`,
      )
      .bind(r.game, r.platform, r.day, JSON.stringify(r.metrics)),
  );
  for (const s of sync)
    writes.push(
      db
        .prepare(
          `INSERT INTO game_sync(source,checked,state) VALUES(?,?,?)
    ON CONFLICT(source) DO UPDATE SET checked=excluded.checked,state=excluded.state`,
        )
        .bind(s.source, s.checked, s.state),
    );
  if (writes.length) await db.batch(writes);
}

export async function loadGames(db: D1Database, now: Date) {
  const from = dateAt(now, -61),
    today = dateAt(now, 8 / 24);
  const [daily, web, runs] = await db.batch([
    db
      .prepare(
        `SELECT * FROM game_daily WHERE day BETWEEN ? AND ?
      UNION ALL
      SELECT game,platform,MAX(day) AS day,json_object('status',json_extract(metrics,'$.status')) AS metrics
      FROM game_daily WHERE day < ? AND json_extract(metrics,'$.status') IS NOT NULL
      GROUP BY game,platform ORDER BY day`,
      )
      .bind(from, today, from),
    db
      .prepare("SELECT site,date,pageviews,visitors FROM site_daily WHERE date BETWEEN ? AND ?")
      .bind(from, dateAt(now, -1)),
    db.prepare("SELECT * FROM game_sync ORDER BY source"),
  ]);
  const rows = new Map<string, Row>();
  const add = (r: Row) => {
    const key = r.game + "/" + r.platform + "/" + r.day;
    rows.set(key, { ...r, metrics: { ...rows.get(key)?.metrics, ...r.metrics } });
  };
  for (const r of daily.results as unknown as (Omit<Row, "metrics"> & { metrics: string })[])
    add({ ...r, metrics: JSON.parse(r.metrics) });
  for (const r of web.results as unknown as {
    site: string;
    date: string;
    pageviews: number;
    visitors: number;
  }[]) {
    const game = sites.get(r.site);
    if (game) add({ game, platform: "web", day: r.date, metrics: { views: r.pageviews, visits: r.visitors } });
  }
  return {
    rows: [...rows.values()].sort((a, b) => a.day.localeCompare(b.day)),
    runs: runs.results as unknown as Sync[],
    today,
  };
}
