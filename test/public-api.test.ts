import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { env } from "cloudflare:test";
import * as db from "../src/db";
import { CONFIG } from "../src/config";
import { CHANNELS, suggestPairs } from "../src/channels";
import {
  handlePublicApi,
  computeStarsDelta,
  referredTrafficFor,
  metricsAreStale,
  METRICS_FRESH_DAYS,
  type Overview,
  type ProjectDetail,
  type MatrixData,
  type PostWithMetrics
} from "../src/api/public";
import type { Todo, SourceRun } from "../src/types";

const NIGHTIDE = CONFIG.projects.find(p => p.name === "nightide")!;
const DAY_MONITOR = CONFIG.projects.find(p => p.name === "day-monitor")!;

function call(method: string, url: string): Promise<Response | null> {
  const request = new Request(`https://beacon.internal${url}`, { method });
  return handlePublicApi(request, env, new URL(request.url).pathname);
}

async function seedTodo(opts: {
  project: string;
  source: "audit" | "matrix" | "manual";
  title: string;
  priority: number;
  status: "open" | "done";
  createdAt: string;
}): Promise<number> {
  const res = await env.DB.prepare(
    `insert into todos (project, source, title, priority, status, created_at) values (?1,?2,?3,?4,?5,?6)`
  )
    .bind(opts.project, opts.source, opts.title, opts.priority, opts.status, opts.createdAt)
    .run();
  return res.meta.last_row_id;
}

function repoRow(repo: string, date: string, views: number, clones: number) {
  return { repo, date, views, uniqueViews: views, clones, uniqueClones: clones, stars: 0, forks: 0 };
}

// Pure-function unit tests for the two star-delta branches the integration
// fixture above doesn't exercise directly (it covers "nearest-before" and
// "fewer than 7 days -> earliest row", but not a single-row series or an
// exact hit on the 7-days-back target date). No DB involved — same style as
// src/audit/checks.ts's pure functions being tested directly in audit.test.ts.
describe("computeStarsDelta", () => {
  it("a single-row series has no prior baseline -> delta unavailable", () => {
    const result = computeStarsDelta([{ date: "2026-08-01", stars: 42 }]);
    expect(result).toEqual({ stars: 42, starsDelta7d: null });
  });

  it("uses a row exactly at the 7-days-back target date as the baseline, not an earlier row", () => {
    const series = [
      { date: "2026-07-20", stars: 10 },
      { date: "2026-08-01", stars: 50 }, // exactly 7 days before the latest row below
      { date: "2026-08-08", stars: 90 }
    ];
    const result = computeStarsDelta(series);
    expect(result).toEqual({ stars: 90, starsDelta7d: 40 }); // 90-50, not 90-10
  });
});

