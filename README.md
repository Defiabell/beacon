English | [简体中文](README.zh-CN.md)

# beacon

A growth engine for your side projects — self-hosted on Cloudflare's free tier. beacon watches GitHub traffic/stars and the posts you've made about a project, tells you which channels you haven't posted to yet, and audits every tracked repo's README/topics/license against a public-facing checklist — then turns whatever's missing into a todo.

<!-- TODO: add ![beacon overview](docs/screenshot.png) once the "/" overview page is deployed and has real data -->

## What it is

beacon is a single **Cloudflare Worker + D1 database**, organized around three layers:

- **Measure** — a daily collection schedule (GitHub at 01:00 UTC, posts at 01:10, analytics at 01:20; see `wrangler.toml`) pulls each tracked repo's GitHub traffic/clones/star history (`src/collect/github.ts`), refreshes metrics for every post you've registered on V2EX/LinuxDO/Hacker News/Reddit/GitHub issues & PRs (`src/collect/posts.ts`), reads this Cloudflare account's own request counts for every Worker (`src/collect/cloudflare.ts`) and every Pages project's Functions (`src/collect/pages.ts` — a separate GraphQL dataset and REST project lookup, since Pages Functions traffic is invisible to the Worker one), pulls RUM pageviews **and per-referrer pageloads** for the sites you list in `src/config.ts` (`src/collect/rum.ts` — the referrer split is what makes AI answer engines measurable, see below), and — optionally — daily pageviews from a GoatCounter site (`src/collect/goatcounter.ts`).
- **Discover** — a repo exposure audit (`src/audit/checks.ts`) runs 10 checks per tracked repo (description length, ≥3 topics, LICENSE present, English intro in the README, screenshot/GIF in the README, release assets for macOS projects, no broken README links, custom social-preview image, homepage synced, and — for a project whose homepage is an HTML page (an API-only Worker root is n/a) — that `/robots.txt`, the sitemap it declares and `/llms.txt` are served as real files: a 2xx with a `text/html` content-type is a SPA catch-all answering with the index page, a "fake 200" every crawler reads as "no such file"), and a channel-coverage matrix (`src/channels.ts`) scores each project against 17 launch channels (V2EX, LinuxDO, 少数派, Show HN, r/SideProject, itch.io, …) by tag overlap, so you can see at a glance where you haven't posted yet.
- **Discover, per site** — a page audit (`src/audit/page-checks.ts`) fetches the server HTML of every tracked site's homepage — each host of a zone-level Web Analytics site plus every project homepage, whether or not it has a public repo — and its sitemap, and checks what a crawler that does not run JavaScript gets: a `<title>` and meta description of sane length (measured in display width, a CJK character counting two), exactly one `<h1>`, a canonical on the site's own host, an `og:image` that answers 200 `image/*`, JSON-LD that parses, enough visible text to not be an empty SPA shell, and a sitemap that is non-empty with no query-string or off-host URLs. Deliberate exceptions (an API Worker that is not a site, an alias that canonicalises to its primary host, a check a site skips on purpose) are listed in `CONFIG.pageAudit` with their reasons. Results show on each site's `/s/<host>` page.
- **Article samples** — Add paths under a tracked hostname in `CONFIG.contentSamples` to check each article’s HTTP 200 HTML response with text beyond headings and controls, exact canonical, unique main heading, repeated paragraphs and pending editorial notes. Each path costs one GET. An optional `previousHost` costs one more GET per path to check that a 301 or 308 goes directly to the same path on the new site. Samples share the existing SEO schedule with homepage checks. The tests verify the request budget before deployment. Each page’s results and todos are saved in one D1 batch. A timeout leaves open todos unchanged. Removing a sample or its redirect probe hides its results and open audit actions from current views. The stored records and completion history stay intact.
- **Act** — every failed audit check and every high-scoring unposted channel becomes a row in `todos`, surfaced on the dashboard and via `/api/todos` — a concrete next action instead of just a report.

