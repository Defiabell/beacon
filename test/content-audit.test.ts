import { describe, it, expect } from "vitest";
import { env } from "cloudflare:test";
import { CONTENT_CHECK_IDS, pageTodoTitle, runPageChecks, type PageAuditInput } from "../src/audit/page-checks";
import { collectPageAuditInput, pageAuditTargets, pageTargetCost } from "../src/audit/page-run";
import { CONFIG } from "../src/config";
import {
  getTopOpenTodos, insertTodoIfNew, listAuditResults, listPageAuditResults, listTodos, setTodoStatus, upsertAuditResults
} from "../src/db";

const targets = pageAuditTargets();
const myth = targets.find(t => t.key === "mythmesh.defiabell.com/themes/shanhaijing/dangkang")!;
const entry = targets.find(t => t.key === "chronicle.defiabell.com/e/pp-luxun-nahan")!;

// Abbreviated server HTML from the artwork template, including its Markdown
// heading, repeated narration and editorial marker.
const lead = "《东山经》载：钦山有兽焉，其状如豚而有牙，其名曰当康，其鸣自叫，见则天下大穰。";
const original = `<h1 class="artwork-title">当康</h1><p class="narration-text">${lead}</p>`;
const repeated = `<h1 id="当康">当康</h1>
  <p>此件作品是批量候选生成的变体之一，待运营者在审核台挑选定稿。</p>
  <h2>志怪记叙</h2><p>${lead.replace("当康", "<b>当</b>&nbsp;康")}</p>`;

function sample(main = original, href = myth.url): PageAuditInput {
  const body = `<head><link rel="canonical" href="${href}"></head><main>${main}</main>`;
  return { target: myth, page: { url: myth.url, status: 200, contentType: "text/html", body }, ogImage: null, sitemap: null };
}

function failures(input: PageAuditInput): string[] {
  return runPageChecks(input).filter(r => r.status === "fail").map(r => r.checkId);
}