// Everything except site_daily is seeded once here — site_daily is seeded
// later, inside the "sitePv7d" describe below, specifically so an earlier
// test in that describe can assert the empty-table (0) branch first. Every
// other describe block in this file leaves site_daily untouched, so that
// ordering constraint is local to that one describe.
beforeAll(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-08-04T12:00:00Z"));
  // repo_daily: 3 days each for nightide + day-monitor; shotsync/screen-coach
  // get none, to exercise the "no data yet" defaults.
  await db.upsertRepoDaily(env.DB, [
    repoRow(NIGHTIDE.repo, "2026-07-30", 10, 1),
    repoRow(NIGHTIDE.repo, "2026-07-31", 15, 2),
    repoRow(NIGHTIDE.repo, "2026-08-01", 20, 3)
  ]);
  await db.upsertRepoDaily(env.DB, [
    repoRow(DAY_MONITOR.repo, "2026-07-30", 5, 0),
    repoRow(DAY_MONITOR.repo, "2026-07-31", 7, 1),
    repoRow(DAY_MONITOR.repo, "2026-08-01", 9, 1)
  ]);

  // star_history: nightide spans >7 days with no exact row at the 7-days-back
  // target date, exercising "nearest-before" baseline selection. day-monitor
  // spans <7 days entirely, exercising "fewer than 7 days -> earliest row".
  await db.upsertStarHistory(env.DB, NIGHTIDE.repo, [
    { date: "2026-07-20", stars: 100 },
    { date: "2026-07-25", stars: 120 },
    { date: "2026-07-27", stars: 139 },
    { date: "2026-07-30", stars: 150 },
    { date: "2026-08-01", stars: 160 },
    { date: "2026-08-04", stars: 170 }
  ]);
  await db.upsertStarHistory(env.DB, DAY_MONITOR.repo, [
    { date: "2026-08-01", stars: 50 },
    { date: "2026-08-02", stars: 55 },
    { date: "2026-08-04", stars: 60 }
  ]);

  // referrer_snapshot: nightide has an older captured_date that must NOT
  // appear, and a latest date with 6 rows (to exercise the top-5 slice vs.
  // the full list). day-monitor gets none at all (exercises the empty path).
  await db.replaceReferrerSnapshot(env.DB, NIGHTIDE.repo, "2026-07-30", [
    { referrer: "old.com", count: 999, uniques: 900 }
  ]);
  await db.replaceReferrerSnapshot(env.DB, NIGHTIDE.repo, "2026-08-01", [
    { referrer: "google.com", count: 50, uniques: 40 },
    { referrer: "twitter.com", count: 30, uniques: 25 },
    { referrer: "reddit.com", count: 20, uniques: 15 },
    { referrer: "news.ycombinator.com", count: 10, uniques: 8 },
    { referrer: "other1.com", count: 5, uniques: 4 },
    { referrer: "other2.com", count: 3, uniques: 2 }
  ]);

  // posts: one for nightide with two metrics dates (latest must win), one for
  // a different project (shotsync) to prove cross-project isolation and that
  // /api/posts aggregates across every project.
  const nightidePostId = await db.insertPost(env.DB, {
    url: "https://www.v2ex.com/t/1111",
    platform: "v2ex",
    project: "nightide",
    title: "夜潮发布",
    publishedAt: null
  });
  await db.upsertPostMetrics(env.DB, nightidePostId, "2026-07-30", { views: 80, replies: 3, likes: 5, score: 10 });
  await db.upsertPostMetrics(env.DB, nightidePostId, "2026-08-01", { views: 100, replies: 5, likes: 10, score: 20 });

  const shotsyncPostId = await db.insertPost(env.DB, {
    url: "https://www.v2ex.com/t/2222",
    platform: "v2ex",
    project: "shotsync",
    title: "shotsync 发布",
    publishedAt: null
  });
  await db.upsertPostMetrics(env.DB, shotsyncPostId, "2026-08-01", { views: 40, replies: 1, likes: 2, score: 4 });

  // audit_results: one row for nightide, to verify field mapping in project detail.
  await db.upsertAuditResults(
    env.DB,
    "nightide",
    [{ checkId: "topics", status: "fail", detail: "2 topic(s)", priority: 1 }],
    "2026-08-01T00:00:00Z"
  );

  // todos: mixed priority/status/project, with explicit created_at (bypassing
  // insertTodoIfNew's datetime('now')) so priority-then-created_at ordering is
  // deterministic to assert against.
  await seedTodo({ project: "nightide", source: "manual", title: "t1", priority: 1, status: "open", createdAt: "2026-07-01T00:00:00Z" });
  await seedTodo({ project: "nightide", source: "manual", title: "t2", priority: 1, status: "open", createdAt: "2026-07-02T00:00:00Z" });
  await seedTodo({ project: "nightide", source: "manual", title: "t7", priority: 2, status: "open", createdAt: "2026-06-01T00:00:00Z" });
  await seedTodo({ project: "day-monitor", source: "manual", title: "t3", priority: 2, status: "open", createdAt: "2026-07-01T00:00:00Z" });
  await seedTodo({ project: "day-monitor", source: "manual", title: "t4", priority: 2, status: "open", createdAt: "2026-07-03T00:00:00Z" });
  await seedTodo({ project: "shotsync", source: "manual", title: "t5", priority: 3, status: "open", createdAt: "2026-07-01T00:00:00Z" });
  await seedTodo({ project: "screen-coach", source: "manual", title: "t6", priority: 3, status: "open", createdAt: "2026-07-02T00:00:00Z" });
  await seedTodo({ project: "nightide", source: "manual", title: "d1", priority: 1, status: "done", createdAt: "2026-06-15T00:00:00Z" });
  await seedTodo({ project: "shotsync", source: "manual", title: "d2", priority: 2, status: "done", createdAt: "2026-06-16T00:00:00Z" });

  // project_channels: exactly one posted coverage row.
  await db.upsertProjectChannel(env.DB, "nightide", "v2ex", "posted", null);

  // source_runs, for /api/health.
  await db.recordSourceRun(env.DB, "github", true);
  await db.recordSourceRun(env.DB, "posts", false, "boom");
});

