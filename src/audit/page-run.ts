import type { Env } from "../types";
import type { FetchFn } from "../collect/github";
import { SEO_MINUTES } from "../schedule";
import { upsertAuditResults } from "../db";
import { SUBREQUEST_CAP, sitemapUrlFor, shardByCost } from "./run";
import type { FetchedResource, PageAuditInput, PageTarget } from "./page-checks";
import { pageTodoTitle, parsePage, runPageChecks } from "./page-checks";
import { pageAuditTargets } from "./page-targets";

export { pageAuditTargets };

const USER_AGENT = "beacon (+https://github.com/Defiabell/beacon)";

// Fetches per audited page: the page itself and robots.txt (its Sitemap: line
// names the sitemap), then the sitemap and the og:image. One GET each — the
// image too, because a HEAD that a static host answers 404/405 would need the
// same GET fallback the README link check has, and the GET's headers are all
// the check reads (the body is cancelled).
export const PAGE_AUDIT_FETCHES = 4;

// Every hop is an external subrequest. Enforce a shared redirect budget across
// a homepage's four probes. For articles, inspect the first response only.
export const REDIRECT_ALLOWANCE = 2;

export function pageTargetCost(t: PageTarget): number {
  if (t.exception.notASite) return 0;
  if (t.content) return t.content.previousUrl ? 2 : 1;
  return PAGE_AUDIT_FETCHES + REDIRECT_ALLOWANCE;
}

export function pageAuditShards(targets: PageTarget[] = pageAuditTargets(), cap: number = SUBREQUEST_CAP): PageTarget[][] {
  return shardByCost(targets, pageTargetCost, t => `page ${t.key}`, cap);
}

// Cap decoded bytes even for chunked or compressed responses. An incomplete
// page would give false "missing" results, so report an unverifiable fetch.
const MAX_TEXT_BYTES = 2 * 1024 * 1024;
async function readText(response: Response): Promise<string> {
  if (!response.body) return "";
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let bytes = 0;
  let text = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return text + decoder.decode();
    bytes += value.byteLength;
    if (bytes > MAX_TEXT_BYTES) {
      await reader.cancel();
      throw new Error(`response exceeds ${MAX_TEXT_BYTES} bytes`);
    }
    text += decoder.decode(value, { stream: true });
  }
}

async function fetchResource(
  url: string, fetchFn: FetchFn, read: boolean, accept: string, redirects?: { remaining: number }
): Promise<FetchedResource> {
  try {
    const signal = AbortSignal.timeout(10_000);
    for (;;) {
      const res = await fetchFn(url, {
        method: "GET", redirect: "manual", signal, headers: { "User-Agent": USER_AGENT, Accept: accept }
      });
      const location = res.headers.get("location");
      if (redirects && location && [301, 302, 303, 307, 308].includes(res.status)) {
        await res.body?.cancel();
        if (redirects.remaining === 0) throw new Error("homepage redirect budget exhausted");
        const next = new URL(location, url);
        if (!/^https?:$/.test(next.protocol) || next.username || next.password) throw new Error("invalid redirect target");
        redirects.remaining--;
        url = next.href;
        continue;
      }
      const resource: FetchedResource = { url, status: res.status, contentType: res.headers.get("content-type"), location };
      if (read && res.ok) resource.body = await readText(res);
      else await res.body?.cancel();
      return resource;
    }
  } catch (e) {
    return { url, status: null, contentType: null, error: e instanceof Error ? e.message : String(e) };
  }
}

function isOk(r: FetchedResource): boolean {
  return r.status !== null && r.status >= 200 && r.status < 300;
}

// The homepage already covers site metadata. An article only needs its HTML
// and, if the site has moved, the Location from a single legacy GET.
export async function collectPageAuditInput(target: PageTarget, fetchFn: FetchFn = fetch): Promise<PageAuditInput> {
  if (target.exception.notASite) return { target, page: null, sitemap: null, ogImage: null };
  const html = "text/html,application/xhtml+xml";
  if (target.content) {
    const old = target.content.previousUrl;
    const [page, previous] = await Promise.all([
      fetchResource(target.url, fetchFn, true, html),
      old ? fetchResource(old, fetchFn, false, html) : null
    ]);
    return { target, page, previous, sitemap: null, ogImage: null };
  }
  const origin = new URL(target.url).origin;
  const redirects = { remaining: REDIRECT_ALLOWANCE };
  const [page, robots] = await Promise.all([
    fetchResource(target.url, fetchFn, true, html, redirects),
    fetchResource(`${origin}/robots.txt`, fetchFn, true, "text/plain, */*", redirects)
  ]);
  // A robots.txt that is really the SPA's index page has no Sitemap: line to
  // trust; fall back to /sitemap.xml like a crawler would.
  const declared =
    isOk(robots) && !(robots.contentType ?? "").includes("text/html")
      ? (robots.body ?? "").match(/^\s*sitemap\s*:\s*(\S+)/im)?.[1] ?? null
      : null;
  const pageHtml = isOk(page) && (page.contentType ?? "").toLowerCase().includes("text/html");
  const og = pageHtml ? parsePage(page.body ?? "").ogImage : null;
  const [sitemap, ogImage] = await Promise.all([
    fetchResource(sitemapUrlFor(origin, declared), fetchFn, true, "application/xml, text/xml, */*", redirects),
    og && /^https?:\/\//i.test(og) ? fetchResource(og, fetchFn, false, "image/*", redirects) : Promise.resolve(null)
  ]);
  return { target, page, sitemap, ogImage };
}

// Same shape as runAudit (./run.ts): one shard per invocation, each page
// isolated so one failure does not stop the rest, results and todos filed
// under the page key.
export async function runPageAudit(env: Env, fetchFn: FetchFn = fetch, shardIndex = 0): Promise<void> {
  const shards = pageAuditShards();
  if (shards.length > SEO_MINUTES.length) {
    throw new Error(
      `page audit needs ${shards.length} shards but only ${SEO_MINUTES.length} seo minute slot(s) are configured; ` +
        `add one to src/schedule.ts AND wrangler.toml`
    );
  }
  const targets = shards[shardIndex] ?? [];
  const checkedAt = new Date().toISOString();
  const failures: string[] = [];
  for (const target of targets) {
    try {
      const input = await collectPageAuditInput(target, fetchFn);
      await upsertAuditResults(env.DB, target.key, runPageChecks(input), checkedAt, checkId => pageTodoTitle(checkId, target.key));
    } catch (e) {
      failures.push(`${target.key}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  if (failures.length > 0) throw new Error(failures.join("; "));
}
