import type { MetricCoverage } from "../metrics";
// Five SSR page renderers, one per route in Task 12's router. Every function
// returns a complete HTML document (via layout.page) ready to hand back in a
// Response. All dynamic (DB-, GitHub-, or user-submitted-) text passes through
// esc() before being interpolated — see src/ui/layout.ts for that contract.
//
// Look & feel follows design/pages/{overview,project,matrix,todos,posts}.html
// verbatim (class names, layout). See task-12-report.md for the handful of
// deliberate deviations where the data available from src/api/public.ts
// doesn't (yet) carry what the mockup shows.
import type { Overview, OverviewTrend, ProjectDetail, ProjectSiteReferrals, MatrixData, MatrixChannel, MatrixCoverageRow, MatrixEffect, ReferredTraffic, PostWithMetrics, ProjectSummary, SiteRow, SurfaceBreakdown, WorkerTotal } from "../api/public";
import { TREND_WINDOWS, type TrendsData, type TrendGroup, type DaySeries, type SiteDetail } from "../api/trends";
import type { ChannelKind } from "../channels";
import type { Todo, SourceRun, ReferrerRow, CheckResult, Platform } from "../types";
import type { EventImpact, EventAttribution, ImpactWindow } from "../impact/attribute";
import { CONFIG, isZoneSite, siteFor } from "../config";
import { page, esc } from "./layout";
import { dayChart, hasGaps, icon, rankList, sparkBars, statTile, sumOrNull, windowDeltaPct, fmtInt, fmtDay, type ChartMarker, type RankRow } from "./charts";

type NavKey = "games" | "overview" | "trends" | "matrix" | "todos" | "posts" | "impact" | null;

const SOURCE_LABELS: Record<string, string> = { audit: "体检", matrix: "矩阵", manual: "手动" };
const SOURCE_NAMES: Record<string, string> = { github: "GitHub", posts: "帖子", goatcounter: "GoatCounter", cloudflare: "Cloudflare", audit: "体检", seo: "页面体检" };
const PLATFORM_LABELS: Record<Platform, string> = { v2ex: "V2EX", linuxdo: "LinuxDO", hn: "HN", reddit: "Reddit", github: "GitHub" };
const CHECK_LABELS: Record<string, string> = {
  description: "description ≥ 20 字符",
  topics: "topics ≥ 3 个",
  license: "LICENSE",
  "readme-english-intro": "README 英文简介",
  "readme-visual": "README 含截图",
  "release-assets": "Release 产物",
  "readme-links": "README 链接可用",
  "social-preview": "social preview 图",
  homepage: "homepage 字段",
  "well-known": "robots / sitemap / llms.txt",
  "seo-title": "title 长度合适",
  "seo-description": "meta description 长度合适",
  "seo-h1": "恰好一个 h1",
  "seo-canonical": "canonical 指向本站",
  "seo-og-image": "og:image 是真图",
  "seo-jsonld": "JSON-LD 可解析",
  "seo-text": "服务端 HTML 有可见文字",
  "seo-sitemap": "sitemap 干净",
  "seo-content-status": "服务端 HTML 含正文",
  "seo-content-canonical": "canonical 指向当前页面",
  "seo-content-title": "正文主标题只出现一次",
  "seo-content-copy": "正文没有重复段落",
  "seo-content-draft": "没有待定稿提示",
  "seo-content-redirect": "旧址一步永久跳到原文"
};

function sourceLabel(s: string): string {
  return SOURCE_LABELS[s] ?? s;
}

// Login/logout affordance shared by every page's header (navHeader below, and
// renderProject's own simpler header). Logged out: a plain GET link to the
// login form. Logged in: a POST /logout form — logout is a state change (it
// clears a cookie), so per the project's no-JS/forms-only rule it must be a
// real form submission, not a GET link; `form.blend` (src/ui/layout.ts) makes
// it lay out as if it were just the <button> itself, so it sits inline with
// the other nav <a> links.
function authLink(authed: boolean): string {
  return authed
    ? `<form method="post" action="/logout" class="blend"><button type="submit" class="navlink">登出</button></form>`
    : `<a href="/login">登录</a>`;
}

// Shared header/nav. Nav links + active-page highlighting are identical
// across overview/matrix/todos/posts; the project detail page uses a
// simpler "← 返回总览" nav instead (matches design/pages/project.html), so it
// builds its own header rather than calling this.
const LOGO = `<span class="logo">${icon("beacon", 16)}beacon</span>`;

export function navHeader(active: NavKey, authed: boolean): string {
  const link = (href: string, label: string, key: NavKey & string) =>
    `<a${key === active ? ' class="active"' : ""} href="${href}">${icon(key, 15)}${label}</a>`;
  return (
    `<header>${LOGO}<nav>` +
    `${link("/", "总览", "overview")}${link("/trends", "趋势", "trends")}${link("/matrix", "渠道矩阵", "matrix")}` +
    `${link("/todos", "待办", "todos")}${link("/posts", "帖子", "posts")}${link("/impact", "效果", "impact")}` +
    `${authed ? link("/games", "游戏经营", "games") : ""}${authLink(authed)}` +
    `</nav></header>`
  );
}

// The fragment name a channel's how-to entry is anchored under. Two places
// interpolate it — the overview's suggestion href (`/matrix#…`, via
// encodeURIComponent) and the entry's own `id` attribute (via esc) — and a deep
// link lands nowhere at all if the two ever disagree. Routing both through one
// function is what keeps the pair in lockstep; test/channels.test.ts pins
// channel ids to plain slugs, on which esc() and encodeURIComponent() are both
// the identity, which is why the differing escapes are safe here.
function channelAnchorId(channelId: string): string {
  return `ch-${channelId}`;
}

function projectTagsLabel(name: string): string {
  const p = CONFIG.projects.find(p => p.name === name);
  return p ? p.tags.join(" / ") : "";
}

function deltaArrow(n: number): string {
  const arrow = n > 0 ? "▲" : n < 0 ? "▼" : "→";
  return `${arrow} ${Math.abs(n)}`;
}

function fmtNum(n: number | null | undefined): string {
  return n === null || n === undefined ? "—" : String(n);
}

// Thousands-separated variant for the larger figures (site and Worker totals).
function fmtCount(n: number | null | undefined): string {
  return n === null || n === undefined ? "—" : fmtInt(n);
}

// SQLite datetime('now')/ISO timestamps both start "YYYY-MM-DD..."; trimming
// to 16 chars gives a stable "YYYY-MM-DD HH:MM" regardless of which format
// produced the string, without pulling in a date-parsing dependency.
function fmtDateTime(s: string): string {
  return s.replace("T", " ").slice(0, 16);
}

function fmtDate(s: string): string {
  return s.slice(0, 10);
}

// ---- overview -------------------------------------------------------------

function freshnessBar(allSources: SourceRun[]): string {
  const sources = allSources.filter(s => !s.source.startsWith("github:"));
  if (sources.length === 0) {
    return `<p class="fresh"><span class="dot"></span>暂无数据更新记录</p>`;
  }
  const latest = sources.reduce((a, b) => (a.lastRunAt > b.lastRunAt ? a : b));
  // A source nobody set up is not a status worth a permanent slot in this bar
  // (GoatCounter has read "未配置" since launch); /api/health still lists it.
  // A failed one carries its error as a tooltip, so "✗" is not a dead end.
  const parts = sources
    .filter(s => s.error !== "not configured" && s.error !== "no sites configured")
    .map(s => {
      const name = esc(SOURCE_NAMES[s.source] ?? s.source);
      return s.ok ? `${name} ✓` : `<span title="${esc(s.error ?? "")}">${name} ✗</span>`;
    })
    .join(" · ");
  return `<p class="fresh"><span class="dot"></span>数据更新于 ${esc(fmtDateTime(latest.lastRunAt))} · ${parts}</p>`;
}

interface ActionItem {
  priLabel: string;
  priClass: string;
  srcLabel: string;
  title: string;
  href: string;
  linkLabel: string;
}

const ACTION_ITEMS_LIMIT = 5;

// Where a todo's fix lives. Repo-audit todos are filed under a project name;
// page-audit todos under a page key (a host, or host/path), whose results are
// shown on that host's site page rather than on any project page.
function todoHref(project: string): string {
  if (CONFIG.projects.some(p => p.name === project)) return `/p/${encodeURIComponent(project)}`;
  return `/s/${encodeURIComponent(project.split("/")[0])}`;
}

// 「本周建议行动」= top open todos first, then top scored channel suggestions
// filling any remaining slots up to 5 total (both inputs already arrive
// priority/score-sorted from src/api/public.ts's buildOverview).
function actionItems(o: Overview): ActionItem[] {
  const todoItems: ActionItem[] = o.topTodos.slice(0, ACTION_ITEMS_LIMIT).map(t => ({
    priLabel: `P${t.priority}`,
    priClass: `p${t.priority}`,
    srcLabel: sourceLabel(t.source),
    title: t.title,
    href: todoHref(t.project),
    linkLabel: "去修复 →"
  }));
  const remaining = ACTION_ITEMS_LIMIT - todoItems.length;
  const suggestionItems: ActionItem[] =
    remaining > 0
      ? o.suggestions.slice(0, remaining).map(s => ({
          priLabel: "",
          priClass: "",
          srcLabel: "矩阵",
          // Proven referral is stated before the fit score because that is the
          // order suggestPairs now ranks by — a channel that has actually sent
          // people beats one that merely shares tags, and the label has to say
          // which kind of suggestion this is or the new ordering looks random.
          title: `${s.project} → ${s.channelName}（${s.provenViews > 0 ? `实测引流 ${s.provenViews} · ` : ""}适配分 ${s.score}）`,
          // Deep-links to that channel's own how-to entry (renderMatrix's
          // howToGroup anchors one per channel), not just to /matrix — a
          // suggestion that drops you at the top of a 26-column table doesn't
          // tell you what to actually do next.
          href: `/matrix#${encodeURIComponent(channelAnchorId(s.channelId))}`,
          linkLabel: "怎么发 →"
        }))
      : [];
  return [...todoItems, ...suggestionItems];
}