describe("GET /api/overview", () => {
  it("computes exact per-project numbers, including empty-history defaults", async () => {
    const res = await call("GET", "/api/overview");
    expect(res).not.toBeNull();
    expect(res!.status).toBe(200);
    const body = await res!.json<Overview>();
    expect(body.projects).toHaveLength(CONFIG.projects.length);

    const nightide = body.projects.find(p => p.project === "nightide")!;
    expect(nightide.repo).toBe(NIGHTIDE.repo);
    expect(nightide.stars).toBe(170);
    expect(nightide.starsDelta7d).toBeNull(); // 07-28 snapshot missing
    expect(nightide.views14d).toBe(45); // 10+15+20
    expect(nightide.clones14d).toBe(6); // 1+2+3
    expect(nightide.postCount).toBe(1);
    expect(nightide.topReferrers.map(r => r.referrer)).toEqual([
      "google.com",
      "twitter.com",
      "reddit.com",
      "news.ycombinator.com",
      "other1.com"
    ]); // top 5 by count; "old.com" (older snapshot) and "other2.com" (6th) excluded

    const dayMonitor = body.projects.find(p => p.project === "day-monitor")!;
    expect(dayMonitor.stars).toBe(60);
    expect(dayMonitor.starsDelta7d).toBeNull(); // fewer than seven days of history
    expect(dayMonitor.views14d).toBe(21); // 5+7+9
    expect(dayMonitor.clones14d).toBe(2); // 0+1+1
    expect(dayMonitor.topReferrers).toEqual([]); // no referrer_snapshot rows at all

    const untouched = body.projects.find(p => p.project === "screen-coach")!;
    expect(untouched.stars).toBeNull();
    expect(untouched.starsDelta7d).toBeNull();
    expect(untouched.views14d).toBeNull();
    expect(untouched.clones14d).toBeNull();
    expect(untouched.postCount).toBe(0);
    expect(untouched.topReferrers).toEqual([]);
  });

  it("topTodos: top 5 open todos ordered priority asc then created_at asc", async () => {
    const res = await call("GET", "/api/overview");
    const body = await res!.json<Overview>();
    expect(body.topTodos.map(t => t.title)).toEqual(["t1", "t2", "t7", "t3", "t4"]);
    expect(body.topTodos.every(t => t.status === "open")).toBe(true);
  });

  // Asserts the contract, not a re-run of suggestPairs against the same inputs:
  // the previous version of this test recomputed the expected array with the
  // production function and compared the two, which passes by construction and
  // said nothing about the ranking. It also broke the moment the ranking gained
  // its proof term, for a reason that was not a defect.
  it("suggestions: excludes pairings already posted", async () => {
    const res = await call("GET", "/api/overview");
    const body = await res!.json<Overview>();
    expect(body.suggestions.some(s => s.project === "nightide" && s.channelId === "v2ex")).toBe(false);
    expect(body.suggestions.length).toBeGreaterThan(0);
  });

  // The seeded referrer_snapshot gives nightide 20 views from reddit.com and 10
  // from news.ycombinator.com, so the reddit channels and show-hn are the only
  // ones carrying measured proof — and proof outranks tag fit, including over a
  // higher-scoring unproven pairing.
  it("suggestions: channels with measured referrals rank above unproven ones", async () => {
    const res = await call("GET", "/api/overview");
    const body = await res!.json<Overview>();
    const proven = body.suggestions.filter(s => s.provenViews > 0);
    expect(proven.length).toBeGreaterThan(0);
    expect(proven.every(s => ["show-hn", "r-sideproject", "r-webgames", "r-selfhosted", "r-macapps"].includes(s.channelId))).toBe(true);
    // Descending by proof first, then by fit — checked pairwise so a future
    // comparator change fails here rather than silently reordering the page.
    for (let i = 1; i < body.suggestions.length; i++) {
      const prev = body.suggestions[i - 1];
      const cur = body.suggestions[i];
      expect(prev.provenViews > cur.provenViews || (prev.provenViews === cur.provenViews && prev.score >= cur.score)).toBe(true);
    }
  });

  it("sources: reflects source_runs", async () => {
    const res = await call("GET", "/api/overview");
    const body = await res!.json<Overview>();
    const bySource = Object.fromEntries(body.sources.map(s => [s.source, s]));
    expect(bySource.github.ok).toBe(true);
    expect(bySource.posts.ok).toBe(false);
    expect(bySource.posts.error).toBe("boom");
  });
});

