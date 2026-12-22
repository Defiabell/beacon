import { page, esc } from "../ui/layout";
import { navHeader } from "../ui/pages";
import { dayChart, fmtInt } from "../ui/charts";
import { channels, titles, fields, releases, allowed, dateAt, type Key, type loadGames } from "./data";
import { report, sum } from "./report";

type Data = Awaited<ReturnType<typeof loadGames>>;
type Item = ReturnType<typeof report>["items"][number];
const sortNames = {
  active: "日均活跃",
  growth: "新增人数",
  d1: "次日留存",
  seconds: "人均时长",
  revenue: "收入增量",
};
type Sort = keyof typeof sortNames;
function fmt(n?: number, unit = "") {
  return n == null ? "—" : (Number.isInteger(n) ? fmtInt(n) : Number(n.toFixed(2))) + unit;
}
const money = (v?: number, sign = "¥") => (v == null ? "—" : sign + v.toFixed(2));
function table(head: string[], body: string[][]) {
  const tr = (row: string[], cell: string) =>
    "<tr>" + row.map((v, i) => `<${cell} class="${i ? "num" : ""}">${v}</${cell}>`).join("") + "</tr>";
  return `<div class="gb-scroll"><table class="daily"><thead>${tr(head, "th")}</thead><tbody>${body.map((r) => tr(r, "td")).join("")}</tbody></table></div>`;
}
function card(title: string, sub: string, content: string) {
  return `<section class="card"><h2>${title}</h2><p class="sub">${sub}</p>${content}</section>`;
}
const css = `
.gb [id]{scroll-margin-top:120px}.gb-line,.gb-tabs{display:flex;gap:8px;flex-wrap:wrap;align-items:center;justify-content:space-between}
.gb-tabs{justify-content:flex-start;gap:4px}.gb-tabs a,.gb-tabs b{font-size:13px;padding:6px 10px;border-radius:7px}
.gb-tabs b{color:var(--sug-ink);background:var(--sug-bg)}
.gb a{color:var(--series-1);text-decoration:none}.gb a:hover{text-decoration:underline}
.gb-scroll{overflow:auto}.gb-scroll table{min-width:100%}.gb-scroll td:first-child,.gb-scroll th:first-child{position:sticky;left:0;background:var(--surface-1);padding-right:14px}
.gb-numbers,.gb-plots{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:12px}
.gb-plots{grid-template-columns:repeat(2,minmax(0,1fr))}.gb-numbers b{font-size:26px;font-variant-numeric:tabular-nums;letter-spacing:-.03em;display:block;margin:7px 0}
.gb-numbers span,.gb small,.gb summary,.gb li{font-size:13px;color:var(--ink-2)}
.gb small{font-size:12px;display:block}.gb ul{margin:6px 0;padding-left:18px}.gb li{margin-top:5px}
.gb summary{cursor:pointer;padding:7px 0}.gb .gb-alert{border-left:3px solid var(--p2)}
.gb .gb-tag{font-size:11px;border-radius:6px;background:var(--wash);padding:3px 6px;margin-left:6px;vertical-align:middle}
.gb .gb-ok{color:var(--good-text)}.gb .gb-warn{color:var(--bad-text)}
@media(max-width:740px){.gb-plots{display:block}.gb-numbers{grid-template-columns:repeat(2,minmax(0,1fr));gap:8px;margin-bottom:12px}.gb-numbers .card{padding:12px;margin:0}.gb-numbers b{font-size:22px}.gb .card{padding:12px}}
`;