function renderActionItem(item: ActionItem): string {
  const pri = item.priLabel ? `<span class="pri ${item.priClass}">${item.priLabel}</span>` : "";
  return (
    `<li>${pri}<span class="src">${esc(item.srcLabel)}</span>${esc(item.title)}` +
    `<a class="go" href="${item.href}">${item.linkLabel}</a></li>`
  );
}

function coverageNote(c?: MetricCoverage): string {
  if (!c) return '';
  const labels = { complete: '数据完整', partial: '部分数据', missing: '数据缺失', failed: '采集失败', stale: '采集已过期', unconfigured: '未配置' };
  return `<span class="src">${labels[c.status]} · 已记录 ${c.observedDays}/${c.expectedDays} 天 · ${esc(c.start)} 至 ${esc(c.end)}（UTC）</span>`;
}

function projectCard(p: ProjectSummary): string {
  const tags = projectTagsLabel(p.project);
  const referrerChip = p.topReferrers.length > 0 ? `<span class="chip">来源 ${esc(p.topReferrers[0].referrer)}</span>` : "";
  // Review item 1 (design doc §3): clones14d is human-only — a nonzero
  // machineClones14d is disclosed right next to it, never folded in.
  const machineNote = (p.machineClones14d ?? 0) > 0 ? `（另有 ${p.machineClones14d} 次机器 clone）` : "";
  return `<div class="card">
<h3><a href="/p/${encodeURIComponent(p.project)}">${esc(p.project)}</a></h3>
<p class="repo">${esc(p.repo)}${tags ? " · " + esc(tags) : ""}</p>
<div class="stat-row"><span class="big">${fmtNum(p.stars)}</span><span class="unit">stars</span><span class="delta">${p.starsDelta7d === null ? "—" : deltaArrow(p.starsDelta7d)} 快照内近 7 天</span></div>
${p.viewsSeries ? sparkBars(p.viewsSeries, { title: "每日 views，最近 14 个完整 UTC 日" }) : ""}
<div class="foot"><span class="chip">views 14d ${fmtNum(p.views14d)}</span><span class="chip">clones 14d ${fmtNum(p.clones14d)}${machineNote}</span><span class="chip">帖子 ${p.postCount}</span>${referrerChip}</div>
${quietCoverageNote(p.trafficCoverage)}${p.starsAsOf ? `<p class="sub">Star 快照：${esc(p.starsAsOf)}</p>` : ""}
</div>`;
}

// 「流量来自哪种地方」— the passive counterpart to the channel matrix. Answers
// a question the matrix structurally cannot: traffic arriving from places
// nobody posted to (search, AI answer engines, RSS, sites that scraped you).
//
// Empty rows are rendered, not filtered. "0 from AI answer engines" is the
// finding, and dropping empty rows would hide exactly the row this was built
// to show.
function surfacesSection(s: SurfaceBreakdown): string {
  const since = s.since ? `自 ${esc(s.since)} 起观测` : "尚无观测数据";
  return surfaceList(
    "流量来自哪种地方",
    `GitHub 引荐来源按性质归类（访问 / 独立访客，取 14 天滚动窗口的历史峰值）。${since}——更早的流量 GitHub 已不再提供，无法回溯。`,
    s,
    "未归类来源（新出现的地方，或有人在抓你——按名字看，不要当成一个\"其他\"合计）："
  );
}

// The site-side twin: where visitors to the SITES came from, out of Cloudflare
// Web Analytics' referrer host. This is the only place an AI answer engine's
// contribution can be measured — a JS beacon sees humans who click through, so
// the AI row here is the GEO scoreboard, and a 0 on it is the finding.
function siteSurfacesSection(s: SurfaceBreakdown | undefined): string {
  if (!s) return "";
  const since = s.since ? `自 ${esc(s.since)} 起观测` : "尚无观测数据——引荐采集还没跑过";
  return surfaceList(
    "网站访客来自哪种地方",
    `Cloudflare Web Analytics 的引荐来源，按性质归类（浏览 / 访问，最近 30 个完整 UTC 日合计）。${since}。只看得到带 Referer 点进来的人；无 JS 的 AI 爬虫抓取不在此列。Google AI 模式（udm=50）与 duckduckgo.com 上的 AI 聊天靠查询串区分，Referer 里没有，仍计入搜索引擎。`,
    s,
    "未归类来源（按名字看，不要当成一个\"其他\"合计）："
  );
}

function surfaceList(title: string, sub: string, s: SurfaceBreakdown, unknownIntro: string): string {
  // Ranked bars in the surface catalogue's own order (not sorted by size): the
  // rows are a fixed checklist of kinds of place, and an empty one staying in
  // its slot is how "nobody came from there" gets noticed.
  const rows: RankRow[] = s.surfaces.map(r => ({
    nameHtml: `<span title="${esc(r.note)}">${esc(r.name)}</span>`,
    value: r.views,
    valueText: r.views === 0 ? "—" : `${fmtInt(r.views)} / ${fmtInt(r.uniques)}`,
    dim: r.views === 0,
    extraHtml: r.hosts.length ? `<span class="src">${esc(r.hosts.slice(0, 4).join(" · "))}${r.hosts.length > 4 ? " …" : ""}</span>` : ""
  }));

  // Unclassified referrers are listed by name. An unknown host is either a new
  // surface worth adding or someone scraping the repo, and both only get
  // noticed if the name is on the page rather than folded into an "其他" total.
  const unknown = s.unclassified.length
    ? `<p class="sub" style="margin-top:10px">${unknownIntro}` +
      s.unclassified
        .slice(0, 10)
        .map(u => `${esc(u.referrer)} ${u.views}/${u.uniques}`)
        .join(" · ") +
      `</p>`
    : "";

  return `<section class="actions">
<h2>${icon("compass")}${esc(title)}</h2>
<p class="sub">${sub}</p>
${rankList(rows)}
${unknown}
</section>`;
}

// 网站访问量 — Cloudflare Web Analytics 的每日 pageload 汇总。
//
// 和上面「自有服务请求量」的区别：那个是 Worker 收到的 HTTP 请求数（一次访问
// 会打多个），这个是真实的页面加载次数，单位就是人看了几个页面，不需要换算。
//
// 一个条目对应一个 hostname，这是 Web Analytics 划分站点的方式 ——
// defiabell.github.io 一行同时包含博客和 /nightide/ 下的游戏。
function sitesSection(sites: SiteRow[]): string {
  const RANK_W = { valueWidth: 176 };
  if (sites.length === 0) {
    return `<section class="actions"><h2>${icon("globe")}网站访问量</h2>
<p class="sub">暂无数据。Cloudflare Web Analytics 采集尚未运行，或站点刚接入还没攒够一天。</p></section>`;
  }
  const row = (s: SiteRow): RankRow => {
    const cfg = siteFor(CONFIG.sites, s.site);
    // A zone-level entry names the zone, not the host under it; the host is
    // the more useful label there, and the zone name goes in the tooltip.
    const label = !cfg || isZoneSite(cfg) ? s.site : cfg.name;
    // Rendered even at 0 — "no AI referrals this week" is the reading, and a
    // chip that only appears once the number is positive hides it.
    const ai = s.aiPageviews7d === undefined || s.aiPageviews7d === null
      ? ""
      : `<span class="chip" title="来自 AI 答案引擎（ChatGPT、Perplexity、Claude、Gemini、Copilot……）的页面浏览，7 天">AI 引荐 ${s.aiPageviews7d}</span>`;
    const host = label === s.site ? "" : `<span class="src">${esc(s.site)}</span>`;
    return {
      nameHtml: `<a href="/s/${encodeURIComponent(s.site)}" title="${esc(cfg && isZoneSite(cfg) ? cfg.name : s.site)}">${esc(label)}</a>`,
      value: s.pageviews,
      valueText: `${fmtCount(s.pageviews)} 次浏览 / ${fmtCount(s.visitors)} 次访问`,
      dim: !s.pageviews,
      spark: s.series ? sparkBars(s.series, { title: "每日浏览，最近 14 个完整 UTC 日" }) : "",
      tagsHtml: host + ai,
      extraHtml: quietCoverageNote(s.coverage)
    };
  };
  const { busy, quiet } = splitQuiet(sites, s => s.pageviews, s => s.coverage);
  return `<section class="actions">
<h2>${icon("globe")}网站访问量<a class="more" href="/trends">看每日趋势 →</a></h2>
<p class="sub">最近 7 个完整 UTC 日，来自 Cloudflare Web Analytics；缺失日期不补作零，部分数据仅为已记录合计，未另外标注的行 7 天数据完整。「浏览」是页面加载次数，「访问」是会话数——都不是独立访客数。条形按浏览量，小图是最近 14 天逐日浏览。一行一个域名，defiabell.github.io 含博客与 /nightide/ 游戏。</p>
${busy.length ? rankList(busy.map(row), RANK_W) : ""}
${quiet.length ? `<details class="fold"${busy.length ? "" : " open"}><summary>另有 ${quiet.length} 个站点近 7 天没有浏览或暂无数据</summary>${rankList(quiet.map(row), RANK_W)}</details>` : ""}
</section>`;
}

// The coverage note, minus the rows where it says nothing: a fully recorded
// window. A list of forty "数据完整 · 已记录 7/7 天" lines buries the three rows
// that are actually partial or failed.
function quietCoverageNote(c?: MetricCoverage): string {
  return !c || c.status === "complete" ? "" : coverageNote(c);
}