describe("GET /api/project/:name", () => {
  it("returns full detail for a known project", async () => {
    const res = await call("GET", "/api/project/nightide");
    expect(res!.status).toBe(200);
    const body = await res!.json<ProjectDetail>();

    expect(body.summary.project).toBe("nightide");
    expect(body.summary.stars).toBe(170);
    expect(body.summary.views14d).toBe(45);
    expect(body.summary.clones14d).toBe(6);
    expect(body.summary.topReferrers).toHaveLength(5);

    expect(body.repoSeries.map(r => r.date)).toEqual(["2026-07-30", "2026-07-31", "2026-08-01"]);
    expect(body.starSeries).toEqual([
      { date: "2026-07-20", stars: 100 },
      { date: "2026-07-25", stars: 120 },
      { date: "2026-07-27", stars: 139 },
      { date: "2026-07-30", stars: 150 },
      { date: "2026-08-01", stars: 160 },
      { date: "2026-08-04", stars: 170 }
    ]);

    // full latest-snapshot referrer list (6 rows), not the top-5-sliced summary field
    expect(body.referrers).toHaveLength(6);
    expect(body.referrers.map(r => r.referrer)).toContain("other2.com");

    expect(body.posts).toHaveLength(1);
    expect(body.posts[0].post.url).toBe("https://www.v2ex.com/t/1111");
    expect(body.posts[0].latest).toEqual({ date: "2026-08-01", views: 100, replies: 5, likes: 10, score: 20 });

    expect(body.audit).toEqual([
      { checkId: "topics", status: "fail", detail: "2 topic(s)", priority: 1, checkedAt: "2026-08-01T00:00:00Z" }
    ]);
  });

  it("404s for an unknown project", async () => {
    const res = await call("GET", "/api/project/does-not-exist");
    expect(res!.status).toBe(404);
  });
});

describe("GET /api/todos", () => {
  it("defaults to status=open", async () => {
    const res = await call("GET", "/api/todos");
    const body = await res!.json<Todo[]>();
    expect(body).toHaveLength(7);
    expect(body.every(t => t.status === "open")).toBe(true);
  });

  it("filters to status=done", async () => {
    const res = await call("GET", "/api/todos?status=done");
    const body = await res!.json<Todo[]>();
    expect(body.map(t => t.title).sort()).toEqual(["d1", "d2"]);
    expect(body.every(t => t.status === "done")).toBe(true);
  });
});

