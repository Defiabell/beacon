# 游戏经营

登录 Beacon 后访问 `/games`。私有页面绕过共享缓存，不出现在公开 API 和站点地图中。页面不加载外部脚本、图片或字体。游戏与渠道在 `src/games/data.ts` 中登记。真实报表、令牌、浏览器会话和离线副本都应留在仓库外。

## 数据来源

- 个人站的浏览和访问直接读 `site_daily`。UTC 01:05 的独立任务读取 Analytics Engine 的 `world_actions` 最近七个完整 UTC 日，仅展示有记录的事件。缺少上报的站点需在游戏侧接入事件。可复用现有 Cloudflare 账户配置，令牌须允许查询对应数据集。
- 可选的 `ITCH_API_KEY` 读取 [itch.io 游戏清单](https://itch.io/docs/api/serverside)，只同步登记过的作品及其累计浏览、下载和购买次数。无需配置此令牌也可使用本机后台采集浏览、曝光及游玩。
- [小红书、笔记、itch.io 和 GamePix](../scripts/games/portals.md)及[微信](../scripts/games/wechat.md)使用本机登录状态。采集脚本串行运行。登录失效时检查页面底部的同步结果和本机日志。重新登录后再运行一次。脚本只上传白名单汇总数据。
- 付费推广花费、人工确认的发行进度通过历史导入接口填写。状态值 0 至 3 依次表示待提交、已提交、已上线、已暂停。只在状态变更时记录，日期填首次确认该状态的日期。账号级滚动收入不分摊。微信累计广告收入差额使用人民币，GamePix 使用欧元。

## 运行

安装依赖后，先在本地用 Wrangler 应用迁移并启动本地开发服务。生产上线需要先应用新增的 0006 迁移。按环境单独设置 Worker 的 `GAME_IMPORT_TOKEN`。它只能写入游戏报表，不授予读取看板或修改其他数据的权限。

```sh
npx wrangler d1 migrations apply beacon --local
npx wrangler dev --local --port 48794
```

采集器需要 Node 22 或更高版本。默认只输出 JSON 到标准输出。`--send` 才会向 Beacon 提交。默认目标是本机 127.0.0.1:48794。要同步生产环境，另外配置 `BEACON_URL=https://beacon.defiabell.com`。不要将密钥写入启动参数或日志。

```sh
node --test scripts/games/*.test.mjs
node scripts/games/sync.mjs --send
node scripts/games/sync.mjs --send /path/outside/repo/history.json
```

历史文件采用 JSON 数组，下面是一条虚构记录。每批最多 200 条。日期、平台和游戏相同时，已提供的字段覆盖旧值，遗漏字段保持不变。导入历史文件不会刷新采集健康状态。接口为 `POST /api/admin/games`，需 Bearer 令牌及 JSON 请求体 `{"rows":[...]}`。

```json
[{"game":"homeward","platform":"web","day":"2026-01-01","metrics":{"starts":8,"finishes":3}}]
```

macOS 的 `node scripts/games/launch-agent.mjs` 只输出 launchd 配置，不安装。配置使用当前 checkout 的脚本路径，每天本机时间 11:20 读取 `~/.local/share/defiabell/beacon-games/sync.env` 中的 GAME_IMPORT_TOKEN 和 BEACON_URL。凭据目录和文件分别使用 0700、0600。运行时需要保持本机账号登录，浏览器及站点会话可用。首次调度后核对同步情况和同目录 sync.log。

## 指标口径

昨日、近 7 日和近 30 日都不含今天。网页使用 UTC 日期，其余来源沿用平台日期或北京时间的采集快照。累计值、固定 7 日和 30 日滚动值不跨日相加。环比需要前后两期日数据完整且上期非零。微信新用户次留按有次日数据的注册人数加权，收入增量需要开始日前一天和期末两条累计记录。小红书采用平台近 7 日次留均值。没有个人标识，不做跨平台去重或逐人归因。提醒只在管理员页面显示。