// Splits a ranked list into rows with a reading and rows without one (zero or
// no data), so the second group can sit behind a disclosure instead of
// stretching the page. A row whose collection failed or went stale never goes
// behind it, whatever its number: that is a problem to see, not a quiet site.
function splitQuiet<T>(rows: T[], value: (row: T) => number | null, coverage: (row: T) => MetricCoverage | undefined): { busy: T[]; quiet: T[] } {
  const busy: T[] = [];
  const quiet: T[] = [];
  for (const r of rows) {
    const status = coverage(r)?.status;
    if ((value(r) ?? 0) > 0 || status === "failed" || status === "stale") busy.push(r);
    else quiet.push(r);
  }
  return { busy, quiet };
}

// Worker request counts. Separate from the surfaces section above because it
// answers a different question: surfaces say where people came FROM, this says
// which of our own things they actually hit.
//
// The unit is REQUESTS and the heading says so. One first-time load of the
// shotsync demo was measured at 14 requests (document + /api/list + manifest +
// favicon + 10 thumbnails), so a visit estimate is shown only for that one
// script, only with its measured divisor, and only hedged — for every other
// script the divisor is unknown and no estimate is offered at all.
const MEASURED_REQUESTS_PER_VISIT: Record<string, number> = { "shotsync-demo": 14 };

function workersSection(workers: WorkerTotal[]): string {
  const RANK_W = { valueWidth: 64 };
  if (workers.length === 0) {
    return `<section class="actions"><h2>${icon("server")}自有服务请求量</h2>
<p class="sub">暂无数据。Cloudflare 采集尚未运行或未配置（需要 CLOUDFLARE_ACCOUNT_ID 与 CLOUDFLARE_API_TOKEN）。</p></section>`;
  }
  const row = (w: WorkerTotal): RankRow => {
    const divisor = MEASURED_REQUESTS_PER_VISIT[w.script];
    const est = divisor && w.requests !== null && (!w.coverage || w.coverage.status === "complete")
      ? `<span class="src" title="按实测每次首屏访问 ${divisor} 个请求粗算；回访命中缓存会更少，点开大图会更多，且请求数不区分爬虫">约 ${Math.round(w.requests / divisor)} 次访问</span>`
      : "";
    const err = (w.errors ?? 0) > 0 ? `<span class="src">错误 ${w.errors}</span>` : "";
    return {
      nameHtml: esc(w.script),
      value: w.requests,
      valueText: fmtCount(w.requests),
      dim: !w.requests,
      spark: w.series ? sparkBars(w.series, { title: "每日请求数，最近 14 个完整 UTC 日" }) : "",
      tagsHtml: est + err,
      extraHtml: quietCoverageNote(w.coverage)
    };
  };
  const { busy, quiet } = splitQuiet(workers, w => w.requests, w => w.coverage);
  return `<section class="actions">
<h2>${icon("server")}自有服务请求量<a class="more" href="/trends">看每日趋势 →</a></h2>
<p class="sub">最近 7 个完整 UTC 日 Cloudflare Worker / Pages Functions 的<strong>请求数</strong>——不是访问数，一次首屏访问会打多个请求。只有实测过换算比的脚本才给访问估算。小图是最近 14 天逐日请求数。</p>
${busy.length ? rankList(busy.map(row), RANK_W) : ""}
${quiet.length ? `<details class="fold"${busy.length ? "" : " open"}><summary>另有 ${quiet.length} 个脚本近 7 天没有请求或暂无数据</summary>${rankList(quiet.map(row), RANK_W)}</details>` : ""}
</section>`;
}

// The overview's headline row: last 7 complete UTC days against the 7 before,
// with the 14 daily values as a sparkline (the earlier week in gray). Every
// tile links to /trends, where the same numbers are laid out day by day.
function overviewTiles(t: OverviewTrend | undefined): string {
  if (!t) return "";
  const half = Math.floor(t.dates.length / 2);
  const traffic = (iconName: string, label: string, series: DaySeries) =>
    statTile({
      icon: iconName,
      label,
      period: "近 7 天",
      value: sumOrNull(series.slice(half)),
      deltaPct: windowDeltaPct(series.slice(half), series.slice(0, half)),
      deltaNote: "较前 7 天",
      spark: series,
      sparkAccentFrom: half,
      href: "/trends?days=7"
    });
  return `<div class="tiles">${
    traffic("globe", "网站浏览", t.sitePageviews) +
    traffic("users", "网站访问", t.siteVisits) +
    traffic("eye", "仓库浏览", t.repoViews) +
    statTile({ icon: "star", label: "Star 总数", period: "全部仓库", value: t.stars, deltaAbs: t.starsDelta7d, deltaNote: "近 7 天", spark: t.starsGained, sparkAccentFrom: half, href: "/trends" }) +
    traffic("server", "服务请求", t.workerRequests)
  }</div>`;
}

export function renderOverview(o: Overview, authed: boolean): string {
  const actions = actionItems(o).map(renderActionItem).join("") || `<li>暂无待办建议</li>`;
  const cards = o.projects.map(projectCard).join("") || `<p class="sub">暂无项目</p>`;
  const body = `${navHeader("overview", authed)}
<main>
<h1>总览</h1>
${freshnessBar(o.sources)}
${overviewTiles(o.trend)}
<section class="actions">
<h2>${icon("bolt")}本周建议行动</h2>
<p class="sub">来自曝光体检与渠道矩阵，按优先级排序——做完一条，曲线会告诉你值不值。</p>
<ol class="todo">${actions}</ol>
</section>
<div class="grid">${cards}</div>
${sitesSection(o.sites)}
${siteSurfacesSection(o.siteSurfaces)}
${surfacesSection(o.surfaces)}
${workersSection(o.workers)}
</main>`;
  return page("beacon · 总览", body);
}

// ---- project detail --------------------------------------------------------

// Share of applicable checks that pass (n/a checks are out of the ratio).
function auditMeter(audit: CheckResult[]): string {
  const pass = audit.filter(a => a.status === "pass").length;
  const applicable = pass + audit.filter(a => a.status === "fail").length;
  if (applicable === 0) return "";
  return `<div class="meter" role="img" aria-label="${pass} / ${applicable} 项通过"><i style="width:${Math.round((pass / applicable) * 100)}%"></i></div>`;
}

function renderAuditItem(a: CheckResult & { checkedAt: string }): string {
  const cls = a.status === "pass" ? "ok" : a.status === "fail" ? "bad" : "na";
  const label = CHECK_LABELS[a.checkId] ?? a.checkId;
  // .chip is a bordered pill, so an empty one still renders — only emit it when there is detail.
  const chip = a.detail ? `<span class="chip">${esc(a.detail)}</span>` : "";
  return `<li class="${cls}">${esc(label)}${chip}</li>`;
}

function renderReferrersTable(rows: ReferrerRow[]): string {
  if (rows.length === 0) return `<p class="sub">暂无数据</p>`;
  const trs = rows
    .map(r => `<tr><td>${esc(r.referrer)}</td><td class="num">${r.count}</td><td class="num">${r.uniques}</td></tr>`)
    .join("");
  return `<div class="scroll"><table><tr><th>来源</th><th class="num">次数</th><th class="num">独立</th></tr>${trs}</table></div>`;
}

// 站点引荐 · the project's homepage host, by surface, with every AI arrival
// listed per day. Per-day rather than a total because at these volumes each
// row is a readable event ("3 from chatgpt.com on 10-27"), and because the
// brief for this feature is literally "AI referrals by site, by day".
function siteReferralsCard(r: ProjectSiteReferrals | null | undefined): string {
  if (r === undefined) return "";
  if (r === null) {
    return `<div class="card"><h2>站点引荐</h2><p class="sub">该项目没有被 Web Analytics 跟踪的站点，没有站点侧引荐数据。</p></div>`;
  }
  const ai = r.surfaces.surfaces.find(s => s.id === "ai");
  const rows = r.surfaces.surfaces
    .map(s => `<li${s.views === 0 ? ' class="dim"' : ""}><span class="proj" title="${esc(s.note)}">${esc(s.name)}</span>` +
      (s.hosts.length ? `<span class="src">${esc(s.hosts.slice(0, 4).join(" · "))}${s.hosts.length > 4 ? " …" : ""}</span>` : "") +
      `<span class="effect">${s.views === 0 ? "—" : `${s.views} / ${s.uniques}`}</span></li>`)
    .join("");
  const aiTable = r.aiDaily.length
    ? `<div class="scroll"><table><tr><th>日期</th><th>来源</th><th class="num">浏览</th><th class="num">访问</th></tr>` +
      r.aiDaily.map(d => `<tr><td>${esc(d.date)}</td><td>${esc(d.referrer)}</td><td class="num">${d.pageviews}</td><td class="num">${d.visits}</td></tr>`).join("") +
      `</table></div>`
    : `<p class="sub">${r.since ? `自 ${esc(r.since)} 起` : "采集尚未运行，"}没有来自 AI 答案引擎的访问。</p>`;
  const unknown = r.surfaces.unclassified.length
    ? `<p class="sub">未归类：${r.surfaces.unclassified.slice(0, 8).map(u => `${esc(u.referrer)} ${u.views}`).join(" · ")}</p>`
    : "";
  return `<div class="card">
<h2>站点引荐 · ${esc(r.host)}<a class="more" href="/s/${encodeURIComponent(r.host)}">逐日详情 →</a></h2>
<p class="sub">Cloudflare Web Analytics 引荐来源，最近 ${r.windowDays} 个完整 UTC 日（浏览 / 访问）。</p>
<ul class="plain">${rows}</ul>
${unknown}
<h3>AI 引荐 · 按天${ai && ai.views > 0 ? `（共 ${ai.views}）` : ""}</h3>
${aiTable}
</div>`;
}