describe("referredTrafficFor", () => {
  const byId = (id: string) => {
    const c = CHANNELS.find(x => x.id === id);
    if (!c) throw new Error(`no channel ${id}`);
    return c;
  };
  const peak = (referrer: string, views: number, uniques: number, firstSeen = "2026-08-20", lastSeen = "2026-08-27") =>
    ({ referrer, views, uniques, firstSeen, lastSeen });

  it("returns undefined for a channel that declares no referrer hosts", () => {
    // Not "zero traffic" — "cannot be observed this way at all". Conflating the
    // two is what let a never-published GitHubDaily submission look measured.
    expect(referredTrafficFor(byId("githubdaily"), [peak("ruanyifeng.com", 506, 298)])).toBeUndefined();
  });

  it("returns zeroes for an observable channel that referred nobody", () => {
    const r = referredTrafficFor(byId("hellogithub"), [peak("ruanyifeng.com", 506, 298)]);
    expect(r).toEqual({ views: 0, uniques: 0, firstSeen: null, lastSeen: null, sharedHost: false, predatesCoverage: false });
  });

  it("sums every host a channel claims", () => {
    const r = referredTrafficFor(byId("appinn"), [
      peak("meta.appinn.net", 15, 8, "2026-08-19", "2026-08-27"),
      peak("appinn.com", 4, 3, "2026-08-22", "2026-08-25"),
      peak("ruanyifeng.com", 506, 298)
    ]);
    expect(r?.views).toBe(19);
    expect(r?.uniques).toBe(11);
    // Bounds span the union of the matched hosts, earliest first / latest last.
    expect(r?.firstSeen).toBe("2026-08-19");
    expect(r?.lastSeen).toBe("2026-08-27");
  });

  it("marks shared-host channels so their numbers are not read as exclusive", () => {
    const peaks = [peak("reddit.com", 40, 30)];
    const a = referredTrafficFor(byId("r-macapps"), peaks);
    const b = referredTrafficFor(byId("r-selfhosted"), peaks);
    // Both legitimately report the same 40 — that is the host's traffic, and
    // the flag is the only thing stopping a reader from double-counting it.
    expect(a?.views).toBe(40);
    expect(b?.views).toBe(40);
    expect(a?.sharedHost).toBe(true);
    expect(b?.sharedHost).toBe(true);
  });

  it("a post older than our first snapshot is 'not watched', not 'referred nobody'", () => {
    // GitHub serves a 14-day referrer window, so a burst from before our
    // earliest capture has already rolled out of it and is unrecoverable.
    // Real case: nightide's V2EX post (2026-07-27) vs beacon's first nightide
    // snapshot (2026-08-09).
    const peaks = [
      { referrer: "github.com", views: 5, uniques: 2, firstSeen: "2026-08-09", lastSeen: "2026-08-27" }
    ];
    const older = referredTrafficFor(byId("v2ex"), peaks, "2026-07-27");
    expect(older?.views).toBe(0);
    expect(older?.predatesCoverage).toBe(true);

    const newer = referredTrafficFor(byId("v2ex"), peaks, "2026-08-20");
    expect(newer?.views).toBe(0);
    expect(newer?.predatesCoverage).toBe(false);
  });

  it("an unlinked cell claims no post date, so it never claims to predate coverage", () => {
    const peaks = [
      { referrer: "github.com", views: 5, uniques: 2, firstSeen: "2026-08-09", lastSeen: "2026-08-27" }
    ];
    expect(referredTrafficFor(byId("v2ex"), peaks, null)?.predatesCoverage).toBe(false);
  });

  it("no snapshots at all also counts as not watching", () => {
    expect(referredTrafficFor(byId("v2ex"), [], "2026-08-20")?.predatesCoverage).toBe(true);
  });
});

describe("GET /api/matrix", () => {
  it("returns projects, channels, coverage, and suggestions", async () => {
    const res = await call("GET", "/api/matrix");
    const body = await res!.json<MatrixData>();
    expect(body.projects).toEqual(CONFIG.projects.map(p => p.name));
    expect(body.channels).toHaveLength(CHANNELS.length);
    expect(body.channels[0]).toEqual({
      id: CHANNELS[0].id,
      name: CHANNELS[0].name,
      lang: CHANNELS[0].lang,
      url: CHANNELS[0].url,
      kind: CHANNELS[0].kind,
      howTo: CHANNELS[0].howTo
    });
    // v2ex declares a referrer host, so the cell carries a `referred` object
    // even with no snapshot rows in the fixture — and it reads 0, which is the
    // claim "observable, referred nobody". A channel that declares no hosts
    // omits the field entirely instead; see the referredTrafficFor tests.
    expect(body.coverage).toEqual([
      {
        project: "nightide",
        channelId: "v2ex",
        status: "posted",
        referred: { views: 0, uniques: 0, firstSeen: null, lastSeen: null, sharedHost: false, predatesCoverage: false }
      }
    ]);
    expect(body.suggestions.some(s => s.project === "nightide" && s.channelId === "v2ex")).toBe(false);
  });
});

