# 可转债筛选器

> 功能清单见 [docs/FEATURES.md](docs/FEATURES.md)，设计决策与限制见 [docs/DECISIONS.md](docs/DECISIONS.md)。

一个**纯前端**的可转债筛股器：点「刷新数据」→ 拉取全市场转债 → 浏览器内计算指标 → 表格筛选展示。
没有后端、没有数据库，`dist/` 可以直接扔到任意静态托管。

## 快速开始

```bash
npm install          # 若遇到 npm 缓存权限报错，先 export npm_config_cache=./.npm-cache
npm run dev          # http://127.0.0.1:5173
```

其它命令：

```bash
npm run build        # 产出 dist/
npm run preview      # 本地预览 dist/
node scripts/smoke.ts  # 数据层自检：拉一次全量、打印指标覆盖率与异常值
npm run redeem           # 生成强赎状态快照
npm run push -- --dry-run  # 预览钉钉日报，不发送
```

## 目录结构

```
src/
  api.ts        # 抓取（缓存 + 并发去重 + 超时）、强赎合并、详情查询
  metrics.ts    # 条款解析、YTM 求解、评级归一化、派生指标
  revision.ts   # 下修数据模型与公告正文解析
  redeem.ts     # 强赎数据模型、集思录字段解析、快照读取
  types.ts      # 类型定义
  App.tsx       # 界面：筛选 / 表格 / 中位数 / 详情弹窗
  styles.css    # 深色主题
scripts/
  smoke.ts            # 数据链路自检
  build-revisions.ts  # 下修数据离线生成
  build-redeem.ts     # 强赎状态离线快照
  push-dingtalk.ts    # 钉钉日报推送（--dry-run 只打印）
public/
  revisions.json      # 下修承诺数据（每日快照）
  redeem.json         # 强赎状态（每日两次快照）
docs/
  FEATURES.md         # 功能清单
  DECISIONS.md        # 设计决策与限制
.github/workflows/
  snapshots.yml       # 每交易日 22:00 / 08:45 生成强赎+下修快照
  push.yml            # 每交易日 15:40 推送钉钉
```

## 数据来源

**1. 东财数据中心 `RPT_BOND_CB_LIST`**（主表，非官方接口，免费、无需登录、
`Access-Control-Allow-Origin: *`，浏览器可直连）

- 全表约 1068 条（含历史退市），在市约 300 余只；
- 用 `quoteColumns` 一次带回行情字段：债价、涨跌幅、成交额、最新转股价、转股价值、溢价率、正股价、正股 PB、强赎/回售触发价；
- 列表只请求必要的列（约 700KB），条款全文在点开详情时才按代码单独拉取。

**2. 集思录 `redeem_list`**（强赎状态，离线快照）

- 提供 `redeem_flag`（Y 已公告强赎 / N 已公告不强赎 / X 未满足）、当前窗口达标天数、`recount_dt`（重新计数起始日）；
- 强赎按**收盘价**计算、公告在盘后发布，因此不需要实时拉取：
  `npm run redeem` 生成 `public/redeem.json`，前端只读静态文件；
- 每日两次快照（22:00 覆盖晚间公告、次日 08:45 覆盖夜间公告），页头标注数据日期；
- 这样也绕开了集思录不返回 CORS 头的问题——请求只发生在 Node 脚本里，不需要任何反代。

**3. 下修承诺 / 重新计时日**（离线预生成，见下节）

`public/revisions.json` 由 `npm run revisions` 生成，前端只读这个静态文件，不发额外请求。

## 下修数据（revisions.json）

「公告不向下修正」之后，公司会在承诺期结束时重新累计 30 个交易日。这个日期写在公告正文里。

**为什么不在前端扫**：东财公告接口（`np-anotice-stock`）挂着腾讯 EdgeOne WAF，浏览器里批量请求会被
**HTTP 567** 拦截（实测 8 并发约 150 个请求后全线封锁，且封锁会持续几十分钟）。所以改走离线生成：

```bash
npm run revisions            # 增量：公告号没变的复用缓存
npm run revisions -- --force # 全量重下
```

数据链路：

1. **巨潮资讯全文检索**「不向下修正」，一次拿到全市场近两年约 900 条公告；
2. 按转债名称匹配到具体债，取每只债最新的一条；
3. 下载公告 PDF，用 pdfjs 抽文字，解析承诺期与重新计时日（本地跑约 30 秒）。

解析策略（按优先级）：

1. 找「重新计算 / 重新起算」前面最近的日期 —— 覆盖「自 X 日起首个交易日重新开始计算」
   「从 X 日开始重新起算」「从次一交易日（即 X 日）重新计算」等写法
2. 退化为承诺期区间：「自 2026 年 10 月 30 日至 2027 年 1 月 29 日」→ 截止日 + 1 天
3. 只给时长：「未来 6 个月内」→ 公告日 + 6 个月，再 + 1 天

