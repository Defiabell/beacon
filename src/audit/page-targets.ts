import { CONFIG, type BeaconConfig } from "../config";
import type { PageTarget } from "./page-checks";

// hostname, plus the path for a homepage that lives under one: the two GitHub
// Pages projects share defiabell.github.io and are different pages.
function pageKey(u: URL): string {
  return u.hostname.toLowerCase() + u.pathname.replace(/\/+$/, "");
}

// Every page the audit looks at: each host a zone-level site declares (the
// defiabell.com subdomains — most are private-repo sites that the repo audit
// never sees), then each project homepage not already covered. Derived from
// the config rather than listed, so a new subdomain or project is audited the
// day it is added. Deterministic order, so shards are stable from day to day.
//
// The pre-zone *.pages.dev / *.workers.dev / github.io site entries are not
// included as hosts: those addresses are kept reachable on purpose as aliases
// of the defiabell.com ones, and their pages correctly canonicalise away from
// themselves. *.workers.dev is unreachable from inside a Worker anyway (see
// isWorkersDevHosted in ./run.ts).
export function pageAuditTargets(config: BeaconConfig = CONFIG): PageTarget[] {
  const urls: string[] = [];
  for (const site of config.sites) for (const host of site.hosts ?? []) urls.push(`https://${host}/`);
  for (const p of config.projects) if (p.homepage) urls.push(p.homepage);
  const seen = new Set<string>();
  const targets: PageTarget[] = [];
  for (const raw of urls) {
    let u: URL;
    try {
      u = new URL(raw);
    } catch {
      continue;
    }
    const host = u.hostname.toLowerCase();
    if (!host.includes(".") || host === "workers.dev" || host.endsWith(".workers.dev")) continue;
    const key = pageKey(u);
    if (seen.has(key)) continue;
    seen.add(key);
    const exception = config.pageAudit[key] ?? {};
    targets.push({ key, url: u.href, expectedHost: (exception.canonicalHost ?? host).toLowerCase(), exception });
  }
  for (const [host, { paths, previousHost }] of Object.entries(config.contentSamples ?? {})) {
    if (!seen.has(host) || config.pageAudit[host]?.notASite) continue;
    for (const path of paths) {
      const u = new URL(path, `https://${host}/`);
      if (u.origin !== `https://${host}` || u.pathname !== path || path === "/") {
        throw new Error(`expected an article path on ${host}, got ${path}`);
      }
      const key = pageKey(u);
      if (seen.has(key)) continue;
      seen.add(key);
      const previousUrl = previousHost ? `https://${previousHost}${path}` : undefined;
      targets.push({ key, url: u.href, expectedHost: host, exception: {}, content: { previousUrl } });
    }
  }
  return targets;
}
