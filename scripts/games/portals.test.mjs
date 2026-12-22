import test from "node:test";
import assert from "node:assert/strict";
import { portalParsers } from "./portals.mjs";

const date = "2026-08-03";

test("XHS daily users and current uniques stay separate, zero is explicit", () => {
  const p = portalParsers();
  p.current("shelter", date, "5,012人使用");
  p.current("catflash", date, "0人使用");
  p.current("reborn", date, "3万+人使用");
  p.detail(
    "shelter",
    "基础数据 次日留存率 13% 近7日均值 累计使用次数 9,012\n3.每日明细\n日期 次日留存率 使用次数 使用人数 累计使用人数\n2026-08-02 -- 12 8 5011\n2026-08-01 0% 4 3 5006",
  );
  assert.deepEqual(p.result, [
    { game: "shelter", platform: "xhs", day: date, metrics: { usersTotal: 5012 } },
    { game: "catflash", platform: "xhs", day: date, metrics: { usersTotal: 0 } },
    {
      game: "shelter",
      platform: "xhs",
      day: "2026-08-02",
      metrics: { usersTotal: 5011, usesTotal: 9012, d1Avg7: 13, active: 8, uses: 12 },
    },
    {
      game: "shelter",
      platform: "xhs",
      day: "2026-08-01",
      metrics: { usersTotal: 5006, active: 3, uses: 4, d1: 0 },
    },
  ]);
});

test("notes follow named columns, skipping unrelated or ambiguous titles", () => {
  const p = portalParsers();
  const row = ["投胎成动物，你能活到老吗？\n发布于2026-01-01", "1,234", "8.5%", "23", "0", "—"];
  const head = ["笔记基础信息", "曝光", "封面点击率", "观看", "点赞", "收藏"];
  p.notes(date, [head, ["other", ...row.slice(1)], row]);
  p.notes(date, [head, row, row]);
  assert.deepEqual(p.result, [
    {
      game: "reborn",
      platform: "note",
      day: date,
      metrics: { impressionsTotal: 1234, viewsTotal: 23, ctr: 8.5, likesTotal: 0 },
    },
  ]);
});

test("itch optional plays do not come from chart ticks and GamePix is account-wide", () => {
  const p = portalParsers();
  p.itch("homeward", date, "Dashboard\n5\nViews\n50\n7d Impressions\n9%\nCTR\nDaily\n2\nBrowser Plays");
  p.gamepix(date, "Last 30 Day Total 19 Game Played 0.47 € Revenues");
  p.gamepix(date, "Last 30 Day Total 19 Game Played 0.47 $ Revenues");
  assert.deepEqual(p.result, [
    { game: "homeward", platform: "itch", day: date, metrics: { viewsTotal: 5, ctr: 9, impressions7: 50 } },
    { game: "all", platform: "gamepix", day: date, metrics: { plays30: 19, revenue30: 0.47 } },
  ]);
});
