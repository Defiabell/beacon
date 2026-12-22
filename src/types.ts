export interface Env {
  DB: D1Database;
  GITHUB_TOKEN: string;
  ADMIN_TOKEN: string;
  GAME_IMPORT_TOKEN?: string;
  ITCH_API_KEY?: string;
  GOATCOUNTER_SITE?: string;   // GoatCounter site code，如 "defiabell"
  GOATCOUNTER_TOKEN?: string;
  // Cloudflare GraphQL analytics — reads this account's own Worker request
  // counts. Optional: absent means the collector reports "not configured"
  // rather than failing, same contract as the GoatCounter pair above.
  CLOUDFLARE_ACCOUNT_ID?: string;
  CLOUDFLARE_API_TOKEN?: string;
}
export type Platform = "v2ex" | "linuxdo" | "hn" | "reddit" | "github";
export interface RepoDaily { repo: string; date: string; views: number; uniqueViews: number; clones: number; uniqueClones: number; stars: number; forks: number; }
export interface ReferrerRow { referrer: string; count: number; uniques: number; }
export interface Post { id?: number; url: string; platform: Platform; project: string; title: string; publishedAt: string | null; }
export interface PostMetrics { views: number | null; replies: number | null; likes: number | null; score: number | null; }
export interface SiteDaily { site: string; date: string; pageviews: number; visitors: number; }
// One external referrer's pageloads into one site on one day. `referrer` is a
// src/surfaces.ts referrerLabel (host, or host/path-prefix). `visits` is RUM's
// sum.visits — sessions started by this referrer, NOT unique people.
export interface SiteReferrerDaily { site: string; date: string; referrer: string; pageviews: number; visits: number; }
export interface CheckResult { checkId: string; status: "pass" | "fail" | "na"; detail: string; priority: 1 | 2 | 3; }
// doneAt is only ever populated when status is "done" (set by setTodoStatus);
// optional rather than required because getTopOpenTodos never selects it (its
// rows are always status="open", so it would always be undefined there).
// detail: what the generating check found on its latest failing run (audit
// todos only; see migrations/0005_todo_detail.sql).
export interface Todo { id?: number; project: string; source: "audit" | "matrix" | "manual"; title: string; priority: number; status: "open" | "done"; doneAt?: string | null; detail?: string | null; }
export interface SourceRun { source: string; lastRunAt: string; ok: boolean; error: string | null; }