describe("article sampling", () => {
  it("audits each of the four new web editions once at its canonical root", () => {
    for (const name of ["minute", "vision", "illusion", "sky"]) {
      const host = name + ".defiabell.com";
      expect(targets.filter(t => t.key === host).map(t => t.url)).toEqual([`https://${host}/`]);
    }
  });

  it("derives same-path migration probes only for explicit, deduplicated articles on audited sites", () => {
    for (const host of ["chronicle.defiabell.com", "rain.defiabell.com"]) {
      expect(targets.find(t => t.key === host)?.url).toBe(`https://${host}/`);
    }
    const configured = Object.values(CONFIG.contentSamples ?? {}).reduce((n, site) => n + site.paths.length, 0);
    expect(targets.filter(t => t.content)).toHaveLength(configured);
    expect(pageTargetCost(myth)).toBe(1);
    expect(pageTargetCost(entry)).toBe(2);
    expect(entry.content?.previousUrl).toBe("https://fangzhi.defiabell.com/e/pp-luxun-nahan/");
    const withPath = (path: string) => pageAuditTargets({
      ...CONFIG, contentSamples: { [myth.expectedHost]: { paths: [path, path] } }
    });
    expect(withPath("/one/").filter(t => t.content)).toHaveLength(1);
    for (const path of ["//elsewhere.example/a/", "/one/?q=x", "/", "/one/../other/"]) {
      expect(() => withPath(path)).toThrow(/expected an article path/);
    }
  });

  it("detects duplicate titles, normalized paragraphs and actual pending-copy markers independently", () => {
    expect(failures(sample(original + repeated))).toEqual(["seo-content-title", "seo-content-copy", "seo-content-draft"]);
    expect(failures(sample(original + "<h2>当康</h2>"))).toEqual(["seo-content-title"]);
    expect(failures(sample(original + "<p>待运营者在审核台挑选定稿。</p>"))).toEqual(["seo-content-draft"]);
    expect(failures(sample("<h1> </h1><p>有正文。</p>"))).toEqual(["seo-content-title"]);
    expect(failures(sample("<script>render()</script>"))).toEqual(["seo-content-status"]);
  });

  it("needs server text beyond headings and controls, even with a valid canonical", () => {
    for (const shell of [
      "<h1>only title</h1>",
      "<h1><span>标题</span></h1><h2>章节</h2><p>&nbsp;</p><button>重试</button>",
      "<h1>标题</h1><nav>首页</nav><div id='root'></div><script>loadArticle()</script>"
    ]) {
      const checks = runPageChecks(sample(shell));
      expect(checks[0]).toMatchObject({ checkId: "seo-content-status", status: "fail" });
      expect(checks.slice(1).every(r => r.status === "na")).toBe(true);
    }
    expect(failures(sample("<h1>题</h1><p>短文。</p>"))).toEqual([]);
    expect(failures(sample("<h1>题</h1><div>短文。</div>"))).toEqual([]);
  });

  it("ignores scripts, navigation, tiny labels and reviewed provenance, and never applies homepage length rules", () => {
    const hidden = `<script><link rel="canonical" href="/">${repeated}</script><template>${repeated}</template>
      <nav>${repeated}</nav><!-- ${repeated} --><footer>${repeated}</footer>`;
    const input = sample(original + hidden + "<p>图鉴</p><p>图鉴</p><p>经运营者在审核台精选收录进主题馆藏。</p>");
    expect(runPageChecks(input).map(r => r.checkId)).toEqual([...CONTENT_CHECK_IDS]);
    expect(runPageChecks(input).every(r => r.status === "pass")).toBe(true);
  });

  it("requires one canonical with the exact destination including path, scheme and trailing slash", () => {
    expect(failures(sample(original, new URL(myth.url).pathname))).toEqual([]);
    for (const href of ["", "/", "https://[", myth.url.slice(0, -1), myth.url + "?x=1", myth.url + "#a", myth.url.replace("https:", "http:")]) {
      expect(failures(sample(original, href)), href).toEqual(["seo-content-canonical"]);
    }
    const duplicate = sample();
    duplicate.page!.body = duplicate.page!.body!.replace("</head>", `<link rel="canonical" href="${myth.url}"></head>`);
    expect(failures(duplicate)).toEqual(["seo-content-canonical"]);
  });

  it("fetches exactly the two article URLs with manual redirects, checking the first hop and never its body", async () => {
    const seen: string[] = [];
    const input = await collectPageAuditInput(entry, async (url, init) => {
      seen.push(`${init?.redirect} ${url}`);
      if (String(url) !== entry.url) return Response.redirect(entry.url, 301);
      return new Response(`<link rel="canonical" href="${entry.url}"><h1>小说集《呐喊》出版</h1><p>鲁迅第一本小说集《呐喊》出版。</p>`,
        { headers: { "content-type": "text/html" } });
    });
    expect(seen).toEqual([`manual ${entry.url}`, `manual ${entry.content!.previousUrl}`]);
    expect(input.previous?.body).toBeUndefined();
    expect(runPageChecks(input).every(r => r.status === "pass")).toBe(true);
    for (const [status, location, expected] of [
      [308, entry.url, "pass"], [302, entry.url, "fail"], [301, "/", "fail"], [301, "https://chronicle.defiabell.com/", "fail"],
      [301, null, "fail"], [200, null, "fail"], [429, null, "na"], [502, null, "na"]
    ] as const) {
      input.previous = { ...input.previous!, status, location };
      expect(runPageChecks(input).at(-1)).toMatchObject({ checkId: "seo-content-redirect", status: expected });
    }
  });

  it("flags missing or redirected pages once and preserves independent findings during server errors", async () => {
    for (const status of [301, 404, 410]) {
      const input = await collectPageAuditInput(myth, async () => new Response(null, { status }));
      expect(failures(input)).toEqual(["seo-content-status"]);
      expect(runPageChecks(input).slice(1).every(r => r.status === "na")).toBe(true);
    }
    const input = await collectPageAuditInput(entry, async url => {
      if (String(url) === entry.url) throw new Error("timeout");
      return new Response(null, { status: 404 });
    });
    expect(failures(input)).toEqual(["seo-content-redirect"]);
    expect(runPageChecks(input)[0].status).toBe("na");
    const huge = await collectPageAuditInput(myth, async () => new Response("a".repeat(2 * 1024 * 1024 + 1)));
    expect(huge.page?.error).toContain("exceeds");
    expect(runPageChecks(huge).every(r => r.status === "na")).toBe(true);
  });

  it("omits retired samples and disabled redirects from current results and open actions without rewriting history", async () => {
    const removed = myth.expectedHost + "/themes/retired";
    const checkedAt = "2026-12-12T01:55:00Z";
    const fail = (checkId: string) => ({ checkId, status: "fail" as const, detail: "broken", priority: 1 as const });
    const add = (key: string, ids: string[]) =>
      upsertAuditResults(env.DB, key, ids.map(fail), checkedAt, id => pageTodoTitle(id, key));
    await add(removed, [...CONTENT_CHECK_IDS, "seo-content-redirect"]);
    await upsertAuditResults(env.DB, removed, [{ ...fail("seo-content-copy"), status: "pass" }], checkedAt);
    await add(myth.key, ["seo-content-redirect"]);
    await add(entry.key, ["seo-content-redirect"]);
    await add(myth.key, ["seo-content-title"]);
    await add(removed, ["seo-title"]);
    const title = pageTodoTitle("seo-content-status", removed);
    await insertTodoIfNew(env.DB, { project: removed, source: "manual", title, priority: 3, status: "open" });

    const groups = await listPageAuditResults(env.DB, myth.expectedHost);
    expect(groups.flatMap(g => g.results.map(r => [g.key, r.checkId]))).toEqual([
      [removed, "seo-title"], [myth.key, "seo-content-title"]
    ]);
    expect((await listAuditResults(env.DB, removed)).find(r => r.checkId === "seo-content-copy")?.status).toBe("pass");
    const open = await listTodos(env.DB, "open");
    expect(open.map(t => t.title)).toEqual([
      pageTodoTitle("seo-content-redirect", entry.key), pageTodoTitle("seo-content-title", myth.key),
      pageTodoTitle("seo-title", removed), title
    ]);
    expect(open.at(-1)?.source).toBe("manual");
    expect((await getTopOpenTodos(env.DB, 4)).map(t => t.id).sort()).toEqual(open.map(t => t.id).sort());
    const prior = await env.DB.prepare("SELECT id, status FROM todos WHERE project=?1 AND source='audit' AND title=?2")
      .bind(removed, title).first<{ id: number; status: string }>();
    expect(prior?.status).toBe("open");
    await setTodoStatus(env.DB, prior!.id, "done", checkedAt);
    expect(await listTodos(env.DB, "done")).toContainEqual(expect.objectContaining({ id: prior!.id, doneAt: checkedAt }));
  });

  it("keeps one todo per failure across retries, outages, fixes and regressions in local D1", async () => {
    const write = (input: PageAuditInput) => upsertAuditResults(env.DB, myth.key, runPageChecks(input),
      "2026-12-12T01:55:00Z", id => pageTodoTitle(id, myth.key));
    const rows = async () => (await listTodos(env.DB)).filter(t => t.project === myth.key);
    const issue = sample(original + repeated);
    await write(issue);
    const initial = await rows();
    expect(initial).toHaveLength(3);
    await write({ ...issue, page: { url: myth.url, status: 503, contentType: null } });
    expect(await rows()).toEqual(initial);
    await write(sample());
    expect((await rows()).every(t => t.status === "done")).toBe(true);
    await write(issue);
    expect(await rows()).toEqual(initial);
  });
});