// Shared by the project-detail post table (no 项目/发布 columns) and the
// standalone /posts page (both columns shown) — see renderPosts below.
function postsTable(rows: PostWithMetrics[], opts: { showProject: boolean; showDate: boolean }): string {
  if (rows.length === 0) return `<p class="sub">暂无帖子</p>`;
  const head =
    `<th>帖子</th>${opts.showProject ? "<th>项目</th>" : ""}<th>平台</th>` +
    `<th class="num">回复</th><th class="num">浏览</th><th class="num">赞/分</th>${opts.showDate ? "<th>发布</th>" : ""}`;
  const body = rows
    .map(r => {
      const title = esc(r.post.title || r.post.url);
      const platform = PLATFORM_LABELS[r.post.platform] ?? r.post.platform;
      // A stale row is reported as "no current figure" rather than as its last
      // known value — see PostWithMetrics.stale for why one exists at all. The
      // number is not thrown away: the cell's title attribute names the date it
      // came from, so "—" means "we could not reach the platform", not "we
      // never knew".
      const scoreLike = r.latest?.likes ?? r.latest?.score ?? null;
      const cell = (value: number | null | undefined): string =>
        r.stale && r.latest !== null
          ? `<td class="num stale" title="最后一次采集成功是 ${esc(r.latest.date)}，当时是 ${fmtNum(value)}">—</td>`
          : `<td class="num">${fmtNum(value)}</td>`;
      return (
        `<tr><td><a class="title" href="${esc(r.post.url)}" target="_blank" rel="noopener">${title}</a></td>` +
        `${opts.showProject ? `<td class="proj">${esc(r.post.project)}</td>` : ""}` +
        `<td><span class="platform">${esc(platform)}</span></td>` +
        `${cell(r.latest?.replies)}${cell(r.latest?.views)}${cell(scoreLike)}` +
        `${opts.showDate ? `<td>${r.post.publishedAt ? esc(fmtDate(r.post.publishedAt)) : "—"}</td>` : ""}</tr>`
      );
    })
    .join("");
  return `<div class="scroll"><table><tr>${head}</tr>${body}</table></div>`;
}

// The project's events as dated chart annotations — the point of drawing them
// is that a spike and the action that caused it line up on the same day.
// dayChart matches a marker to a column by date and ignores one whose date is
// not on the chart (older than the window): a marker clamped to the nearest
// edge would assert a link to a day it did not happen on.
function eventMarkers(events: EventImpact[] | undefined): ChartMarker[] {
  return (events ?? []).map(e => ({ date: e.event.date, label: e.event.title }));
}

// The notes under a chart that explain marks which are not data: the gray
// wash of an unrecorded day, and the event rule. Each appears only when the
// chart actually contains one.
function chartNotes(dates: string[], series: DaySeries[], markers: ChartMarker[] = []): string {
  const gaps = series.some(hasGaps) ? `<span class="key"></span>灰底 = 当天无记录（不是 0）` : "";
  const shown = new Set(dates);
  const events = markers.some(m => shown.has(m.date)) ? `<span class="key ev"></span>竖线 = 当天有发帖或完成的待办，悬停看标题` : "";
  return gaps || events ? `<p class="chart-note">${gaps}${events}</p>` : "";
}

export function renderProject(name: string, d: ProjectDetail, authed: boolean): string {
  const s = d.summary;
  const failCount = d.audit.filter(a => a.status === "fail").length;
  // One calendar for all three charts. buildProjectDetail supplies the last 90
  // complete UTC days; without it (older callers) fall back to whichever days
  // happen to be recorded.
  const dates = d.chartDates ?? [...new Set([...d.starSeries.map(r => r.date), ...d.repoSeries.map(r => r.date)])].sort();
  const starByDate = new Map(d.starSeries.map(r => [r.date, r.stars]));
  const repoByDate = new Map(d.repoSeries.map(r => [r.date, r]));
  const stars = dates.map(date => starByDate.get(date) ?? null);
  const views = dates.map(date => repoByDate.get(date)?.views ?? null);
  const uniqueViews = dates.map(date => repoByDate.get(date)?.uniqueViews ?? null);
  const clones = dates.map(date => repoByDate.get(date)?.clones ?? null);
  const uniqueClones = dates.map(date => repoByDate.get(date)?.uniqueClones ?? null);
  const markers = eventMarkers(d.events);
  const starChart = dayChart({ dates, values: stars, label: "star", kind: "line", height: 150, markers });
  const viewsChart = dayChart({ dates, values: views, label: "views", extra: [{ label: "独立访客", values: uniqueViews }], height: 110, markers });
  const clonesChart = dayChart({ dates, values: clones, label: "clones", extra: [{ label: "独立 clone", values: uniqueClones }], height: 110, markers });
  const header = `<header>${LOGO}<nav><a href="/">← 返回总览</a>${authLink(authed)}</nav></header>`;
  // Review item 1: same human/machine disclosure as the overview card (see
  // projectCard) — the clone curve below stays raw/unfiltered (design doc §3
  // never touches repo_daily itself), this note just labels what the "clones
  // · 14d" figure right above it actually counts.
  const machineCloneNote = (s.machineClones14d ?? 0) > 0 ? `<p class="sub">另有 ${s.machineClones14d} 次机器 clone</p>` : "";

  const body = `${header}
<main>
<p class="crumb">总览 / 项目</p>
<h1>${esc(name)}</h1>
<p class="meta"><a href="https://github.com/${esc(s.repo)}" target="_blank" rel="noopener">github.com/${esc(s.repo)}</a> · ${esc(projectTagsLabel(name))}</p>
<div class="cols">
<div>
<div class="card">
<h2>${icon("star")}Star 增长</h2>
<p class="sub">累计 star 数，每日快照；曲线为最近 90 个完整 UTC 日，悬停看当天数字。</p>
<div class="hero"><div><div class="n">${fmtNum(s.stars)}</div><div class="l">stars</div></div><div><div class="delta">${s.starsDelta7d === null ? "—" : deltaArrow(s.starsDelta7d)}</div><div class="l">快照内近 7 天</div></div></div>
${s.starsAsOf ? `<p class="sub">Star 快照：${esc(s.starsAsOf)}</p>` : ""}
${starChart ? starChart + chartNotes(dates, [stars], markers) : `<p class="sub">暂无数据</p>`}
</div>
<div class="card">
<h2>${icon("eye")}仓库流量 · 最近 90 个完整 UTC 日</h2>
<p class="sub">GitHub traffic；大数字为最近 14 个完整 UTC 日合计，柱状图一天一根，悬停看当天数字。缺失日期不视为零。</p>
${coverageNote(s.trafficCoverage)}
<div class="two">
<div><div class="hero"><div><div class="n">${fmtNum(s.views14d)}</div><div class="l">views · 14d</div></div></div>${viewsChart}</div>
<div><div class="hero"><div><div class="n">${fmtNum(s.clones14d)}</div><div class="l">clones · 14d</div></div></div>${machineCloneNote}${clonesChart}</div>
</div>
${chartNotes(dates, [views, clones], markers)}
</div>
<div class="card">
<h2>${icon("posts")}帖子表现</h2>
${postsTable(d.posts, { showProject: false, showDate: false })}
</div>
</div>
<div>
<div class="card">
<h2>${icon("compass")}流量来源</h2>
<p class="sub">referrers · 最新快照</p>
${renderReferrersTable(d.referrers)}
</div>
${siteReferralsCard(d.siteReferrals)}
<div class="card">
<h2>${icon("todos")}曝光体检</h2>
<p class="sub">${d.audit.length} 项检查 · ${failCount} 项待修</p>
${auditMeter(d.audit)}
<ul class="audit">${d.audit.map(renderAuditItem).join("") || `<li class="na">暂无体检数据</li>`}</ul>
</div>
</div>
</div>
</main>`;
  return page(`beacon · ${name}`, body);
}

// ---- matrix ----------------------------------------------------------------

const LANG_LABELS: Record<string, string> = { zh: "中", en: "英" };

// Four genuinely different pieces of work (src/channels.ts's ChannelKind), each
// with its own intro so a reader who lands on a scored cell learns what the
// action *is* before reading the per-channel specifics. Grouped and ordered
// roughly fastest-payoff-first rather than alphabetically.
const KIND_LABELS: Record<ChannelKind, string> = {
  post: "发帖",
  "list-pr": "提 PR 收录",
  pitch: "自荐",
  listing: "登记条目"
};

const KIND_ORDER: ChannelKind[] = ["post", "list-pr", "pitch", "listing"];

const KIND_INTROS: Record<ChannelKind, string> = {
  post: "自己开一个帖子。标题和首图决定成败，发完当天要守着回帖维持热度。见效最快，也最容易一次把机会用光。",
  "list-pr": "不是发帖，是去别人的 awesome 仓库 fork、按既有格式加一行、提 PR。不会有流量尖峰，但会被搜索长期抓到。",
  pitch: "向别人的栏目自荐，收不收由编辑决定。一次十分钟，命中率不高，适合长期反复投。",
  listing: "在平台上建一个产品／作品页面长期挂着，靠平台自身的搜索和分类带人。一次性投入，长尾回报。"
};

// The channel's own header cell: the name is a real link out (the whole point —
// a channel you can't reach is a channel you won't use), and `title` carries the
// full how-to for hover. Hover alone isn't enough (it doesn't exist on touch),
// hence the always-visible guide section below; this is the convenience path.
function matrixHeadCell(c: MatrixChannel): string {
  const kind = KIND_LABELS[c.kind] ?? c.kind;
  const lang = LANG_LABELS[c.lang] ?? c.lang;
  return (
    `<th title="${esc(c.howTo)}">` +
    `<a class="ch-name" href="${esc(c.url)}" target="_blank" rel="noopener">${esc(c.name)}</a>` +
    `<span class="lang">${esc(kind)} · ${esc(lang)}</span></th>`
  );
}