**Where traffic comes from, including AI answer engines (GEO).** Two classifiers share one surface list (`src/surfaces.ts`): GitHub's repo referrers and Cloudflare Web Analytics' `refererHost` for the sites. Both bucket referrers into AI answer engines (chatgpt.com, perplexity.ai, claude.ai, gemini.google.com, copilot.microsoft.com, grok.com, duck.ai, …; plus `bing.com/copilotsearch`, `x.com/i/grok` and `kagi.com/assistant` by referrer path), search, curation, community, RSS, code hosts and your own sites, and list anything unrecognised by name. The overview shows an "AI 引荐" count per site (7 days) and a site-wide breakdown (30 days); each project page lists every AI arrival to its homepage host per day. Known blind spots, by construction: a referrer never carries a query string, so Google AI Mode (`udm=50`) and DuckDuckGo's `?ia=chat` are indistinguishable from plain search and stay counted there; and a JS beacon only sees people who click through — AI crawlers that fetch pages without a browser are invisible here.

Everything is served by one Worker: a public SSR dashboard (`/`, `/trends`, `/p/:project`, `/matrix`, `/todos`, `/posts`, `/impact`) that anyone can read, plus the same `ADMIN_TOKEN`-gated write path exposed two ways — a JSON admin API for curl/scripts (`/api/admin/*`) and, once you log in at `/login` in a browser, real controls on the dashboard pages themselves (checkboxes, per-cell status pickers, a post-registration form — see "Browser login" below). Every GET response outside `/api/admin/*`, `/ui/*`, and `/login` also goes through the Workers Cache API — on a custom domain (not a bare `workers.dev` subdomain) this gives true edge caching in addition to the `max-age=60` browser cache; a logged-in request always skips that cache and gets a fresh, private render instead.

## Deploy your own (~5 min)

Prereqs: a Cloudflare account and Node 18+.

```bash
git clone https://github.com/Defiabell/beacon
cd beacon
npm install
npx wrangler login

# 1. create the D1 database (name must match wrangler.toml's database_name = "beacon")
npx wrangler d1 create beacon
# copy the returned `database_id` into wrangler.toml's [[d1_databases]] block —
# it ships with database_id = "placeholder-replace-after-d1-create"

# 2. apply the schema
npx wrangler d1 migrations apply beacon --remote

# 3. set the GitHub token — a fine-grained PAT scoped to just the repos you track:
#    - Administration: Read-only  (required by the traffic API — GET /repos/{owner}/{repo}/traffic/*
#      only works for a token with push/admin-level access to the repo)
#    - Contents: Read-only        (README and releases — basic repo metadata like
#      description/topics/license is covered by every token's built-in, non-optional
#      Metadata:Read permission)
# Star history backfill (POST /api/admin/backfill) is the one thing these two
# permissions do NOT cover. Measured against a real repo: the stargazers list
# returns 401 unauthenticated ("Requires authentication") and 403 to a
# fine-grained token carrying only the two permissions above ("Resource not
# accessible by personal access token"); a classic token with the `repo` scope
# returns 200. Daily collection is unaffected — the star count it records comes
# from the repo metadata endpoint, not the stargazers list — so backfill is
# optional, and only worth arranging once a repo actually has stars to recover.
npx wrangler secret put GITHUB_TOKEN

# 4. set the admin token — any long random string; it gates every /api/admin/* write
openssl rand -hex 24                  # generate one, copy it
npx wrangler secret put ADMIN_TOKEN   # paste it when prompted

# 5. point beacon at your own projects — edit src/config.ts,
#    replacing the sample entries with your GitHub repos + tags

# 6. deploy
npm run deploy
```

You also need a **workers.dev subdomain** (Dashboard → Workers & Pages, one-time) or a custom domain. After deploy you get `https://beacon.<your-subdomain>.workers.dev`.

Finally, seed history and run the first collection:

