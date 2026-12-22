// Read-only local collector. Only daily numeric aggregates leave the browser.
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";

export function parseTable(snapshot, kind) {
  const columns = {
    traffic: ["活跃用户", "访问次数", "注册用户", "累计注册用户", "人均访问次数", "人均停留时长 (秒)"],
    retention: ["次日留存率 (%)", "三日留存率 (%)", "七日留存率 (%)"],
    ads: ["单日收入 (元)", "累计收入 (元)", "点击", "曝光", "点击率 (%)"],
  }[kind];
  const cells = [...snapshot.matchAll(/^\s*text "([^"\n]+)"\s*$/gm)].map((m) => m[1].trim());
  const header = cells.findIndex(
    (c, i) => c === "日期" && columns.every((column, j) => cells[i + j + 1] === column),
  );
  const rows = {};
  if (header < 0) return rows;
  for (let i = header + columns.length + 1; /^\d{4}-\d{2}-\d{2}$/.test(cells[i]); i += columns.length + 1) {
    const day = cells[i];
    const vals = cells.slice(i + 1, i + 1 + columns.length).map((v) => {
      if (["/", "-", "--", "—"].includes(v)) return null;
      if (!/^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(v)) return NaN;
      return Number(v.replaceAll(",", ""));
    });
    if (vals.length !== columns.length || vals.some(Number.isNaN)) continue;
    rows[day] = vals;
  }
  return rows;
}

export function buildRows({ traffic, activeRetention, registration, ads }, yesterday) {
  const days = Object.keys(traffic)
    .filter((day) => day <= yesterday)
    .sort();
  // Only accept a refreshed cohort, never the active-user retention shown by default.
  const changed = days.some(
    (day) => registration[day] && activeRetention[day] && registration[day][0] !== activeRetention[day][0],
  );
  return days.flatMap((day) => {
    const [active, visits, newUsers, usersTotal, , seconds] = traffic[day];
    const [, revenueTotal, adClicks, adShows] = ads[day] ?? [];
    const metrics = { active, visits, newUsers, usersTotal, seconds, revenueTotal, adClicks, adShows };
    const d1 = registration[day]?.[0];
    // The next day's traffic must be available. Check the rounded rate against the cohort size.
    const next = new Date(Date.parse(day) + 86400000).toISOString().slice(0, 10);
    if (
      changed &&
      next <= yesterday &&
      traffic[next] &&
      activeRetention[day] &&
      newUsers > 0 &&
      d1 != null &&
      d1 <= 100 &&
      Math.abs((Math.round((newUsers * d1) / 100) * 100) / newUsers - d1) <= 0.00501
    ) {
      metrics.d1 = d1;
    }
    for (const key in metrics) if (metrics[key] == null) delete metrics[key];
    return Object.keys(metrics).length ? [{ game: "doomsday", platform: "wx", day, metrics }] : [];
  });
}

async function readDashboard(task, parseTable) {
  const home = task.page("p1");
  const full = (p) => p.snapshot({ scope: "full_page" });
  await home.goto("https://mp.weixin.qq.com/");
  await home
    .waitForFunction(() => document.body.textContent.includes("末日生存指南当前登录"), undefined, {
      timeout: 8000,
    })
    .catch(() => {});
  if (
    !(await full(home)).includes('text "基础数据"') ||
    !(await home.evaluate(() => document.body.textContent.includes("末日生存指南当前登录")))
  ) {
    return null;
  }

  const receipt = await home.click('text="基础数据"');
  const p = receipt.popups[0] ? task.page(receipt.popups[0].label) : home;
  await p.waitForSelector('text="访问分析"');
  if (new URL(await p.url()).origin !== "https://mp.weixin.qq.com" || !(await full(p)).includes('text "访问分析"'))
    return null;

  async function expand(kind, index) {
    await p.waitForSelector('text="↓展开详细数据" >> nth=' + index);
    if (!(await full(p)).includes('text "↓展开详细数据"')) return {};
    const target = 'text="↓展开详细数据" >> nth=' + index;
    try {
      await p.click(target, { timeout: 1200 });
    } catch (error) {
      if (!error.message.includes("intercepts pointer events")) throw error;
      // The floating messages icon sometimes covers the last table's disclosure.
      if (!(await p.snapshot()).includes('text "↓展开详细数据"')) throw error;
      await p.evaluate(() => window.scrollBy(0, -100));
      await p.click(target);
    }
    return readTable(kind);
  }

  async function readTable(kind, previous) {
    const deadline = Date.now() + 4000;
    do {
      const table = parseTable(await full(p), kind);
      if (Object.keys(table).length && JSON.stringify(table) !== JSON.stringify(previous)) return table;
    } while (Date.now() < deadline);
    return {};
  }

  await p.click('text="访问分析"');
  await p.waitForSelector('text="访问趋势"');
  const traffic = await expand("traffic", 0);
  const activeRetention = await expand("retention", 1);
  let registration = {};
  const snapshot = await full(p);
  if (
    snapshot.includes('text "用户留存趋势"') &&
    Object.keys(activeRetention).length &&
    snapshot.match(/text "注册用户"/g)?.length === 3 &&
    snapshot.indexOf('text "用户留存趋势"') < snapshot.lastIndexOf('text "注册用户"')
  ) {
    await p.click('text="注册用户" >> nth=3');
    registration = await readTable("retention", activeRetention);
  }
  await p.click('text="收入分析"');
  await p.waitForSelector('text="广告收入趋势"');
  const ads = await expand("ads", 1);
  return { traffic, activeRetention, registration, ads };
}

function collect() {
  function run(input) {
    const r = spawnSync("ego-browser", ["nodejs"], {
      input,
      encoding: "utf8",
      timeout: 55000,
      stdio: ["pipe", "pipe", "pipe"],
    });
    if (r.status !== 0) throw Error("Browser unavailable");
    return r.stdout + "\n" + r.stderr;
  }
  const name = "Beacon 微信小游戏统计";
  const result = run(`
    const task = await createTaskSpace(${JSON.stringify(name)});
    const data = await (${readDashboard})(task, ${parseTable});
    console.log("WX_DATA=" + JSON.stringify(data));
  `);
  const payload = result.split("\n").find((line) => line.startsWith("WX_DATA="));
  if (!payload) throw Error("No browser data");
  const data = JSON.parse(payload.slice(8));
  run(`const task = await useTaskSpace(${JSON.stringify(name)}); await task.finish({keep: []});`);
  const yesterday = new Date(Date.now() - 16 * 3600000).toISOString().slice(0, 10);
  return data ? buildRows(data, yesterday) : [];
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const rows = collect();
    if (!rows.length) console.error("wx: dashboard unavailable or account mismatch");
    else if (!rows.some((r) => r.metrics.d1 != null)) console.error("wx: no verified registration retention");
    console.log(JSON.stringify(rows));
  } catch {
    console.error("wx: could not read WeChat dashboard");
    console.log("[]");
    process.exitCode = 1;
  }
}