describe("GET /api/posts", () => {
  it("returns every post across all projects with latest metrics", async () => {
    const res = await call("GET", "/api/posts");
    const body = await res!.json<PostWithMetrics[]>();
    expect(body).toHaveLength(2);
    const byProject = Object.fromEntries(body.map(p => [p.post.project, p]));
    expect(byProject.nightide.latest?.views).toBe(100);
    expect(byProject.shotsync.latest?.views).toBe(40);
  });
});

describe("GET /api/health", () => {
  it("returns source_runs", async () => {
    const res = await call("GET", "/api/health");
    const body = await res!.json<SourceRun[]>();
    const bySource = Object.fromEntries(body.map(s => [s.source, s]));
    expect(bySource.github.ok).toBe(true);
    expect(bySource.posts.ok).toBe(false);
    expect(bySource.posts.error).toBe("boom");
  });
});

describe("response headers on every 200", () => {
  const cases: [string, string][] = [
    ["GET", "/api/overview"],
    ["GET", "/api/matrix"],
    ["GET", "/api/posts"],
    ["GET", "/api/impact"],
    ["GET", "/api/health"],
    ["GET", "/api/todos"],
    ["GET", "/api/project/nightide"]
  ];

  it.each(cases)("%s %s carries Cache-Control + Content-Type", async (method, path) => {
    const res = await call(method, path);
    expect(res!.status).toBe(200);
    expect(res!.headers.get("Content-Type")).toBe("application/json; charset=utf-8");
    expect(res!.headers.get("Cache-Control")).toBe("public, max-age=60, s-maxage=600");
  });
});

describe("routing edge cases", () => {
  it("returns null for a path with no /api/ prefix", async () => {
    expect(await call("GET", "/nope")).toBeNull();
  });

  it("returns null for /api/admin/* regardless of method, leaving it to handleAdmin", async () => {
    // This ordering (admin-prefix check before the method check) is load-bearing:
    // a POST to an admin path must fall through to handleAdmin, not be intercepted
    // and 405'd here as if it were an unrecognized public route.
    expect(await call("GET", "/api/admin/x")).toBeNull();
    expect(await call("POST", "/api/admin/collect")).toBeNull();
  });

  it("404s an unrecognized /api/ path", async () => {
    const res = await call("GET", "/api/nope");
    expect(res!.status).toBe(404);
  });

  it("405s a non-GET method on a known public route, without cache headers", async () => {
    const res = await call("POST", "/api/overview");
    expect(res!.status).toBe(405);
    expect(res!.headers.get("Cache-Control")).toBeNull();
  });

  it("404s (rather than throwing a URIError) on a malformed percent-encoded project name", async () => {
    // "%zz" is not valid percent-encoding; decodeURIComponent throws on it.
    // This is a public, unauthenticated endpoint with no upstream try/catch —
    // an unguarded decode here would 500 the whole request instead of 404ing
    // it the same way an unknown-but-well-formed project name does.
    const res = await call("GET", "/api/project/%zz");
    expect(res!.status).toBe(404);
  });
});