```bash
# backfills full star history per project from GitHub's stargazers API
curl -X POST https://beacon.<your-subdomain>.workers.dev/api/admin/backfill \
  -H "Authorization: Bearer <ADMIN_TOKEN>"

# Run each group separately; sources is required and groups cannot be mixed.
# Run each audit shard in a separate request.
curl -X POST "https://beacon.<your-subdomain>.workers.dev/api/admin/collect?sources=github" \
  -H "Authorization: Bearer <ADMIN_TOKEN>"
curl -X POST "https://beacon.<your-subdomain>.workers.dev/api/admin/collect?sources=posts" \
  -H "Authorization: Bearer <ADMIN_TOKEN>"
curl -X POST "https://beacon.<your-subdomain>.workers.dev/api/admin/collect?sources=goatcounter,cloudflare,pages,rum" \
  -H "Authorization: Bearer <ADMIN_TOKEN>"
curl -X POST "https://beacon.<your-subdomain>.workers.dev/api/admin/collect?sources=audit&shard=0" \
  -H "Authorization: Bearer <ADMIN_TOKEN>"
curl -X POST "https://beacon.<your-subdomain>.workers.dev/api/admin/collect?sources=audit&shard=1" \
  -H "Authorization: Bearer <ADMIN_TOKEN>"
# Page audit shards likewise (the response's seoShards says how many).
curl -X POST "https://beacon.<your-subdomain>.workers.dev/api/admin/collect?sources=seo&shard=0" \
  -H "Authorization: Bearer <ADMIN_TOKEN>"
```

Open `https://beacon.<your-subdomain>.workers.dev/` — the overview should now show stars/traffic for every project in `src/config.ts`.

The configuration uses one Cron Trigger: `0,10,20,25,30,35,40,45,50,55 1 * * *`. Routing uses the scheduled UTC time: GitHub at 01:00, posts at 01:10, analytics at 01:20, repo-audit shards 0/1/2 at 01:30/01:40/01:50, and page-audit shards 0/1/2/3 at 01:35/01:45/01:55/01:25. Each shard is a slice of the fleet that fits one invocation's 50-subrequest budget (`src/audit/run.ts`); the test suite fails if the shards outgrow the minutes listed in `src/schedule.ts`, or if that list drifts from `wrangler.toml`. The previous expressions remain accepted at their original times while trigger changes propagate. Each invocation has its own request budget. Metric windows cover the latest N complete UTC days, excluding today; Cloudflare and GoatCounter collection refreshes the last three complete days. Missing measurements return `null` and display as missing, not zero. Only confirmed empty days from successful collection become zero; partial coverage and source failures are marked explicitly.

## GoatCounter (optional)

