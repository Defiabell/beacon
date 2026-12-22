import { test } from "node:test";
import assert from "node:assert/strict";
import { buildRows, parseTable } from "./wechat.mjs";

const snapshot = (cells) => cells.map((c) => '    text "' + c + '"').join("\n");
const traffic = parseTable(
  snapshot([
    "日期",
    "活跃用户",
    "访问次数",
    "注册用户",
    "累计注册用户",
    "人均访问次数",
    "人均停留时长 (秒)",
    "2026-01-03",
    "24",
    "48",
    "10",
    "1,234",
    "2",
    "16",
    "2026-01-02",
    "21",
    "42",
    "5",
    "1,224",
    "2",
    "12",
    "2026-01-01",
    "22",
    "44",
    "7",
    "1,219",
    "2",
    "13",
  ]),
  "traffic",
);
const ads = parseTable(
  snapshot([
    "日期",
    "单日收入 (元)",
    "累计收入 (元)",
    "点击",
    "曝光",
    "点击率 (%)",
    "2026-01-03",
    "/",
    "1.24",
    "/",
    "/",
    "0",
    "2026-01-02",
    "0.11",
    "1.24",
    "0",
    "18",
    "0",
  ]),
  "ads",
);
const rates = (a, b) =>
  parseTable(
    snapshot([
      "日期",
      "次日留存率 (%)",
      "三日留存率 (%)",
      "七日留存率 (%)",
      "2026-01-03",
      "0",
      "0",
      "0",
      "2026-01-02",
      a,
      "0",
      "0",
      "2026-01-01",
      b,
      "0",
      "0",
    ]),
    "retention",
  );
const read = (registration, activeRetention = rates(33.33, 50)) =>
  buildRows({ traffic, registration, activeRetention, ads }, "2026-01-03");

test("daily metrics keep zeros, skip unavailable cells and immature cohorts", () => {
  const rows = read(rates(0, 14.29));
  assert.equal(rows.length, 3);
  assert.equal(rows[0].metrics.d1, 14.29);
  assert.deepEqual(rows[1], {
    game: "doomsday",
    platform: "wx",
    day: "2026-01-02",
    metrics: {
      active: 21,
      visits: 42,
      newUsers: 5,
      usersTotal: 1224,
      seconds: 12,
      d1: 0,
      revenueTotal: 1.24,
      adClicks: 0,
      adShows: 18,
    },
  });
  assert.deepEqual(rows[2].metrics, {
    active: 24,
    visits: 48,
    newUsers: 10,
    usersTotal: 1234,
    seconds: 16,
    revenueTotal: 1.24,
  });
});

test("no retention on stale or inconsistent cohort data", () => {
  for (const rows of [read({}, {}), read(rates(20, 0), rates(20, 0)), read(rates(3, 17))])
    assert.ok(rows.every((row) => !("d1" in row.metrics)));
});

test("never assign unrecognized headers or malformed cells", () => {
  assert.deepEqual(parseTable(snapshot(["日期", "新用户", "2026-01-01", "3"]), "traffic"), {});
  assert.deepEqual(
    parseTable(
      snapshot(["日期", "次日留存率 (%)", "三日留存率 (%)", "七日留存率 (%)", "2026-01-02", "unknown", "0", "0"]),
      "retention",
    ),
    {},
  );
});
