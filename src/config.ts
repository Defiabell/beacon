import type { PageCheckId } from "./audit/page-checks";

export interface ProjectConfig {
  name: string;
  repo: string;
  tags: string[];
  homepage?: string;
  // "all-rights-reserved" exempts the repo from the LICENSE check. That check
  // requires GitHub to *identify* the license (see src/audit/checks.ts), and a
  // custom all-rights-reserved notice can never satisfy it — without this the
  // audit would raise a todo telling the owner to relicense a repo they
  // deliberately kept closed. Defaults to "open" when omitted.
  licensePolicy?: "open" | "all-rights-reserved";
}
// A site tracked by Cloudflare Web Analytics. One entry == one hostname, which
// is how Web Analytics scopes a "site": defiabell.github.io therefore covers
// both the blog and the nightide game living at /nightide/ under it.
//
// The exception is a zone-level site (Cloudflare's automatic injection for a
// whole zone): one siteTag then covers the apex and every subdomain. Such an
// entry declares `hosts` — the hostnames expected under it — and the collector
// splits its rows by requestHost so each subdomain is stored as its own site.
// A hostname that shows up but isn't listed is still stored; `hosts` only
// drives zero-filling for quiet days and the name lookup, it is not a filter.
export interface SiteConfig { name: string; host: string; siteTag: string; hosts?: string[]; }

export function isZoneSite(site: SiteConfig): boolean {
  return Array.isArray(site.hosts);
}

// Every hostname a config entry is expected to produce rows for.
export function siteHosts(site: SiteConfig): string[] {
  return site.hosts ?? [site.host];
}

