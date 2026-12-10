# 文档索引

可转债筛选器的项目文档。功能与设计的详细内容拆成两份，避免单文件过长。

| 文档 | 内容 |
|---|---|
| [FEATURES.md](FEATURES.md) | 已完成的功能清单、页面结构、数据来源与覆盖、验证方式 |
| [DECISIONS.md](DECISIONS.md) | 关键设计决策（含踩坑记录）、已知限制、未做事项、文件地图 |

界面截图：

![界面](screenshot.png)

更早一版的强赎筛选截图见 [screenshot-redeem.png](screenshot-redeem.png)。

---

## 快速开始

```bash
npm install
npm run dev          # http://127.0.0.1:5173
npm run build        # 产出 dist/
npm run smoke        # 数据链路自检
npm run revisions    # 重新生成下修承诺数据
npm run redeem       # 重新生成强赎状态快照
npm run push -- --dry-run   # 预览钉钉日报（不发送）
```

---

## 变更记录

| 日期 | 内容 |
|---|---|
| 2026-12-07 | 项目搭建：Vite + React + TS，东财抓取、指标计算、表格与筛选、详情弹窗 |
| 2026-12-08 | 接入集思录强赎状态；下修公告离线管线（巨潮 + PDF）；评级排序/筛选修复 |
| 2026-12-09 | 去掉正股PB/成交额列；顶部中位数条（含全市场对比）；一键清除筛选；即时 tooltip；字号放大；侧栏两列网格；文档拆分 |
| 2026-12-09 | 钉钉日报推送（`scripts/push-dingtalk.ts` + 每日 Action，支持 dry-run） |
| 2026-12-09 | 强赎数据改为离线快照（`redeem.json`，每日两次）；移除 `/jsl` 反代 |
| 2026-12-09 | 停牌券识别与「停」标记，修复 305/306 数量抖动 |