// The always-visible half of the how-to: every channel, grouped by what kind of
// action it needs. Each <li> carries `id="ch-<channelId>"` so the overview's
// suggestion rows (actionItems below) can deep-link straight to the instructions
// for the exact channel they're recommending, instead of dropping the reader at
// the top of a 26-column table.
function howToGroup(kind: ChannelKind, channels: MatrixChannel[]): string {
  const items = channels
    .map(
      c =>
        `<li id="${esc(channelAnchorId(c.id))}">` +
        `<a href="${esc(c.url)}" target="_blank" rel="noopener">${esc(c.name)}</a>` +
        `<span class="lang-inline">${esc(LANG_LABELS[c.lang] ?? c.lang)}</span>` +
        `<p>${esc(c.howTo)}</p></li>`
    )
    .join("");
  return (
    `<div class="howto-group"><h3>${esc(KIND_LABELS[kind] ?? kind)} · ${channels.length} 个渠道</h3>` +
    `<p class="sub">${esc(KIND_INTROS[kind] ?? "")}</p><ul class="ch-list">${items}</ul></div>`
  );
}

function howToSection(channels: MatrixChannel[]): string {
  // Any kind with no channels renders nothing; an unknown kind (a channel added
  // with a kind outside KIND_ORDER) would otherwise vanish silently, so the
  // leftovers get their own trailing group rather than being dropped.
  const known = KIND_ORDER.filter(k => channels.some(c => c.kind === k));
  const unknown = [...new Set(channels.map(c => c.kind).filter(k => !KIND_ORDER.includes(k)))];
  const groups = [...known, ...unknown]
    .map(kind => howToGroup(kind, channels.filter(c => c.kind === kind)))
    .join("");
  return `<section class="howto"><h2>怎么发</h2>
<p class="sub">同样是「该做」，四类渠道的操作完全不同——先认清你要做的是哪一类，再看具体那一条。</p>
${groups}</section>`;
}

export function renderMatrix(m: MatrixData, authed: boolean): string {
  const covByKey = new Map(m.coverage.map(c => [`${c.project}:${c.channelId}`, c]));
  const sugByKey = new Map(m.suggestions.map(s => [`${s.project}:${s.channelId}`, s.score]));

  const headCells = m.channels.map(matrixHeadCell).join("");

  const rows = m.projects
    .map(projectName => {
      const cells = m.channels
        .map(c => {
          const cov = covByKey.get(`${projectName}:${c.id}`);
          const score = sugByKey.get(`${projectName}:${c.id}`);
          return authed ? matrixFormCell(projectName, c, cov, score) : matrixStaticCell(cov, score);
        })
        .join("");
      return `<tr><th>${esc(projectName)}</th>${cells}</tr>`;
    })
    .join("");

  const body = `${navHeader("matrix", authed)}
<main>
<h1>渠道覆盖矩阵</h1>
<p class="lead">项目 × 渠道。数字气泡 = 未覆盖且适配的建议（值为标签适配分）。点渠道名去该渠道，下方「怎么发」给每个渠道的具体做法。已发格子里的<strong>「引流 X/Y」</strong>是来自该渠道见刊域名的 GitHub 引荐访问/独立访客，按 referrer 归因，可信；下面那行「浏览 · star」是发帖前后 7 天窗口的变化，会把邻近渠道的流量一并算进来，只作参考。</p>
<div class="legend"><span class="posted">✓ 已发</span><span class="planned">◷ 计划中</span><span><span class="sug">3</span> 建议（适配分）</span><span class="na">— 不适配</span></div>
<div class="scroll"><table class="matrix-table"><thead><tr><th></th>${headCells}</tr></thead><tbody>${rows}</tbody></table></div>
<p class="hint">建议分 = 项目标签与渠道标签交集数，只衡量话题对不对口，<strong>不衡量成本和触达</strong>——分低但十分钟就能做完的渠道（比如周刊自荐），常常比分高的重头发布更值得先做。已覆盖／不适配的组合不再出现在总览的建议行动里。</p>
${howToSection(m.channels)}
</main>`;
  return page("beacon · 渠道矩阵", body);
}

// A posted cell's attached effect (design doc §5 / review item 2): buildMatrix
// already pays ~10 extra D1 queries to compute coverage[].effect, but nothing
// consumed it — this cell rendered a bare ✓ regardless. Reuses .win-note (the
// impact page's own class, src/ui/layout.ts) for the exact same honesty rule:
// `effect.status === "collecting"` is the only state whose numbers (the
// after-window's own totals) are still incomplete — "insufficient-history"
// only ever describes a short *before* window, which this effect doesn't
// carry, so it needs no caveat here.
function effectSummary(effect: MatrixEffect | undefined): string {
  if (!effect) return "";
  const note = effect.status === "collecting" ? `<span class="win-note"> 统计中 ${effect.days}/7 天</span>` : "";
  return `<div class="cell-effect">浏览 ${effect.views} · star ${deltaArrow(effect.starsDelta)}${note}</div>`;
}

// The referral line, which is the *attributed* number and therefore outranks
// effectSummary above. Three distinct states, deliberately never collapsed:
//
//   undefined  -> the channel publishes somewhere referrers can't see (微博/
//                 公众号, email) or under a host too generic to attribute. We
//                 know nothing, and saying "0" would be a lie.
//   views === 0 -> we can see this channel's host and it sent nobody. A real,
//                 much stronger finding than "unknown".
//   views > 0   -> what it actually sent.
function referredSummary(referred: ReferredTraffic | undefined): string {
  if (!referred) {
    return `<div class="cell-referred unmeasured" title="该渠道在站外发布（微博/公众号/邮件）或域名过于笼统，referrer 无法归因——这不等于没有效果">referrer 不可测</div>`;
  }
  if (referred.views === 0) {
    // "We were not watching" and "nobody came" look identical in the data and
    // must not read identically on the page.
    if (referred.predatesCoverage) {
      return `<div class="cell-referred unmeasured" title="该帖早于 beacon 对这个仓库的首份 referrer 快照；GitHub 只提供 14 天滚动窗口，更早的流量已经滚出去了，无法回溯">记录开始前</div>`;
    }
    return `<div class="cell-referred zero" title="该渠道的见刊域名可观测，且发帖时 beacon 已在记录，但至今没有从它来的访问">引流 0</div>`;
  }
  const shared = referred.sharedHost
    ? `<span class="win-note"> 同域共享</span>`
    : "";
  const seen = referred.lastSeen ? ` · 截至 ${esc(referred.lastSeen)}` : "";
  return `<div class="cell-referred" title="来自该渠道见刊域名的 GitHub 引荐流量（14 天滚动窗口峰值${referred.sharedHost ? "；与同域其他渠道无法区分" : ""}）${seen}">引流 ${referred.views}/${referred.uniques}${shared}</div>`;
}

// A window-based effect standing next to a referral line that reads zero is the
// signature of misattribution: the ±7-day window swallowed a neighbouring
// channel's wave. Say so on the cell instead of letting the number pass as this
// channel's work.
function cellMetrics(cov: MatrixCoverageRow | undefined): string {
  if (!cov) return "";
  // Only a zero we actually observed contradicts a positive window figure; a
  // zero that just means "not watching yet" contradicts nothing.
  const misattributed =
    cov.referred !== undefined &&
    cov.referred.views === 0 &&
    !cov.referred.predatesCoverage &&
    (cov.effect?.views ?? 0) > 0;
  const warn = misattributed
    ? `<div class="cell-warn" title="窗口法把附近其他渠道的流量算了进来，以「引流」为准">↑ 疑为他渠道流量</div>`
    : "";
  return referredSummary(cov.referred) + effectSummary(cov.effect) + warn;
}

// Read-only cell — exactly today's markup, used for anonymous visitors.
function matrixStaticCell(cov: MatrixCoverageRow | undefined, score: number | undefined): string {
  if (cov?.status === "posted") return `<td class="posted" title="已发布">✓${cellMetrics(cov)}</td>`;
  if (cov?.status === "planned") return `<td class="planned" title="计划中">◷</td>`;
  if (cov?.status === "na") return `<td class="na">—</td>`;
  return score ? `<td><span class="sug">${score}</span></td>` : `<td class="na">—</td>`;
}

const CHANNEL_STATUS_OPTIONS: { value: "posted" | "planned" | "na"; label: string }[] = [
  { value: "posted", label: "✓ 已发" },
  { value: "planned", label: "◷ 计划中" },
  { value: "na", label: "— 不适配" }
];

// The <select>'s <option>s for one cell. When there's no coverage row yet, a
// disabled placeholder option is prepended (carrying the suggestion score, if
// any) so submitting without an explicit choice fails validation instead of
// silently writing a status the owner never picked — src/api/ui.ts's
// handleUiChannel rejects an empty `status` with 400.
function matrixCellOptions(status: string | undefined, score: number | undefined): string {
  const placeholder = status ? "" : `<option value="" selected disabled>${score ? `建议 ${score}` : "—"}</option>`;
  const real = CHANNEL_STATUS_OPTIONS.map(
    o => `<option value="${o.value}"${status === o.value ? " selected" : ""}>${o.label}</option>`
  ).join("");
  return placeholder + real;
}

// Authenticated cell: a small form (project/channelId/returnTo hidden, a status
// <select>, and a tiny submit button) posting to /ui/channel. `project`/`c.id`/
// `c.name` are all developer-configured (src/config.ts, src/channels.ts), not
// user input, but esc() is applied uniformly per the project's XSS discipline.
function matrixFormCell(
  projectName: string,
  c: { id: string; name: string },
  cov: MatrixCoverageRow | undefined,
  score: number | undefined
): string {
  return (
    `<td><form method="post" action="/ui/channel" class="blend">` +
    `<input type="hidden" name="project" value="${esc(projectName)}">` +
    `<input type="hidden" name="channelId" value="${esc(c.id)}">` +
    `<input type="hidden" name="returnTo" value="/matrix">` +
    `<select name="status" class="cell-select" aria-label="${esc(projectName)} × ${esc(c.name)}">${matrixCellOptions(cov?.status, score)}</select>` +
    `<button type="submit" class="cell-go" aria-label="保存">✓</button>` +
    `</form>${cov?.status === "posted" ? cellMetrics(cov) : ""}</td>`
  );
}

// ---- todos -------------------------------------------------------------------