// The config entry a stored site_daily hostname belongs to. A zone-level entry
// claims its apex and any subdomain of it, listed or not, because that is what
// the zone-level injection actually covers.
export function siteFor(sites: SiteConfig[], host: string): SiteConfig | undefined {
  const h = host.toLowerCase();
  return sites.find(s => {
    if (!isZoneSite(s)) return s.host.toLowerCase() === h;
    const apex = s.host.toLowerCase();
    return h === apex || h.endsWith("." + apex) || s.hosts!.some(x => x.toLowerCase() === h);
  });
}
// Deliberate departures from the page-level SEO checks (src/audit/page-checks.ts),
// keyed by the page key the audit files results under (a hostname, or
// hostname + path). Exceptions live here rather than as ifs inside the checks,
// so each one is written down once, with its reason, where the next pass will
// see it.
export interface PageAuditException {
  // The address is not a website (an API Worker): it is not fetched at all and
  // every page check reads n/a with this reason.
  notASite?: string;
  // An alias kept on purpose: canonical and sitemap URLs should name this
  // host instead of the page's own.
  canonicalHost?: string;
  // Checks that do not apply here on purpose, each with its reason.
  skip?: Partial<Record<PageCheckId, string>>;
}
export interface BeaconConfig {
  githubUser: string;
  projects: ProjectConfig[];
  sites: SiteConfig[];
  dashboardTitle: string;
  // The one address search engines should credit, e.g. "https://beacon.example.com".
  // A Worker on a custom domain still answers on its *.workers.dev address, so
  // without this every page exists twice. Omit to use whatever origin the
  // request arrived on.
  canonicalOrigin?: string;
  // Absolute URL of the image link previews show (og:image). Omit for none.
  ogImage?: string;
  // Homepage exceptions. Targets come from zone hosts and project homepages.
  pageAudit: Record<string, PageAuditException>;
  // Selected articles on those sites. Optionally verify the same paths on a
  // previous host still redirect directly to the articles.
  contentSamples?: Record<string, { paths: string[]; previousHost?: string }>;
}
export const CONFIG: BeaconConfig = {
  githubUser: "Defiabell",
  dashboardTitle: "Defiabell / beacon",
  canonicalOrigin: "https://beacon.defiabell.com",
  ogImage: "https://raw.githubusercontent.com/Defiabell/beacon/main/docs/social-preview.png",
  pageAudit: {
    // Both answer JSON, not HTML (reference: agent-workspace memory
    // reference_defiabell_domain). Listed so the audit spends no subrequests on
    // them; the page checks would also reach n/a on their own from the
    // content-type, one fetch later.
    "screen-coach.defiabell.com": { notASite: "API Worker（screen-coach 试用许可接口），不是网站" },
    "comments.defiabell.com": { notASite: "API Worker（博客评论接口 tingfeng-comments），不是网站" },
    // Alias of the portal kept on purpose; it serves the same page with
    // canonical https://defiabell.com/ (set 2026-10-20) and robots pointing at
    // the apex sitemap. Pointing elsewhere is the point, not a defect.
    "island.defiabell.com": { canonicalHost: "defiabell.com" }
  },
  contentSamples: {
    "kin.defiabell.com": { paths: ["/kin/whale-hippo/", "/kin/shiitake-cat/"] },
    "glyphs.defiabell.com": { paths: ["/u9a6c/", "/u6c34/"] },
    "mythmesh.defiabell.com": {
      paths: [
        "/themes/shanhaijing/chenghuang/", "/themes/shanhaijing/qiongqi/", "/themes/shanhaijing/dangkang/",
        "/themes/xiyouji/erlangshen/", "/themes/xiyouji/shawujing/"
      ]
    },
    "chronicle.defiabell.com": {
      paths: ["/e/pp-luxun-nahan/", "/e/f-bianyifang/", "/e/c-castiglione-1715/", "/c/kaifeng/"],
      previousHost: "fangzhi.defiabell.com"
    }
  },
  projects: [
    // Build artifacts only (source lives in the private nightide-src); the
    // LICENSE is a deliberate all-rights-reserved notice, not an oversight.
    { name: "nightide", repo: "Defiabell/nightide", tags: ["game", "web", "zh", "en"], homepage: "https://defiabell.github.io/nightide/", licensePolicy: "all-rights-reserved" },
    { name: "day-monitor", repo: "Defiabell/day-monitor", tags: ["macos", "tool", "ai", "en"], homepage: "https://defiabell.github.io/day-monitor/" },
    { name: "shotsync", repo: "Defiabell/shotsync", tags: ["selfhosted", "tool", "web", "en"], homepage: "https://shotsync-demo.defiabell.com" },
    { name: "screen-coach", repo: "Defiabell/screen-coach", tags: ["macos", "tool", "ai", "zh"], homepage: "https://screen-coach.defiabell.com" },
    { name: "shiling", repo: "Defiabell/shiling", tags: ["game", "web", "zh"], homepage: "https://food-spirits.defiabell.com" },
    { name: "yixi", repo: "Defiabell/yixi", tags: ["selfhosted", "tool", "web", "en"], homepage: "https://breathe.defiabell.com" },
    { name: "geshuo", repo: "Defiabell/geshuo", tags: ["web", "zh", "ai"], homepage: "https://crosstalk.defiabell.com" },
    // No homepage: it ships as a downloadable app, not a site, and the homepage
    // check treats an absent configHomepage as "na" rather than a todo.
    // Tagged zh (not en) for the same reason screen-coach is — the README is
    // bilingual but the UI is Chinese, and the tag drives channel suggestions,
    // so claiming en here would keep proposing Show HN / Console.dev.
    { name: "reading-room", repo: "Defiabell/reading-room", tags: ["macos", "tool", "zh"] },
    { name: "beacon", repo: "Defiabell/beacon", tags: ["tool", "web", "selfhosted", "en"], homepage: "https://beacon.defiabell.com" },
    // Public since 2026-10-19; the other autumn sites (randeng, kaogu, lost,
    // fanyi, shouye) live in private repos, so they only appear as hosts below.
    { name: "yilian", repo: "Defiabell/yilian", tags: ["web", "zh", "tool"], homepage: "https://workout.defiabell.com" }
  ],
  // siteTag (not site_token) — the internal id RUM's GraphQL filters on.
  sites: [
    { name: "听风闲语 + 夜潮", host: "defiabell.github.io", siteTag: "679daf9b94fa433aa14020d7a40caf1b" },
    { name: "英文站", host: "defiabell.pages.dev", siteTag: "642a79a267904b0dbc59a7d712a0d32e" },
    { name: "mythmesh", host: "mythmesh.pages.dev", siteTag: "79f96ab6a4fb4226affa009174c939ff" },
    { name: "食灵", host: "shiling.pages.dev", siteTag: "53be0dd64f2a46faa726fac13eb404a6" },
    // Zone-level site created 2026-10-20 with the defiabell.com domain: one tag,
    // auto-injected on every *.defiabell.com host. The old pages.dev /
    // workers.dev addresses above keep their own manual tags, so the two sets
    // never overlap. `hosts` is the current subdomain map (reference:
    // agent-workspace memory reference_defiabell_domain); www is left out on
    // purpose — it 301s to the apex and only produces a stray row now and then.
    {
      name: "defiabell.com（全域）", host: "defiabell.com", siteTag: "2f684bb019964ffda60ebf040fcb010a",
      hosts: [
        "defiabell.com", "island.defiabell.com", "workout.defiabell.com", "breathe.defiabell.com",
        "mythmesh.defiabell.com", "crosstalk.defiabell.com", "food-spirits.defiabell.com", "gulliver.defiabell.com",
        "shotsync-demo.defiabell.com", "beacon.defiabell.com", "screen-coach.defiabell.com", "comments.defiabell.com",
        // Added 2026-10-29: the late-October launches (private repos, sites only).
        "lantern.defiabell.com", "relics.defiabell.com", "lost.defiabell.com", "translate.defiabell.com", "nightwatch.defiabell.com",
        // Added 2026-11-19: 离谱专利馆 (private repo Defiabell/zhuanli, Pages project zhuanli).
        "patents.defiabell.com",
        // Added 2026-11-19: 烟花 (private repo Defiabell/yanhua, Pages project yanhua).
        "fireworks.defiabell.com",
        // Added 2026-11-19: 一堆火 (private repo Defiabell/huo, Pages project huo; was demo-fire.pages.dev).
        "campfire.defiabell.com",
        "chronicle.defiabell.com", "rain.defiabell.com",
        "glyphs.defiabell.com", "kin.defiabell.com", "homeward.defiabell.com",
        "minute.defiabell.com", "vision.defiabell.com", "illusion.defiabell.com", "sky.defiabell.com"
        // 2026-12-05: the last five pinyin hosts got English names too. From
        // 2026-12-08 fangzhi, tingyu, kaogu and fanyi 301 to the new hosts through
        // `subdomain-redirects` like the fifteen below; yixi still serves the same pages as
        // breathe (iOS Shortcuts call it directly) and canonicalises to it.
        // 2026-12-04: fifteen pinyin subdomains were renamed to English words (patents, campfire,
        // fireworks, workout, crosstalk, food-spirits, lantern, nightwatch above). The old hosts
        // 301 to the new ones through the Worker `subdomain-redirects`; their history stays in
        // site_daily under the old names.
      ]
    }
  ]
};