beacon can also pull daily pageviews/visitors for a [GoatCounter](https://www.goatcounter.com/) site into the same dashboard (`src/collect/goatcounter.ts`):

```bash
npx wrangler secret put GOATCOUNTER_SITE    # your <site>.goatcounter.com code, e.g. "defiabell"
npx wrangler secret put GOATCOUNTER_TOKEN   # GoatCounter → Settings → API → generate a token
```

Leave both unset and the daily "goatcounter" collector step simply reports `{ok: true, error: "not configured"}` and skips — nothing else in beacon depends on it.

See [`docs/goatcounter.md`](docs/goatcounter.md) for the tracking snippet to embed on your own sites and how to verify it's sending hits.

## Browser login

`https://beacon.<subdomain>.workers.dev/login` — one password field. Enter the **same `ADMIN_TOKEN`** you generated above (there's only one token; it authenticates curl's `Authorization: Bearer` header and the browser's cookie identically). A wrong token re-renders the form with an error at `401`; a correct one sets an `HttpOnly; Secure; SameSite=Strict` cookie (`beacon_admin`, 90-day expiry) and redirects you to `/`.

Logged in, every dashboard page grows real write controls — no separate admin UI to navigate to:

- `/todos` — a real checkbox per row (submitting toggles open ↔ done)
- `/matrix` — each cell becomes a small form to set posted / planned / na
- `/posts` — a "＋ 登记帖子" panel to register a new post (url, project, optional title/publishedAt) — the same code path `POST /api/admin/posts` uses, including its metrics-deferred fallback

These are plain `<form method="post">` submissions (no JavaScript anywhere in the project) hitting `POST /ui/todo`, `/ui/post`, `/ui/channel` — thin wrappers that require the exact same `ADMIN_TOKEN` (header or cookie) as `/api/admin/*` and call the same underlying functions, then redirect back to the page you were on. Logged out, every page renders exactly as described above, plus a small "登录" (login) link in the header; logged in, that link becomes "登出" (logout), a one-click `POST /logout` that clears the cookie.

## Admin API

Every `/api/admin/*` route (and every `/ui/*` route backing the browser controls above) requires `Authorization: Bearer <ADMIN_TOKEN>` — or, for `/ui/*` specifically, the `beacon_admin` cookie set by `/login` works just as well.

**Register a post you published** — metrics are fetched immediately when possible; if the platform hiccups, the post is still saved and picked up by the next collection:

```bash
curl -X POST https://beacon.<subdomain>.workers.dev/api/admin/posts \
  -H "Authorization: Bearer $ADMIN_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"url": "https://news.ycombinator.com/item?id=12345678", "project": "shotsync", "title": "Show HN: shotsync", "publishedAt": "2026-07-15T09:00:00Z"}'
# -> 201 {"id": 7}
# or, if the platform's metrics API failed on this first try:
# -> 201 {"id": 7, "metrics": "deferred"}
```

`publishedAt` is optional (an ISO 8601 string) — omit it and the post is stored with no publish date, same as before.

**Mark a channel as posted / planned / not applicable:**

```bash
curl -X PUT https://beacon.<subdomain>.workers.dev/api/admin/channels \
  -H "Authorization: Bearer $ADMIN_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"project": "shotsync", "channelId": "show-hn", "status": "posted", "postId": 7}'
# -> 204 No Content
```

**Close (or reopen) a todo:**

```bash
curl -X PUT https://beacon.<subdomain>.workers.dev/api/admin/todos \
  -H "Authorization: Bearer $ADMIN_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"id": 3, "status": "done"}'
# -> 204 No Content
```

**Trigger a collection or backfill manually** (same routes used in the deploy steps above):

Each request must specify `sources`: run `github`, `posts`, `audit` and `seo` separately; any subset of `goatcounter,cloudflare,pages,rum` may run together. Omitted, empty, unknown, or cross-group selections return 400 before collecting. The deploy steps above show the full sequence. The response includes `auditShards` and `seoShards`; call each index from `shard=0` through the count minus one for `audit` and `seo` respectively.

```bash
curl -X POST "https://beacon.<subdomain>.workers.dev/api/admin/collect?sources=pages,rum" \
  -H "Authorization: Bearer $ADMIN_TOKEN"
# -> 200 {"reports":[{"source":"pages","ok":true},{"source":"rum","ok":true}],"auditShards":3,"seoShards":3,"ranShard":0}

curl -X POST "https://beacon.<subdomain>.workers.dev/api/admin/collect?sources=audit&shard=1" \
  -H "Authorization: Bearer $ADMIN_TOKEN"
# -> 200 {"reports":[{"source":"audit","ok":true}],"auditShards":3,"seoShards":3,"ranShard":1}

curl -X POST https://beacon.<subdomain>.workers.dev/api/admin/backfill \
  -H "Authorization: Bearer $ADMIN_TOKEN"
```

### Reading the data back

No token needed — these are public:

- `GET /` `/p/:project` `/matrix` `/todos` `/posts` `/impact` — the HTML dashboard
- `GET /trends?days=7|30|90` — every stored metric day by day: site pageviews and visits, repo views and clones, stars, Worker requests. Per-day column charts with a hover readout (CSS only, still no JavaScript), a small chart per site / repo / script, and the same numbers as a table. A day with no recorded row is drawn as a gap, never as zero
- `GET /robots.txt` `/sitemap.xml` `/llms.txt` — generated from the project config. Set `canonicalOrigin` (and optionally `ogImage`) in `src/config.ts` to your own address: every page then carries a description, a canonical URL and link-preview tags that point there, including when it is reached through the `*.workers.dev` address
- `GET /s/:host?days=7|30|90` — one site day by day, with where each day's visitors came from (Cloudflare referrers per day; the day's top referrers are in the bar's hover readout). A subdomain of a zone-level site is tracked from its first pageload on, without a config change, and its quiet days are stored as zeros
- `GET /api/overview` `/api/trends?days=` `/api/site/:host?days=` `/api/matrix` `/api/posts` `/api/impact` `/api/health` `/api/todos?status=open|done` `/api/project/:name` — the same data as JSON

## Development

```bash
npm test          # vitest run — full suite (Vitest + @cloudflare/vitest-pool-workers)
npm run typecheck # tsc --noEmit (src) + tsc -p test --noEmit
npm run dev       # wrangler dev — local dev server
```

## License

[MIT](LICENSE)