// The title says what to do; the detail under it says what the check found on
// its latest run (which URL, which length, which status), so the todo can be
// acted on without opening the project or site page first.
function todoTitleHtml(t: Todo, cls?: string): string {
  const detail = t.detail ? `<span class="todo-detail">${esc(t.detail)}</span>` : "";
  return `<span${cls ? ` class="${cls}"` : ""}>${esc(t.title)}${detail}</span>`;
}

function renderOpenTodoItem(t: Todo, authed: boolean): string {
  const checkbox = authed
    ? `<input type="checkbox" name="done" value="1" aria-label="标记为已完成">`
    : `<input type="checkbox" disabled>`;
  const rowInner =
    `${checkbox}<span class="pri p${t.priority}">P${t.priority}</span>` +
    `<span class="proj">${esc(t.project)}</span>${todoTitleHtml(t)}<span class="src">${esc(sourceLabel(t.source))}</span>`;
  if (!authed) return `<li>${rowInner}</li>`;
  return (
    `<li><form method="post" action="/ui/todo" class="blend">` +
    `<input type="hidden" name="id" value="${esc(String(t.id))}">` +
    `<input type="hidden" name="returnTo" value="/todos">` +
    `${rowInner}<button type="submit" class="go">保存</button></form></li>`
  );
}

function renderDoneTodoItem(t: Todo, authed: boolean, returnTo: string): string {
  const checkbox = authed
    ? `<input type="checkbox" name="done" value="1" checked aria-label="标记为进行中">`
    : `<input type="checkbox" checked disabled>`;
  const rowInner =
    `${checkbox}<span class="pri p${t.priority}">P${t.priority}</span>` +
    `<span class="proj">${esc(t.project)}</span>${todoTitleHtml(t, "title")}` +
    `<span class="effect">${t.doneAt ? esc(fmtDateTime(t.doneAt)) : "—"}</span>`;
  if (!authed) return `<li class="done">${rowInner}</li>`;
  return (
    `<li class="done"><form method="post" action="/ui/todo" class="blend">` +
    `<input type="hidden" name="id" value="${esc(String(t.id))}">` +
    `<input type="hidden" name="returnTo" value="${esc(returnTo)}">` +
    `${rowInner}<button type="submit" class="go">保存</button></form></li>`
  );
}

// Open todos are sorted priority-ascending (P1 first) — this is the
// "priority-grouped" ordering; each item still carries its own P1/P2/P3 chip
// rather than being split under separate headings, matching
// design/pages/todos.html (a single flat list, sorted, no per-tier divider).
//
// `filter`: undefined (the default, reached via plain `/todos`) shows both
// sections, unchanged from before this feature. `"done"` (reached via
// `/todos?status=done`, src/index.ts) hides the open section — this is what
// makes the previously-decorative filter pills into working links; there's no
// symmetric `?status=open` because the default view already leads with open
// items, so "进行中" just links back to plain `/todos`.
export function renderTodos(todos: Todo[], authed: boolean, filter?: "done"): string {
  const open = todos.filter(t => t.status === "open").sort((a, b) => a.priority - b.priority);
  const done = todos.filter(t => t.status === "done");
  const showOpen = filter !== "done";
  const returnTo = filter === "done" ? "/todos?status=done" : "/todos";

  const filterLink = (label: string, count: number, key?: "done") => {
    const active = key === filter || (!key && !filter);
    const href = key ? `/todos?status=${key}` : "/todos";
    return `<a class="filter${active ? " on" : ""}" href="${href}">${esc(label)} ${count}</a>`;
  };

  const body = `${navHeader("todos", authed)}
<main>
<h1>待办</h1>
<p class="lead">体检 fail 项与矩阵建议自动生成；完成后与流量曲线叠加，看行动带来的变化。</p>
<div class="filters">${filterLink("进行中", open.length)}${filterLink("已完成", done.length, "done")}</div>
${showOpen
    ? `<p class="sec-cap">进行中</p>
<section><ul class="plain">${open.map(t => renderOpenTodoItem(t, authed)).join("") || `<li>暂无进行中待办</li>`}</ul></section>`
    : ""}
<p class="sec-cap">已完成</p>
<section><ul class="plain">${done.map(t => renderDoneTodoItem(t, authed, returnTo)).join("") || `<li>暂无已完成待办</li>`}</ul></section>
</main>`;
  return page("beacon · 待办", body);
}

// ---- posts -------------------------------------------------------------------

// <details>/<summary> gives the "＋ 登记帖子" affordance from
// design/pages/posts.html a native, JS-free collapsible panel — clicking the
// summary toggles the form via the browser's built-in disclosure behavior, no
// scripting involved. Reuses .card for visual consistency with the rest of
// the dashboard's boxed sections.
function addPostForm(): string {
  const projectOptions = CONFIG.projects.map(p => `<option value="${esc(p.name)}">${esc(p.name)}</option>`).join("");
  return `<details class="card add-post">
<summary>＋ 登记帖子</summary>
<form method="post" action="/ui/post" class="card-form">
<input type="hidden" name="returnTo" value="/posts">
<label for="post-url">URL</label>
<input id="post-url" type="url" name="url" required placeholder="https://www.v2ex.com/t/...">
<label for="post-project">项目</label>
<select id="post-project" name="project" required>${projectOptions}</select>
<label for="post-title">标题（可选）</label>
<input id="post-title" type="text" name="title">
<label for="post-publishedAt">发布时间（可选，ISO，如 2026-08-01T09:00:00Z）</label>
<input id="post-publishedAt" type="text" name="publishedAt" placeholder="2026-08-01T09:00:00Z">
<button type="submit" class="primary">登记</button>
</form>
</details>`;
}

export function renderPosts(rows: PostWithMetrics[], authed: boolean): string {
  const body = `${navHeader("posts", authed)}
<main>
<h1>帖子榜单</h1>
<p class="lead"><span class="live"><span class="dot"></span>历史快照每日落库</span></p>
${authed ? addPostForm() : ""}
${postsTable(rows, { showProject: true, showDate: true })}
</main>`;
  return page("beacon · 帖子", body);
}

// ---- login -------------------------------------------------------------------

// GET/POST /login (src/api/session.ts). A single password field — no JS, no
// fetch: correct token -> 303 + Set-Cookie (session.ts); wrong token ->
// session.ts re-renders this exact page with error=true at HTTP 401.
export function renderLogin(error: boolean): string {
  const body = `<header>${LOGO}</header>
<main>
<h1>登录</h1>
<p class="lead">输入管理员令牌以启用编辑功能。</p>
${error ? `<p class="error-text">令牌错误，请重试。</p>` : ""}
<form method="post" action="/login" class="card card-form">
<label for="admin-token">管理员令牌</label>
<input id="admin-token" type="password" name="token" autofocus required>
<button type="submit" class="primary">登录</button>
</form>
</main>`;
  return page("beacon · 登录", body);
}

// ---- impact ----------------------------------------------------------------

const EVENT_KIND_LABELS: Record<string, string> = { post: "发帖", todo: "待办" };

// A window's numbers are only ever a *conclusion* when its 7 days are all
// reported. GitHub's traffic feed ends at "yesterday" and beacon's 01:00 UTC
// cron usually sees one day less than that, so a freshly-published post has an
// after-window that is genuinely incomplete — and showing its partial sum as a
// bare number reads as "this did nothing", which is the single most damaging
// thing this page could say. Hence the caveat travels inside the row, next to
// the very numbers it qualifies, rather than living in a page-level footnote.
//
// `note` is caller-supplied text (rather than a boolean) because the two
// windows need different wording for the same underlying fact (review items
// 4/5): an incomplete *after* window is temporary ("统计中" — more days will
// land), but a short *before* window is permanent — that history predates
// collection and will never grow — so reusing "统计中" there would promise
// data that's never coming. Empty string renders no caveat at all.
function windowCell(label: string, w: ImpactWindow, note: string): string {
  const noteHtml = note ? `<span class="win-note">${esc(note)}</span>` : "";
  return (
    `<div class="win"><div class="win-h">${esc(label)}${noteHtml}</div>` +
    // "人类" (review item 6): this figure is classifyDay-filtered (human-only),
    // unlike the raw/unfiltered clone curve on the project detail page — the
    // label is what stops a reader from conflating the two measures.
    `<div class="win-n"><span>浏览 ${w.views}</span><span>人类 clone ${w.humanClones}</span>` +
    `<span>star ${deltaArrow(w.starsDelta)}</span></div></div>`
  );
}

function impactRow(i: EventImpact): string {
  const e = i.event;
  const kind = EVENT_KIND_LABELS[e.kind] ?? e.kind;
  // Only a "complete" row earns the confident styling; the other two states
  // stay visually distinct so a glance can't mistake a provisional number for
  // a settled one.
  const cls = i.status === "complete" ? "ok" : i.status === "collecting" ? "pending" : "partial";
  const title = e.url
    ? `<a href="${esc(e.url)}" target="_blank" rel="noopener">${esc(e.title)}</a>`
    : esc(e.title);
  const platform = e.platform ? `<span class="platform">${esc(PLATFORM_LABELS[e.platform] ?? e.platform)}</span>` : "";
  // Review item 4: gated on each window's own day count, not on the row's
  // overall `status` — `status` resolves to "collecting" whenever the *after*
  // window is short (design doc §4's "after wins" priority), which used to
  // leave a short *before* window with no caveat at all whenever both windows
  // were short, silently rendering a partial sum as a settled number.
  //
  // Review item 5: the before-window's own wording ("历史仅 N 天") states the
  // day count without implying more will arrive — unlike the after-window's
  // "统计中", that history predates collection and never grows.
  const beforeNote = i.before.days < 7 ? `历史仅 ${i.before.days} 天` : "";
  const afterNote = i.status === "collecting" ? `统计中 · 已有 ${i.after.days}/7 天` : "";
  return (
    `<li><div class="ev-head"><span class="ev-date">${esc(e.date)}</span>` +
    `<span class="src">${esc(kind)}</span>${platform}` +
    `<a class="proj" href="${todoHref(e.project)}">${esc(e.project)}</a>` +
    `<span class="ev-title ${cls}">${title}</span></div>` +
    attributionLine(i.attribution) +
    `<div class="ev-wins">${windowCell("之前 7 天", i.before, beforeNote)}` +
    `<span class="ev-arrow">→</span>` +
    `${windowCell("之后 7 天", i.after, afterNote)}</div></li>`
  );
}