// Review item 1: classifyDay (src/impact/classify.ts) already separates
// machine-driven clones from human ones, but nothing summed it into the
// project summary a page actually reads — clones14d silently added machine
// traffic straight into the number shown as "clones 14d". These fixtures use
// a fresh project (screen-coach has no rows from the shared beforeAll above)
// so they don't disturb the exact-number assertions elsewhere in this file.
describe("machine-clone disclosure (design doc §3 / review item 1)", () => {
  const SCREEN_COACH = CONFIG.projects.find(p => p.name === "screen-coach")!;

  it("ProjectSummary.clones14d counts only human clones; machineClones14d discloses the rest, never summed into it", async () => {
    await db.upsertRepoDaily(env.DB, [
      { repo: SCREEN_COACH.repo, date: "2026-08-01", views: 5, uniqueViews: 5, clones: 2, uniqueClones: 2, stars: 0, forks: 0 }, // human day
      { repo: SCREEN_COACH.repo, date: "2026-08-02", views: 0, uniqueViews: 0, clones: 109, uniqueClones: 109, stars: 0, forks: 0 } // machine day (nightide-shaped)
    ]);

    const res = await call("GET", "/api/overview");
    const body = await res!.json<Overview>();
    const screenCoach = body.projects.find(p => p.project === "screen-coach")!;
    expect(screenCoach.clones14d).toBe(2);
    expect(screenCoach.machineClones14d).toBe(109);
  });

  // Isolated per-test storage (@cloudflare/vitest-pool-workers): this test
  // seeds its own rows rather than relying on the previous `it`'s inserts.
  it("buildProjectDetail's summary carries the same human/machine split", async () => {
    await db.upsertRepoDaily(env.DB, [
      { repo: SCREEN_COACH.repo, date: "2026-08-03", views: 0, uniqueViews: 0, clones: 40, uniqueClones: 40, stars: 0, forks: 0 }
    ]);
    const res = await call("GET", "/api/project/screen-coach");
    const body = await res!.json<ProjectDetail>();
    expect(body.summary.clones14d).toBe(0);
    expect(body.summary.machineClones14d).toBe(40);
  });
});

describe("sitePv7d", () => {
  it("is null when site_daily has no rows yet", async () => {
    const res = await call("GET", "/api/overview");
    const body = await res!.json<Overview>();
    expect(body.sitePv7d).toBeNull();
  });

  it("does not present a partial fleet as a complete seven-day total", async () => {
    const rows: [string, number][] = [
      ["2026-07-24", 100],
      ["2026-07-25", 101],
      ["2026-07-26", 102],
      ["2026-07-27", 103],
      ["2026-07-28", 104],
      ["2026-07-29", 105],
      ["2026-07-30", 106],
      ["2026-07-31", 107],
      ["2026-08-01", 108],
      ["2026-08-02", 109]
    ];
    await db.upsertSiteDaily(
      env.DB,
      rows.map(([date, pageviews]) => ({ site: "defiabell", date, pageviews, visitors: 0 }))
    );

    const res = await call("GET", "/api/overview");
    const body = await res!.json<Overview>();
    // Fixed 07-28..08-03 window; do not borrow 07-27 to fill the missing day.
    expect(body.sitePv7d).toBeNull();
    expect(body.sites.find(s => s.site === "defiabell")!.pageviews).toBe(639); // 07-28..08-02, 08-03 missing
    expect(body.sites.find(s => s.site === "defiabell")!.coverage?.status).toBe("partial");
  });
});

/**
 * V2EX rate-limits its legacy API to 600 requests/hour per IP and a Worker's
 * egress IP is shared across Cloudflare's fleet, so most collection runs get
 * only one or two of the V2EX posts through. A failed fetch writes no row, so
 * before this rule the table showed whichever number last succeeded as though
 * it were current — a four-day-old reply count reading as live.
 */
describe("metricsAreStale", () => {
  it("treats today and yesterday as current", () => {
    expect(metricsAreStale("2026-09-09", "2026-09-09")).toBe(false);
    expect(metricsAreStale("2026-09-08", "2026-09-09")).toBe(false);
  });

  it("treats anything older as stale", () => {
    expect(metricsAreStale("2026-09-07", "2026-09-09")).toBe(true);
    expect(metricsAreStale("2026-09-04", "2026-09-09")).toBe(true);
  });

  /**
   * The one-day tolerance exists because the cheap collector runs at 01:00 UTC
   * (CHEAP_CRON), so nothing has a row for "today" until then. Pinning the
   * constant keeps a future edit from silently making the window a week.
   */
  it("tolerates exactly one day, no more", () => {
    expect(METRICS_FRESH_DAYS).toBe(1);
  });

  /** Month and year boundaries go through Date, not string subtraction. */
  it("crosses a month boundary", () => {
    expect(metricsAreStale("2026-08-31", "2026-09-01")).toBe(false);
    expect(metricsAreStale("2026-08-30", "2026-09-01")).toBe(true);
  });

  it("crosses a year boundary", () => {
    expect(metricsAreStale("2025-12-31", "2026-01-01")).toBe(false);
    expect(metricsAreStale("2025-12-30", "2026-01-01")).toBe(true);
  });

  /** A row dated in the future is not stale — clock skew must not blank a cell. */
  it("does not call a future row stale", () => {
    expect(metricsAreStale("2026-09-10", "2026-09-09")).toBe(false);
  });
});

