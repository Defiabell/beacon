// Reads signed-in dashboards locally. Only the allowlisted aggregate fields leave the browser.
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";

export function portalParsers() {
  const result = [];
  function metric(raw) {
    const text = String(raw).trim();
    return /^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?%?$/.test(text) ? Number(text.replace(/[,%]/g, "")) : undefined;
  }
  function record(game, platform, day, values) {
    const metrics = {};
    for (const [key, raw] of Object.entries(values)) {
      const value = metric(raw);
      if (value === undefined) continue;
      if (["ctr", "d1", "d1Avg7"].includes(key) && (!String(raw).endsWith("%") || value > 100)) continue;
      metrics[key] = value;
    }
    if (Object.keys(metrics).length) result.push({ game, platform, day, metrics });
  }
  return {
    result,
    current(game, day, label) {
      record(game, "xhs", day, { usersTotal: label.match(/^([\d,]+)人使用$/)?.[1] });
    },
    detail(game, text) {
      const summary = text.split("小工具数据详情").at(-1).replace(/\s+/g, " ");
      const [header, rows] = summary.split("每日明细");
      if (!header.includes("近7日均值") || !rows?.includes("日期 次日留存率 使用次数 使用人数 累计使用人数"))
        return;
      const daily = [...rows.matchAll(/(\d{4}-\d{2}-\d{2}) (\S+) (\S+) (\S+) (\S+)(?= |$)/g)];
      const latest = daily
        .map((m) => m[1])
        .sort()
        .at(-1);
      for (const [, day, d1, uses, active, usersTotal] of daily) {
        const totals =
          day === latest
            ? {
                d1Avg7: header.match(/次日留存率 (\S+) 近7日均值/)?.[1],
                usesTotal: header.match(/累计使用次数 (\S+)/)?.[1],
              }
            : {};
        record(game, "xhs", day, { active, uses, d1, usersTotal, ...totals });
      }
    },
    notes(day, table) {
      const [headers, ...rows] = table;
      if (!headers?.length || headers[0] !== "笔记基础信息") return;
      const columns = {
        impressionsTotal: "曝光",
        viewsTotal: "观看",
        ctr: "封面点击率",
        likesTotal: "点赞",
        commentsTotal: "评论",
        savesTotal: "收藏",
      };
      // Each series follows one specific post, never the sum of arbitrary title matches.
      const posts = { reborn: "投胎成动物，你能活到老吗？", mendel: "💙孟德尔的秘密花园，今日营业中！" };
      for (const [game, title] of Object.entries(posts)) {
        const matches = rows.filter((row) => row.length === headers.length && row[0].split("\n")[0] === title);
        if (matches.length !== 1) continue;
        record(
          game,
          "note",
          day,
          Object.fromEntries(
            Object.entries(columns).map(([key, name]) => [key, matches[0][headers.indexOf(name)]]),
          ),
        );
      }
    },
    itch(game, day, text) {
      const stats = text
        .split("\nDaily\n")[0]
        .split("\n")
        .map((line) => line.trim());
      if (!stats.includes("7d Impressions")) return;
      const read = (name) => stats[stats.indexOf(name) - 1];
      record(game, "itch", day, {
        impressions7: read("7d Impressions"),
        viewsTotal: read("Views"),
        ctr: read("CTR"),
        playsTotal: read("Browser Plays"),
      });
    },
    gamepix(day, text) {
      const m = text.replace(/\s+/g, " ").match(/Last 30 Day Total ([\d,]+) Game Played ([\d,.]+) € Revenues/);
      if (m) record("all", "gamepix", day, { plays30: m[1], revenue30: m[2] });
    },
  };
}