当前覆盖率：305 只中 **209 只有不向下修正公告，201 只能解析出重新计时日**，其中 133 只承诺期仍未届满。
剩下 8 只的公告没有写明确切的重新计算日（例如只说「从本次董事会召开次日重新起算」），显示为「—」。

`.github/workflows/revisions.yml` 每天 17:30（北京时间）自动跑一次并提交 `public/revisions.json`，
Vercel 会随之重新部署；本地跑完手动提交同样有效。

## 指标口径

| 指标 | 口径 |
|---|---|
| 双低 | `价格 + 转股溢价率×100`，越小越便宜 |
| YTM | 票息按年付、末期现金流用条款里的**到期赎回价**折现求解；税前口径，税后约低 0.3~0.8 个百分点 |
| 距强赎 | `(强赎触发价 − 正股价) / 正股价`，即正股还需上涨多少才触发；负数代表已跌破触发价 |
| 剩余年限 | `(到期日 − 今天) / 365.2425` |
| 顶部中位数 | 按当前筛选结果计算价格 / 溢价率 / 双低 / YTM / 剩余年限的中位数，随筛选实时变化 |
| 评级 | 东财 `RATING` 字段（债项评级，取最新）；排序/筛选按信用等级分（AAA=17 … D=1，无评级=0），不是字符串比较 |
| 规模 | **发行规模**，非剩余规模（接口不提供剩余规模） |
| 强赎状态 | 集思录口径：Y=已公告强赎，N=已公告不强赎（承诺期内），X=未满足；X 时显示当前 30 个交易日窗口内的达标天数 `n/15` |
| 重新计时 | 只对 N 有意义：承诺期结束后重新累计 30 个交易日的**起始日**，附「还有几天」 |
| 下修重算 | 从「不向下修正」公告正文解析承诺期，次日重新起算；承诺已届满显示「已解除」 |

## 已知限制

- 行情约 15 秒延迟，不是逐笔实时；
- 无持久化：刷新即覆盖，没有历史，因此无法做分位数 / 回测 / 趋势图；
- 强赎/下修都是每日快照，最多滞后到下一次任务（22:00 或次日 08:45），盘中突发公告可能当天看不到；
- 停牌券保留在列表里并标「停」，价格用最近一次收盘价，涨跌显示「—」；这类券不计入推送榜单；
- 下修数据不是实时的：取决于 `revisions.json` 的生成时间（页头会显示日期），当天新发的公告要等下次生成；
- 剩余规模、已转股比例需要另找数据源；
- 已到期但数据未及时摘牌的券会被自动剔除；距到期不足 0.15 年的券 YTM 年化失真，显示为「—」；
- 上游接口是非官方的，请求频率别太高（已有 60 秒缓存 + 并发去重兜底），商用前请先确认数据授权。

## 钉钉日报推送

把当日数据压成一条约 800 字符的消息：市场摘要 + 双低/高 YTM/重新计数 三个榜单各 Top5。

```bash
npm run push -- --dry-run   # 只打印，不发送
DINGTALK_WEBHOOK='https://oapi.dingtalk.com/robot/send?access_token=xxx' \
DINGTALK_SECRET='SECxxx' npm run push
```

- 群机器人安全设置选「加签」，secret 通过环境变量传入，不要写进仓库；
- 可选 `SITE_URL`，消息末尾会附「打开筛选器」链接；
- `.github/workflows/push.yml` 每交易日 15:40（北京时间）自动推送，也可在 Actions 里手动触发 dry-run；
- 约束与取舍见 [docs/DECISIONS.md](docs/DECISIONS.md)。

## 部署

### GitHub Pages（免费，仓库需公开）

仓库已经内置 `.github/workflows/deploy.yml`，推送后自动构建部署：

1. 在 GitHub 新建一个空仓库（不要勾选 README / .gitignore）；
2. 本地关联并推送：

```bash
git remote add origin git@github.com:<用户名>/<仓库名>.git
git push -u origin main
```

3. 仓库 **Settings → Pages → Build and deployment → Source** 选 **GitHub Actions**；
4. 等 Actions 里的「部署到 GitHub Pages」跑完，访问：

```
https://<用户名>.github.io/<仓库名>/
```

仓库名如果就叫 `<用户名>.github.io`，则直接访问 `https://<用户名>.github.io/`。

子路径（`/仓库名/`）由 workflow 自动设置 `VITE_BASE`，本地想模拟：

```bash
VITE_BASE=/<仓库名>/ npm run build && npx vite preview
```

### 其它静态托管

Vercel / Cloudflare Pages / Netlify：构建命令 `npm run build`，输出目录 `dist`，`base` 保持默认 `/` 即可，无需任何环境变量。

> 数据文件 `public/*.json` 会一起打包；每日快照由 `.github/workflows/snapshots.yml` 自动提交并触发重新部署。