// The referrer-backed verdict, rendered above the two windows so it is read
// before the numbers rather than as a footnote to them. Without it the windows
// read as a causal claim the data does not support — see AttributionVerdict in
// src/impact/attribute.ts for the case that forced this.
function attributionLine(a: EventAttribution | undefined): string {
  if (!a) return "";
  const name = a.channelName ? esc(a.channelName) : "";
  const shared = a.sharedHost ? "（该 host 由多个渠道共用，数字属于 host 而非单个渠道）" : "";
  let text: string;
  switch (a.verdict) {
    case "referred":
      text = `${name} 实测引流 ${a.views} 次访问 · ${a.uniques} 人${shared}`;
      break;
    case "no-referral":
      text = `${name} 一个访问都没送来——下面的变化属于同期的别的事${shared}`;
      break;
    case "unobservable":
      text = name ? `${name} 不产生可识别的 referrer，无法归因` : "未能识别发布渠道，无法归因";
      break;
    case "predates-coverage":
      text = `发布于 beacon 开始记录之前，referrer 已过期，无法归因`;
      break;
    case "not-a-channel":
      text = "仓库改进，不是分发动作；下面只是同期变化";
      break;
  }
  return `<div class="ev-attr attr-${a.verdict}">${text}</div>`;
}

export function renderImpact(impacts: EventImpact[], authed: boolean): string {
  const rows = impacts.map(impactRow).join("");
  const body = `${navHeader("impact", authed)}
<main>
<h1>效果归因</h1>
<p class="lead">每一次发帖、每一条做完的待办，对照它前后 7 天的真实数字。<strong>窗口只能证明同时发生，不能证明因果</strong>——同一周里的几件事会各自领走同一波涨幅，所以每行先给出 referrer 实测的归因结论：只有标着「实测引流」的行，后面的涨幅才真的属于它。窗口未采满的行会标注「统计中」——那不是结论，别当成没效果。</p>
${rows ? `<ol class="impact">${rows}</ol>` : `<p class="sub">暂无事件。登记一篇帖子或做完一条待办，这里就会出现它的效果。</p>`}
</main>`;
  return page("beacon · 效果归因", body);
}

// ---- trends ----------------------------------------------------------------

const SMALL_MULTIPLES_LIMIT = 8;

function rangeFilter(active: number): string {
  return `<div class="filters">${TREND_WINDOWS.map(
    d => `<a class="filter${d === active ? " on" : ""}" href="/trends?days=${d}">近 ${d} 天</a>`
  ).join("")}</div>`;
}

// One mini chart per entity, busiest first. Each has its own vertical scale —
// the question a small multiple answers is "what is this one's shape", and a
// shared scale would flatten every site but the largest into the baseline. The
// total printed beside each name is what makes them comparable.
function smallMultiples(groups: (TrendGroup & { extra?: { label: string; values: DaySeries }[] })[], dates: string[], label: string, unit: string): string {
  const active = groups.filter(g => (g.total ?? 0) > 0);
  if (active.length === 0) return "";
  const shown = active.slice(0, SMALL_MULTIPLES_LIMIT);
  const overflow = active.slice(SMALL_MULTIPLES_LIMIT);
  const idle = groups.length - active.length;
  const charts = shown
    .map(g => {
      const name = g.href
        ? `<a class="name" href="${esc(g.href)}" title="${esc(g.key)}">${esc(g.label)}</a>`
        : `<span class="name" title="${esc(g.key)}">${esc(g.label)}</span>`;
      return (
        `<div class="sm"><div class="sm-h">${name}<b>${fmtCount(g.total)}</b></div>` +
        dayChart({ dates, values: g.values, label, extra: g.extra, mini: true, ariaLabel: `${g.label} ${label}，按天` }) +
        `</div>`
      );
    })
    .join("");
  const rest =
    overflow.length || idle
      ? `<p class="rest">${overflow.length ? `其余：${overflow.map(g => `${esc(g.label)} ${fmtCount(g.total)}`).join(" · ")}。` : ""}` +
        `${idle ? `另有 ${idle} 个本期${esc(unit)}为 0 或无记录。` : ""}</p>`
      : "";
  return `<div class="multi">${charts}</div><p class="chart-note">各小图纵轴独立，只看各自的起伏；互相比较看名字右侧的合计。</p>${rest}`;
}

function trendTiles(t: TrendsData): string {
  const period = `近 ${t.days} 天`;
  const note = `较前 ${t.days} 天`;
  const tile = (iconName: string, label: string, m: { values: DaySeries; previous: DaySeries }) =>
    statTile({ icon: iconName, label, period, value: sumOrNull(m.values), deltaPct: windowDeltaPct(m.values, m.previous), deltaNote: note });
  return `<div class="tiles">${
    tile("globe", "网站浏览", t.site.pageviews) +
    tile("users", "网站访问", t.site.visits) +
    tile("eye", "仓库浏览", t.repo.views) +
    tile("clone", "人类 clone", t.repo.clones) +
    statTile({ icon: "star", label: "Star 总数", period: "全部仓库", value: t.stars.latest, deltaAbs: t.stars.gained, deltaNote: period }) +
    tile("server", "服务请求", t.workers.requests)
  }</div>`;
}

function chartOrEmpty(chart: string, empty: string): string {
  return chart || `<p class="sub">${empty}</p>`;
}

// The table twin of every chart on the page: one row per day, newest first.
// Nothing here is reachable only by hovering a bar.
function dailyTable(t: TrendsData): string {
  const cell = (v: number | null) => (v === null ? `<td class="num none">—</td>` : `<td class="num">${fmtInt(v)}</td>`);
  const rows = t.dates
    .map((date, i) => {
      // Day-over-day star change, against the nearest earlier day that has a
      // snapshot (a missed collection day must not read as a jump or a zero).
      const stars = t.stars.total[i];
      let prev: number | null = null;
      for (let j = i - 1; j >= 0 && prev === null; j--) prev = t.stars.total[j];
      const gained = stars !== null && prev !== null && stars !== prev ? stars - prev : null;
      const starCell =
        stars === null
          ? `<td class="num none">—</td>`
          : `<td class="num">${fmtInt(stars)}${gained !== null ? `<span class="d-up">${gained > 0 ? "+" : "−"}${Math.abs(gained)}</span>` : ""}</td>`;
      return (
        `<tr><td>${esc(fmtDay(date))}</td>${cell(t.site.pageviews.values[i])}${cell(t.site.visits.values[i])}` +
        `${cell(t.repo.views.values[i])}${cell(t.repo.clones.values[i])}${starCell}${cell(t.workers.requests.values[i])}</tr>`
      );
    })
    .reverse()
    .join("");
  return `<details class="card tbl"${t.days <= 30 ? " open" : ""}>
<summary><h2 style="display:inline-flex">${icon("table")}逐日明细 · ${t.days} 天</h2></summary>
<p class="sub">和上面图表同一份数据，一天一行，最新在上。「—」是当天无记录，不是 0。</p>
<div class="scroll"><table class="daily"><tr><th>日期（UTC）</th><th class="num">网站浏览</th><th class="num">网站访问</th><th class="num">仓库浏览</th><th class="num">人类 clone</th><th class="num">Star 总数</th><th class="num">服务请求</th></tr>${rows}</table></div>
</details>`;
}

export function renderTrends(t: TrendsData, authed: boolean): string {
  const { dates } = t;
  const siteChart = dayChart({ dates, values: t.site.pageviews.values, label: "浏览", extra: [{ label: "访问", values: t.site.visits.values }], height: 200 });
  const repoChart = dayChart({
    dates,
    values: t.repo.views.values,
    label: "views",
    extra: [
      { label: "独立访客", values: t.repo.uniques },
      { label: "人类 clone", values: t.repo.clones.values }
    ],
    height: 180
  });
  const starChart = dayChart({ dates, values: t.stars.total, label: "star 总数", kind: "line", height: 180 });
  const workerChart = dayChart({ dates, values: t.workers.requests.values, label: "请求", extra: [{ label: "错误", values: t.workers.errors }], height: 180 });

  // Only repos that have stars: a column of ten "0" rows says nothing the
  // line above it has not already said.
  const starRows: RankRow[] = t.stars.byRepo
    .filter(r => (r.latest ?? 0) > 0)
    .map(r => ({
      nameHtml: `<a href="/p/${encodeURIComponent(r.project)}">${esc(r.project)}</a>`,
      value: r.latest,
      dim: !r.latest,
      valueText: `${fmtCount(r.latest)}${r.gained ? `（${r.gained > 0 ? "+" : "−"}${Math.abs(r.gained)}）` : ""}`
    }));

  const body = `${navHeader("trends", authed)}
<main>
<h1>趋势</h1>
<p class="lead">每天一个数。所有图表按完整 UTC 日排列，最右一根是昨天；鼠标悬停（手机上点按）某一天看当天的具体数字，页面底部有同一份数据的表格。</p>
${rangeFilter(t.days)}
${freshnessBar(t.sources)}
${trendTiles(t)}
<section class="card">
<h2>${icon("globe")}网站访问量 · 每天</h2>
<p class="sub">全部站点合计的页面浏览（柱）与访问（悬停可见），来自 Cloudflare Web Analytics。</p>
${chartOrEmpty(siteChart, "这段时间没有任何站点访问记录。")}
${chartNotes(dates, [t.site.pageviews.values])}
${smallMultiples(t.site.bySite.map(s => ({ ...s, extra: [{ label: "访问", values: s.visits }] })), dates, "浏览", "浏览")}
</section>
<section class="card">
<h2>${icon("eye")}仓库流量 · 每天</h2>
<p class="sub">全部仓库合计的 GitHub views（柱）；悬停可见独立访客与人类 clone（当天零访客的 clone 记为机器，不计入）。</p>
${chartOrEmpty(repoChart, "这段时间没有仓库流量记录。")}
${chartNotes(dates, [t.repo.views.values])}
${smallMultiples(t.repo.byRepo, dates, "views", " views ")}
</section>
<section class="card">
<h2>${icon("star")}Star · 每天</h2>
<p class="sub">全部仓库的 star 总数，每日快照。纵轴不从 0 起，看的是增量。</p>
${chartOrEmpty(starChart, "这段时间没有 star 快照。")}
${chartNotes(dates, [t.stars.total])}
${starRows.length ? `<div class="multi" style="display:block">${rankList(starRows)}</div><p class="chart-note">各仓库当前 star 数，括号内为本期变化。</p>` : ""}
</section>
<section class="card">
<h2>${icon("server")}自有服务请求量 · 每天</h2>
<p class="sub">全部 Worker / Pages Functions 合计的<strong>请求数</strong>（不是访问数，一次首屏访问会打多个请求）；悬停可见当天错误数。</p>
${chartOrEmpty(workerChart, "这段时间没有请求量记录。")}
${chartNotes(dates, [t.workers.requests.values])}
${smallMultiples(t.workers.byScript, dates, "请求", "请求")}
</section>
${dailyTable(t)}
</main>`;
  return page("beacon · 趋势", body);
}