export function renderGames(data: Data, q: URLSearchParams) {
  const days = [1, 7, 30].find((n) => String(n) === q.get("days")) ?? 7;
  const sort = (Object.keys(sortNames) as Sort[]).find((k) => k === q.get("sort")) ?? "active";
  const game = data.rows.find((r) => r.game === q.get("game"))?.game;
  const { dates, start, end, items } = report(
    data.rows.filter((r) => !game || r.game === game),
    data.today,
    days,
  );
  const url = (id = game, n = days, s = sort) => `/games?days=${n}&amp;sort=${s}${id ? "&amp;game=" + id : ""}`;
  const name = (i: Item) => `<a href="${url(i.game)}">${titles[i.game]}</a>`;
  const label = (i: Item) => name(i) + `<small>${channels[i.platform]}</small>`;
  const tabs = (pairs: [string, string, boolean][]) =>
    `<div class="gb-tabs">${pairs.map(([href, title, on]) => (on ? `<b>${title}</b>` : `<a href="${href}">${title}</a>`)).join("")}</div>`;
  const title = game ? titles[game] : "游戏经营";
  let html =
    navHeader("games", true) +
    `<main class="gb">${game ? `<p class="crumb"><a href="/games?days=${days}">← 全部游戏</a></p>` : ""}
    <div class="gb-line"><h1>${title}<span class="gb-tag">仅管理员</span></h1>${tabs([1, 7, 30].map((d) => [url(game, d), d === 1 ? "昨日" : "近 " + d + " 天", days === d]))}</div>
    <p class="lead">${start} 至 ${end} · 按来源报表日期统计，个人站使用 UTC。累计和滚动指标取最新快照，— 表示缺少数据。</p>`;
  const group = (p: Item["platform"]) => items.filter((i) => i.platform === p);
  const wx = group("wx")[0],
    web = group("web"),
    xhs = group("xhs"),
    itch = group("itch"),
    gp = group("gamepix");
  const delta = (v?: number) => (v == null ? "" : " · 环比 " + (v > 0 ? "+" : "") + fmt(v, "%"));
  const kpis: string[] = [];
  const tile = (l: string, v: string, sub: string) =>
    kpis.push(`<div class="card"><span>${l}</span><b>${v}</b><small>${sub}</small></div>`);
  const coverage = (i: Item, k: Key) => `${i.count(k)}/${days} 天有记录`;
  if (wx) {
    tile("微信 · 收入增量", money(wx.revenue), "累计 " + money(wx.latest.revenueTotal));
    tile("微信 · 新增注册", fmt(wx.growth), coverage(wx, "newUsers") + delta(wx.comparison("newUsers")));
    tile("微信 · 日均活跃", fmt(wx.active), coverage(wx, "active") + delta(wx.comparison("active")));
    tile(
      "微信 · 注册次留",
      fmt(wx.d1, "%"),
      "可统计次留的新增 " +
        fmt(
          sum(
            wx.period.filter((r) => r.metrics.d1 != null),
            "newUsers",
          ),
        ) +
        " 人",
    );
  } else {
    for (const i of [...xhs, ...itch, ...web, ...gp].slice(0, 4)) {
      const x = i.latest,
        p = i.platform;
      const [k, v] =
        p === "xhs"
          ? ["累计使用人数", fmt(x.usersTotal)]
          : p === "itch"
            ? ["7 日曝光", fmt(x.impressions7)]
            : p === "web"
              ? ["网页访问", fmt(sum(i.period, "visits"))]
              : ["30 日收入", money(x.revenue30, "€")];
      tile(channels[p] + " · " + k, v, titles[i.game] + " · " + i.day.slice(5));
    }
  }
  html += '<div class="gb-numbers">' + kpis.join("") + "</div>";
  if (!items.length) html += card("等待首次同步", "授权采集后，这里会显示游戏、来源和报表日期。", "");
  if (!game && items.length) {
    const links = [
      ["players", "玩家与留存", wx || xhs.length],
      ["income", "微信收入", wx],
      ["xhs", "小红书", xhs.length],
      ["posts", "笔记", group("note").length],
      ["sites", "个人站", web.length],
      ["overseas", "海外发行", itch.length],
      ["releases", "发行进度", items.some((i) => i.latest.status != null)],
      ["sync", "同步情况", data.runs.length],
    ];
    html +=
      '<div class="gb-tabs" style="margin-bottom:14px">' +
      links
        .filter((a) => a[2])
        .map((a) => '<a href="#' + a[0] + '">' + a[1] + "</a>")
        .join("") +
      "</div>";
  }
  const alerts: string[] = [];
  const plots: string[] = [];
  const plot = (i: Item, k: Key, unit = fields[k]) => {
    const values = dates.map((d) => i.period.find((r) => r.day === d)?.metrics[k] ?? null);
    if (values.every((v) => v === null)) return;
    plots.push(
      card(
        titles[i.game] + " · " + unit,
        channels[i.platform] + " · " + coverage(i, k),
        dayChart({ dates, values, label: unit, height: 104 }),
      ),
    );
  };
  if (wx) {
    plot(wx, "active");
    plot(wx, "newUsers");
  }
  if (game || !wx) {
    for (const i of xhs) {
      plot(i, "active");
      plot(i, "uses");
    }
    if (game)
      for (const i of web) {
        plot(i, "visits");
        plot(i, "starts");
      }
  }
  if (plots.length) html += '<div class="gb-plots">' + plots.join("") + "</div>";
  const rank = [...group("wx"), ...xhs].sort((a, b) => (b[sort] ?? -Infinity) - (a[sort] ?? -Infinity));
  if (rank.length)
    html += card(
      '<span id="players">玩家与留存</span>',
      "点游戏名看各渠道。微信按新增注册人数加权，小红书取平台近 7 日均值。日均仅含有记录的日期。",
      tabs((Object.keys(sortNames) as Sort[]).map((k) => [url(game, days, k), sortNames[k], sort === k])) +
        table(
          [
            "游戏 / 平台",
            "累计人数",
            "新增¹",
            "日均活跃",
            "活跃天数覆盖",
            "次留",
            "人均时长",
            "收入增量",
            "累计人数截至",
          ],
          rank.map((i) => [
            label(i),
            fmt(i.latest.usersTotal),
            fmt(i.growth),
            fmt(i.active),
            i.count("active") + "/" + days,
            fmt(i.d1, "%"),
            fmt(i.seconds == null ? undefined : i.seconds / 60, " 分"),
            money(i.revenue),
            i.asOf.usersTotal ?? "—",
          ]),
        ) +
        "<small>¹ 微信为有记录日的注册数之和，小红书为区间两端累计差。不同平台不合并去重。</small>",
    );
  if (wx)
    html += card(
      '<span id="income">微信收入与广告</span>',
      "人民币 · 按期末和期初前一天的累计值算增量。每千局收入和推广回报仅在分母数据完整时显示。",
      table(
        ["游戏", "上期增量", "本期增量", "广告曝光", "广告点击", "每千局收入", "推广花费", "推广回报", "累计收入"],
        [
          [
            name(wx),
            money(wx.previousRevenue),
            money(wx.revenue),
            fmt(sum(wx.period, "adShows")),
            fmt(sum(wx.period, "adClicks")),
            money(wx.rpm),
            money(wx.spend),
            fmt(wx.roi, "%"),
            money(wx.latest.revenueTotal),
          ],
        ],
      ) +
        dayChart({
          dates,
          values: dates.map((d) => {
            const v = wx.period.find((r) => r.day === d)?.metrics.revenueTotal;
            return v == null ? null : Math.round(v * 100);
          }),
          label: "累计收入（分）",
          kind: "line",
          height: 85,
        }),
    );
  if (xhs.length)
    html += card(
      '<span id="xhs">小红书小工具</span>',
      "列表累计人数与按天更新的使用明细分开统计。",
      table(
        ["游戏", "累计使用人数", "累计使用次数", "区间使用次数", "区间最后一天人数", "最近明细"],
        xhs.map((i) => [
          name(i),
          fmt(i.latest.usersTotal),
          fmt(i.latest.usesTotal),
          fmt(sum(i.period, "uses")),
          fmt(i.period.find((r) => r.day === end)?.metrics.active),
          i.asOf.active ?? "—",
        ]),
      ),
    );
  const notes = group("note");
  if (notes.length)
    html += card(
      '<span id="posts">笔记表现</span>',
      "跟踪每款游戏选定的推广笔记。观看和游戏开局没有逐人关联，不能直接算转化率。",
      table(
        ["游戏", "曝光", "观看", "封面点击率", "点赞", "收藏", "评论", "链接点击", "快照"],
        notes.map((i) => [
          name(i),
          fmt(i.latest.impressionsTotal),
          fmt(i.latest.viewsTotal),
          fmt(i.latest.ctr, "%"),
          fmt(i.latest.likesTotal),
          fmt(i.latest.savesTotal),
          fmt(i.latest.commentsTotal),
          fmt(i.latest.clicks),
          i.day,
        ]),
      ),
    );
  if (web.length)
    html += card(
      '<span id="sites">个人站 · 访问与开局</span>',
      "按访问次数排列。浏览不代表开局，互动事件按实际收到的次数统计。",
      table(
        ["游戏", "浏览", "访问", "访问环比", "开局", "完成", "重玩", "分享", "访问覆盖"],
        web
          .sort((a, b) => (sum(b.period, "visits") ?? -1) - (sum(a.period, "visits") ?? -1))
          .map((i) => [
            name(i),
            fmt(sum(i.period, "views")),
            fmt(sum(i.period, "visits")),
            fmt(i.comparison("visits"), "%"),
            ...(["starts", "finishes", "retries", "shares"] as Key[]).map((k) => fmt(sum(i.period, k))),
            i.count("visits") + "/" + days,
          ]),
      ),
    );
  if (itch.length)
    html += card(
      '<span id="overseas">itch.io · 海外发行</span>',
      "近 7 日展示与累计浏览使用不同时间窗口。浏览和游玩可能包含自测。",
      table(
        ["游戏", "近 7 日展示", "点击率", "累计浏览", "累计游玩", "累计下载", "累计购买", "展示截至", "浏览截至"],
        itch.map((i) => [
          name(i),
          fmt(i.latest.impressions7),
          fmt(i.latest.ctr, "%"),
          fmt(i.latest.viewsTotal),
          fmt(i.latest.playsTotal),
          fmt(i.latest.downloadsTotal),
          fmt(i.latest.purchasesTotal),
          i.asOf.impressions7 ?? "—",
          i.asOf.viewsTotal ?? "—",
        ]),
      ),
    );
  if (gp.some((i) => i.game === "all"))
    html += card(
      "GamePix · 全账号",
      "最近 30 天滚动汇总，不分摊到单款游戏。",
      table(
        ["范围", "游玩", "收入", "快照"],
        gp
          .filter((i) => i.game === "all")
          .map((i) => ["全账号", fmt(i.latest.plays30), money(i.latest.revenue30, "€"), i.day]),
      ),
    );
  const status = items.filter((i) => i.latest.status != null);
  if (status.length)
    html += card(
      '<span id="releases">发行进度</span>',
      "最近一次确认的状态",
      table(
        ["游戏", "渠道", "状态", "确认日期"],
        status.map((i) => [name(i), channels[i.platform], releases[i.latest.status!], i.asOf.status!]),
      ),
    );
  const cutoff = dateAt(new Date(data.today), -2);
  for (const i of items) {
    const who = titles[i.game] + " · " + channels[i.platform];
    if (i.platform === "gamepix" && i.latest.plays30 === 0)
      alerts.push("GamePix 近 30 天上报 0 局，核对分发和统计。");
    if (
      i.platform === "xhs" &&
      i.asOf.usersTotal &&
      i.asOf.usersTotal >= cutoff &&
      i.latest.usersTotal === 0 &&
      i.asOf.status &&
      i.latest.status === 2 &&
      i.asOf.status <= dateAt(new Date(data.today), -4)
    )
      alerts.push(who + " 确认上线已超过 72 小时，累计使用人数仍为 0。");
    if (i.platform === "itch" && (i.latest.impressions7 ?? 0) >= 100 && i.latest.playsTotal === 0)
      alerts.push(who + " 近 7 日有百次以上展示，累计游玩仍为 0。");
    if (i.platform === "wx" && i.active && i.revenue === 0) alerts.push(who + " 有活跃用户但未产生收入增量。");
    if (
      i.platform === "web" &&
      (sum(i.period, "visits") ?? 0) >= 30 &&
      i.starts === 0 &&
      i.count("starts") === days
    )
      alerts.push(who + " 有访问但没有开局。");
    const lastData = i.history.filter((r) => Object.keys(r.metrics).some((k) => k !== "status")).at(-1)?.day;
    if (lastData && lastData < cutoff) alerts.push(who + " 最近记录停在 " + lastData + "。");
  }
  const states: Record<string, string> = { failed: "采集失败", ok: "已同步", disabled: "未配置", empty: "无记录" };
  const sources: Record<string, string> = { ...channels, actions: "个人站互动", "itch-api": "itch.io API" };
  for (const r of data.runs)
    if (r.state === "failed" || r.checked.slice(0, 10) < cutoff)
      alerts.push(esc(sources[r.source] ?? r.source) + " 采集失败或已过期，请检查授权及登录状态。");
  if (alerts.length)
    html += `<section class="card gb-alert"><h2>需要关注</h2><ul>${alerts.map((t) => "<li>" + t + "</li>").join("")}</ul></section>`;
  if (game)
    for (const i of items) {
      const ks = allowed[i.platform].filter((k) => i.latest[k] != null);
      if (!ks.length) continue;
      const rows = i.history.filter((r) => r.day >= start).reverse();
      html += card(
        channels[i.platform] + " · 每日记录",
        "含今日快照，便于核对来源日期。",
        table(
          ["日期", ...ks.map((k) => fields[k])],
          rows.map((r) => [r.day, ...ks.map((k) => fmt(r.metrics[k]))]),
        ),
      );
    }
  if (data.runs.length)
    html += card(
      '<span id="sync">同步情况</span>',
      "检查时间为 UTC。历史导入不视为自动同步成功。",
      table(
        ["来源", "状态", "检查时间"],
        data.runs.map((r) => [
          esc(sources[r.source] ?? r.source),
          states[r.state] ?? "未知",
          esc(r.checked.slice(0, 16).replace("T", " ")),
        ]),
      ),
    );
  return page(title + " · Beacon", html + "</main>").replace("</style>", css + "</style>");
}