afterAll(() => vi.useRealTimers());

// Site-side referrers (Cloudflare RUM refererHost, src/collect/rum.ts) on the
// overview and the project page. Seeded last so every earlier assertion in
// this file saw site_referrer_daily empty — that is also the branch the first
// test below pins: before the collector has ever run, the per-site AI count
// is null, not a zero nobody measured.
describe("site referrals (AI answer engines)", () => {
  const SHILING_HOST = "food-spirits.defiabell.com"; // shiling's homepage, under the zone-level site

  it("reports null AI referrals and an empty site-surface breakdown before any referrer row exists", async () => {
    const res = await call("GET", "/api/overview");
    const body = await res!.json<Overview>();
    expect(body.sites.find(s => s.site === SHILING_HOST)!.aiPageviews7d).toBeNull();
    expect(body.siteSurfaces!.since).toBeNull();
    expect(body.siteSurfaces!.surfaces.find(s => s.id === "ai")).toMatchObject({ views: 0, hosts: [] });
  });

  it("counts AI-engine pageloads per site over 7 days on the overview, and lists them per day on the project page", async () => {
    await db.upsertSiteReferrerDaily(env.DB, [
      { site: SHILING_HOST, date: "2026-08-01", referrer: "chatgpt.com", pageviews: 3, visits: 3 },
      { site: SHILING_HOST, date: "2026-08-02", referrer: "bing.com/copilotsearch", pageviews: 1, visits: 1 },
      { site: SHILING_HOST, date: "2026-08-02", referrer: "bing.com", pageviews: 4, visits: 4 },
      { site: SHILING_HOST, date: "2026-07-20", referrer: "perplexity.ai", pageviews: 2, visits: 2 }, // in the 30-day window, outside the 7-day one
      { site: SHILING_HOST, date: "2026-08-03", referrer: "weixin110.qq.com", pageviews: 10, visits: 9 }
    ]);

    const overview = await (await call("GET", "/api/overview"))!.json<Overview>();
    expect(overview.sites.find(s => s.site === SHILING_HOST)!.aiPageviews7d).toBe(4); // 07-28..08-03: chatgpt 3 + copilotsearch 1
    expect(overview.siteSurfaces!.since).toBe("2026-07-20");
    expect(overview.siteSurfaces!.surfaces.find(s => s.id === "ai")).toMatchObject({ views: 6, hosts: ["bing.com/copilotsearch", "chatgpt.com", "perplexity.ai"] });
    expect(overview.siteSurfaces!.unclassified).toEqual([{ referrer: "weixin110.qq.com", views: 10, uniques: 9 }]);

    const detail = await (await call("GET", "/api/project/shiling"))!.json<ProjectDetail>();
    expect(detail.siteReferrals).toMatchObject({ host: SHILING_HOST, windowDays: 30, since: "2026-07-20" });
    expect(detail.siteReferrals!.aiDaily).toEqual([
      { date: "2026-08-02", referrer: "bing.com/copilotsearch", pageviews: 1, visits: 1 },
      { date: "2026-08-01", referrer: "chatgpt.com", pageviews: 3, visits: 3 },
      { date: "2026-07-20", referrer: "perplexity.ai", pageviews: 2, visits: 2 }
    ]);
    expect(detail.siteReferrals!.surfaces.surfaces.find(s => s.id === "search")).toMatchObject({ views: 4, hosts: ["bing.com"] });
  });

  it("has no site referrals for a project without a tracked homepage", async () => {
    const noHome = CONFIG.projects.find(p => !p.homepage)!;
    const detail = await (await call("GET", `/api/project/${noHome.name}`))!.json<ProjectDetail>();
    expect(detail.siteReferrals).toBeNull();
  });
});