// ---- one site --------------------------------------------------------------

const REFERRER_ROWS_LIMIT = 15;
const REFERRER_DAILY_ROWS_LIMIT = 150;
const TIP_REFERRERS = 3;

// 页面体检 · the page-level SEO audit for this host, same list as the project
// page's 曝光体检. A host with two audited pages (defiabell.github.io carries
// two project homepages under paths) gets one labelled list per page.
function pageAuditCard(groups: SiteDetail["pageAudit"]): string {
  if (groups.length === 0) return "";
  const all = groups.flatMap(g => g.results);
  const sampled = groups.filter(g => g.results.some(r => r.checkId.startsWith("seo-content-"))).length;
  const scope = sampled ? `抽查 ${sampled} 个正文页${groups.length > sampled ? "，并检查首页与 sitemap" : ""}` : "检查首页与 sitemap";
  const fail = all.filter(a => a.status === "fail").length;
  const lists = groups
    .map(g => (groups.length > 1 || sampled ? `<p class="sec-cap"><a href="https://${esc(g.key)}/">${esc(g.key)}</a></p>` : "") + `<ul class="audit">${g.results.map(renderAuditItem).join("")}</ul>`)
    .join("");
  return `<section class="card">
<h2>${icon("todos")}页面体检</h2>
<p class="sub">每天${scope} · ${all.length} 项检查 · ${fail} 项待修</p>
${auditMeter(all)}
${lists}
</section>`;
}

export function renderSite(d: SiteDetail, authed: boolean): string {
  const { dates } = d;
  const period = `近 ${d.days} 天`;
  const pv = sumOrNull(d.pageviews.values);
  const visits = sumOrNull(d.visits.values);
  const referred = sumOrNull(d.referred);

  // Each day's largest referrers ride in that day's hover readout, so the
  // answer to "where did this spike come from" is on the bar itself.
  const byDay = new Map<string, { referrer: string; pageviews: number }[]>();
  for (const r of d.referrerDaily) byDay.set(r.date, [...(byDay.get(r.date) ?? []), r]);
  const notes: Record<string, string[]> = {};
  for (const [date, rows] of byDay) {
    const top = [...rows].sort((a, b) => b.pageviews - a.pageviews);
    notes[date] = [
      ...top.slice(0, TIP_REFERRERS).map(r => `${r.referrer} ${fmtInt(r.pageviews)}`),
      ...(top.length > TIP_REFERRERS ? [`另有 ${top.length - TIP_REFERRERS} 个来源`] : [])
    ];
  }

  const chart = dayChart({
    dates,
    values: d.pageviews.values,
    label: "浏览",
    extra: [
      { label: "访问", values: d.visits.values },
      { label: "带来源的浏览", values: d.referred }
    ],
    notes,
    height: 200
  });

  const referrerRows: RankRow[] = d.referrers.slice(0, REFERRER_ROWS_LIMIT).map(r => ({
    nameHtml: esc(r.referrer),
    tagsHtml: `<span class="src">${esc(r.surfaceName ?? "未归类")}</span>`,
    value: r.pageviews,
    valueText: `${fmtInt(r.pageviews)} / ${fmtInt(r.visits)}`
  }));
  const moreReferrers = d.referrers.length > REFERRER_ROWS_LIMIT ? `<p class="rest">另有 ${d.referrers.length - REFERRER_ROWS_LIMIT} 个来源，合计 ${fmtInt(d.referrers.slice(REFERRER_ROWS_LIMIT).reduce((n, r) => n + r.pageviews, 0))} 次浏览。</p>` : "";

  const since = d.referrerSince ? `来源自 ${esc(d.referrerSince)} 起采集，更早的日子没有来源记录。` : "来源采集尚未运行。";
  const share = pv && referred !== null ? `占 ${Math.round((referred / pv) * 100)}%` : "";

  const dailyReferrers = d.referrerDaily.slice(0, REFERRER_DAILY_ROWS_LIMIT);
  const referrerTable = dailyReferrers.length
    ? `<div class="scroll"><table class="daily"><tr><th>日期（UTC）</th><th>来源</th><th class="num">浏览</th><th class="num">访问</th></tr>` +
      dailyReferrers.map(r => `<tr><td>${esc(fmtDay(r.date))}</td><td>${esc(r.referrer)}</td><td class="num">${fmtInt(r.pageviews)}</td><td class="num">${fmtInt(r.visits)}</td></tr>`).join("") +
      `</table></div>` +
      (d.referrerDaily.length > REFERRER_DAILY_ROWS_LIMIT ? `<p class="rest">只列出最近 ${REFERRER_DAILY_ROWS_LIMIT} 行，共 ${d.referrerDaily.length} 行；完整数据见 /api/site/${esc(d.host)}?days=${d.days}。</p>` : "")
    : `<p class="sub">这段时间没有带来源的访问。</p>`;

  const cell = (v: number | null) => (v === null ? `<td class="num none">—</td>` : `<td class="num">${fmtInt(v)}</td>`);
  const dayRows = dates
    .map((date, i) => `<tr><td>${esc(fmtDay(date))}</td>${cell(d.pageviews.values[i])}${cell(d.visits.values[i])}${cell(d.referred[i])}</tr>`)
    .reverse()
    .join("");

  const filter = `<div class="filters">${TREND_WINDOWS.map(
    n => `<a class="filter${n === d.days ? " on" : ""}" href="/s/${encodeURIComponent(d.host)}?days=${n}">近 ${n} 天</a>`
  ).join("")}</div>`;
  const header = `<header>${LOGO}<nav><a href="/trends?days=${d.days}">← 返回趋势</a>${authLink(authed)}</nav></header>`;

  const body = `${header}
<main>
<p class="crumb">趋势 / 站点</p>
<h1>${esc(d.label)}</h1>
<p class="meta"><a href="https://${esc(d.host)}/" target="_blank" rel="noopener">${esc(d.host)} ↗</a>${d.firstDate ? ` · 自 ${esc(d.firstDate)} 起有记录` : " · 还没有任何记录"}</p>
${filter}
<div class="tiles">${
    statTile({ icon: "globe", label: "浏览", period, value: pv, deltaPct: windowDeltaPct(d.pageviews.values, d.pageviews.previous), deltaNote: `较前 ${d.days} 天` }) +
    statTile({ icon: "users", label: "访问", period, value: visits, deltaPct: windowDeltaPct(d.visits.values, d.visits.previous), deltaNote: `较前 ${d.days} 天` }) +
    statTile({ icon: "compass", label: "带来源的浏览", period, value: referred, foot: share || "—" })
  }</div>
<section class="card">
<h2>${icon("globe")}每天的浏览</h2>
<p class="sub">柱是当天页面浏览；悬停看当天的访问数、带来源的浏览，以及当天最大的几个来源。</p>
${chartOrEmpty(chart, "这段时间没有访问记录。")}
${chartNotes(dates, [d.pageviews.values])}
</section>
<div class="cols">
<section class="card">
<h2>${icon("compass")}来源 · ${d.days} 天合计</h2>
<p class="sub">浏览 / 访问。只统计带 Referer 点进来的访问——从微信、小红书等 App 内打开、直接输入网址、或链接去掉了来源的访问都不带，所以这里是外部流量的下限，其余部分是「直接访问或无法追踪」，不是「没人来」。${since}</p>
${referrerRows.length ? rankList(referrerRows, { valueWidth: 88 }) + moreReferrers : `<p class="sub">这段时间没有带来源的访问。</p>`}
</section>
<section class="card">
<h2>${icon("table")}逐日明细</h2>
<p class="sub">「—」是当天无记录，不是 0。</p>
<div class="scroll"><table class="daily"><tr><th>日期（UTC）</th><th class="num">浏览</th><th class="num">访问</th><th class="num">带来源</th></tr>${dayRows}</table></div>
</section>
</div>
${pageAuditCard(d.pageAudit)}
<details class="card tbl"${d.days <= 30 ? " open" : ""}>
<summary><h2 style="display:inline-flex">${icon("table")}来源 · 按天</h2></summary>
<p class="sub">哪一天、从哪里、来了多少，最新在上。</p>
${referrerTable}
</details>
</main>`;
  return page(`beacon · ${d.label}`, body);
}