async function collect(space, parsers) {
  const task = await createTaskSpace(space);
  const day = new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
  const skipped = [];
  async function attempt(label, run) {
    const count = () =>
      parsers.result.filter(
        (row) => label.startsWith(row.platform) && (!label.includes("/") || label.endsWith("/" + row.game)),
      ).length;
    const before = count();
    try {
      const found = await run();
      if (found === false || (!found && before === count())) skipped.push(label);
    } catch {
      if ((await listTaskSpaces()).find((t) => t.name === space)?.ownership !== "agent")
        throw Error("Control returned");
      skipped.push(label);
    }
  }
  async function xhs(page) {
    const url = "https://creator.xiaohongshu.com/new/red-app";
    const games = {
      shelter: "末世避难所",
      reborn: "投胎成动物",
      catflash: "全员睁眼",
      mendel: "孟德尔的秘密花园",
    };
    const buttons = 'button[aria-label*="详细数据"]';
    await page.goto(url);
    await page.waitForSelector(buttons);
    if (!(await page.evaluate(() => document.body.innerText.split("\n").includes("Defiabell")))) return false;
    const counts = await page.evaluate(
      (selector) =>
        Object.fromEntries(
          Array.from(document.querySelectorAll(selector), (el) => [
            el.getAttribute("aria-label"),
            el.innerText.trim(),
          ]),
        ),
      buttons,
    );
    let opened = false;
    for (const [game, name] of Object.entries(games)) {
      const label = "查看" + name + "的详细数据";
      if (!counts[label]) {
        skipped.push("xhs/" + game);
        continue;
      }
      parsers.current(game, day, counts[label]);
      if (counts[label] === "0人使用") continue;
      await attempt("xhs/detail/" + game, async () => {
        if (opened) await page.goto(url);
        opened = true;
        const target = 'button[aria-label="' + label + '"]';
        await page.waitForSelector(target);
        if (!(await page.snapshot({ scope: "full_page" })).includes(label)) return false;
        await page.click(target);
        await page.waitForFunction(() => /每日明细[\s\S]*\d{4}-\d{2}-\d{2}/.test(document.body.innerText));
        parsers.detail(game, await page.evaluate(() => document.body.innerText));
      });
    }
    return Object.keys(counts).length > 0;
  }
  async function notes(page) {
    await page.goto("https://creator.xiaohongshu.com/statistics/data-analysis");
    await page.waitForFunction(
      () => document.querySelector("tr td") && document.body.innerText.includes("发布于"),
    );
    if (!(await page.evaluate(() => document.body.innerText.split("\n").includes("Defiabell")))) return false;
    parsers.notes(
      day,
      await page.evaluate(() =>
        Array.from(document.querySelectorAll("tr"), (tr) => Array.from(tr.cells, (td) => td.innerText.trim())),
      ),
    );
  }
  async function itch(page) {
    for (const [game, id] of Object.entries({
      homeward: 5683301,
      reborn: 5683334,
      catflash: 5681600,
      sleepcats: 5619209,
    })) {
      await attempt("itch/" + game, async () => {
        await page.goto("https://itch.io/game/summary/" + id);
        if (new URL(await page.url()).pathname !== "/game/summary/" + id) return false;
        parsers.itch(game, day, await page.evaluate(() => document.body.innerText));
      });
    }
  }
  async function gamepix(page) {
    await page.goto("https://my.gamepix.com/dashboard");
    await page.waitForFunction(
      () => {
        const text = document.body.textContent.replace(/\s+/g, " ");
        return (
          /Last 30 Day Total [\d,]+ Game Played [\d,.]+ € Revenues/.test(text) &&
          (text.includes("No data to display") || /Total [1-9][\d,]* Game Played/.test(text))
        );
      },
      undefined,
      { timeout: 20000 },
    );
    const overview = await page.evaluate(() => document.body.textContent);
    await page.goto("https://my.gamepix.com/games");
    await page.waitForFunction(
      () =>
        /Home\s+by\s+Dusk/.test(document.body.textContent) &&
        /Born\s+Again.+Animal\s+Life/.test(document.body.textContent),
      undefined,
      { timeout: 12000 },
    );
    parsers.gamepix(day, overview);
  }
  const pages = [task.page("p1"), await task.newPage(), await task.newPage(), await task.newPage()];
  await Promise.all([
    attempt("xhs", () => xhs(pages[0])),
    attempt("note", () => notes(pages[1])),
    itch(pages[2]),
    attempt("gamepix", () => gamepix(pages[3])),
  ]);
  console.log("BEACON_PORTALS " + JSON.stringify({ rows: parsers.result, skipped }));
}

function runBrowser(input) {
  const result = spawnSync("ego-browser", ["nodejs"], {
    input,
    encoding: "utf8",
    timeout: 105000,
    stdio: ["pipe", "pipe", "pipe"],
  });
  if (result.status !== 0) throw Error("Browser failed");
  return result.stdout + "\n" + result.stderr;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const name = JSON.stringify("Beacon private portal metrics");
  try {
    const out = runBrowser(
      "const run=" + collect.toString() + ";await run(" + name + ", (" + portalParsers.toString() + ")())",
    );
    const line = out.split("\n").find((s) => s.startsWith("BEACON_PORTALS "));
    if (!line) throw Error("No response");
    const { rows, skipped } = JSON.parse(line.slice("BEACON_PORTALS ".length));
    runBrowser("const task=await useTaskSpace(" + name + ");await task.finish({keep:[]})");
    if (skipped.length) console.error("Skipped portal data (session or page changed)", skipped.join(", "));
    console.log(JSON.stringify(rows));
    if (!rows.length) process.exitCode = 1;
  } catch {
    console.error("Portal read unavailable. Check ego-browser and task control.");
    console.log("[]");
    process.exitCode = 1;
  }
}
