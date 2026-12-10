/**
 * 钉钉群机器人推送：把当日转债数据精简成一条消息。
 *
 *   npm run push -- --dry-run      # 只打印，不发送
 *   npm run push                   # 读取环境变量后真正发送
 *
 * 环境变量：
 *   DINGTALK_WEBHOOK  机器人 webhook（含 access_token）
 *   DINGTALK_SECRET   加签密钥（安全设置选「加签」时必填）
 *   SITE_URL          可选，消息末尾附上筛选器链接
 *
 * 设计要点见 docs/DECISIONS.md「钉钉推送」。
 */

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fetchBonds } from "../src/api.ts";
import { daysToRestart, type Revision } from "../src/revision.ts";
import type { Bond, RedeemInfo } from "../src/types.ts";

/* ---------------- 参数 ---------------- */

const argv = process.argv.slice(2);
const DRY_RUN = argv.includes("--dry-run") || !process.env.DINGTALK_WEBHOOK;
const TOP = Math.max(1, Math.min(10, Number(argv.find((a) => a.startsWith("--top="))?.split("=")[1] ?? 5)));
/** 钉钉 markdown 内容上限约 5000 字符，留足余量 */
const MAX_LEN = 3500;

const WEBHOOK = process.env.DINGTALK_WEBHOOK ?? "";
const SECRET = process.env.DINGTALK_SECRET ?? "";
const SITE_URL = process.env.SITE_URL ?? "";

/* ---------------- 工具 ---------------- */

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const nf = (v: number | null | undefined, d = 2) => (v == null || !isFinite(v) ? "—" : v.toFixed(d));

function median(vals: number[]): number | null {
  if (!vals.length) return null;
  const a = [...vals].sort((x, y) => x - y);
  const m = a.length >> 1;
  return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
}

/** 临近到期摘牌：最后交易日在 7 天内 */
function expiringSoon(b: Bond): boolean {
  if (!/临近到期/.test(b.redeemNote ?? "")) return false;
  if (!b.redeemLastTrade) return true;
  const days = (Date.parse(b.redeemLastTrade) - Date.now()) / 86_400_000;
  return days <= 7;
}

const isRedeeming = (b: Bond) => b.redeemFlag === "Y";

/* ---------------- 组装消息 ---------------- */

function buildMessage(bonds: Bond[], revisions: Record<string, Revision | null>): string {
  const today = new Date();
  const date = `${String(today.getMonth() + 1).padStart(2, "0")}-${String(today.getDate()).padStart(2, "0")}`;

  const up = bonds.filter((b) => (b.changePct ?? 0) > 0).length;
  const down = bonds.filter((b) => (b.changePct ?? 0) < 0).length;

  const medPrice = median(bonds.map((b) => b.price));
  const medPrem = median(bonds.map((b) => b.premium).filter((x): x is number => x != null));
  const medDL = median(bonds.map((b) => b.doubleLow).filter((x): x is number => x != null));

  const rev = (b: Bond) => revisions[b.code] ?? null;
  const activeRev = bonds.filter((b) => {
    const d = daysToRestart(rev(b));
    return d != null && d >= 0;
  });
  const revSoon = activeRev.filter((b) => (daysToRestart(rev(b)) as number) <= 7);
  const expiring = bonds.filter(expiringSoon);

  const strongRedeem = bonds.filter((b) => b.redeemFlag === "Y").length;
  const committed = bonds.filter((b) => b.redeemFlag === "N").length;

  // 双低：剔除已公告强赎和临近到期的，避免推一堆即将摘牌的
  const topDL = bonds
    .filter((b) => b.doubleLow != null && !isRedeeming(b) && !expiringSoon(b) && !b.suspended)
    .sort((a, b) => a.doubleLow! - b.doubleLow!)
    .slice(0, TOP);

  const topYtm = bonds
    .filter(
      (b) =>
        b.ytm != null &&
        (b.yearsLeft ?? 0) >= 0.15 &&
        !isRedeeming(b) &&
        !expiringSoon(b) &&
        !b.suspended
    )
    .sort((a, b) => b.ytm! - a.ytm!)
    .slice(0, TOP);

  const topRev = [...activeRev.filter((b) => !b.suspended)]
    .sort((a, b) => (daysToRestart(rev(a)) as number) - (daysToRestart(rev(b)) as number))
    .slice(0, TOP);

  const lines: string[] = [];
  lines.push(`### 转债日报 ${date}`);
  lines.push(
    `**市场** ${bonds.length}只 ↑${up} ↓${down} | 中位价 ${nf(medPrice)} | 中位溢价 ${nf(medPrem, 1)}% | 双低 ${nf(medDL, 1)}`
  );
  lines.push(
    `**条款** 强赎已公告 ${strongRedeem} · 承诺期内 ${committed} | 下修重算 ${activeRev.length}(7天内 ${revSoon.length}) | 到期摘牌近7天 ${expiring.length} | 停牌 ${bonds.filter((b) => b.suspended).length}`
  );

  if (topDL.length) {
    lines.push("");
    lines.push(`**双低 Top${topDL.length}**`);
    for (const b of topDL) {
      lines.push(`- ${b.name}(${b.code}) ${nf(b.price)} | 溢价 ${nf(b.premium, 1)}% | 双低 ${nf(b.doubleLow, 1)}`);
    }
  }

  if (topYtm.length) {
    lines.push("");
    lines.push(`**高 YTM Top${topYtm.length}**`);
    for (const b of topYtm) {
      lines.push(`- ${b.name}(${b.code}) ${nf(b.price)} | YTM ${nf(b.ytm! * 100, 1)}% | ${b.rating}`);
    }
  }

  if (topRev.length) {
    lines.push("");
    lines.push(`**最先重新计数 Top${topRev.length}**`);
    for (const b of topRev) {
      const r = rev(b)!;
      lines.push(`- ${b.name}(${b.code}) ${r.restartDate} (${daysToRestart(r)}天) | 价 ${nf(b.price)}`);
    }
  }

  lines.push("");
  lines.push("行情约 15 秒延迟；YTM 为税前口径；仅供研究，不构成建议");
  if (SITE_URL) lines.push(`[打开筛选器](${SITE_URL})`);

  let text = lines.join("\n");
  if (text.length > MAX_LEN) {
    // 兜底：超长时砍掉最后一段榜单
    const cut = text.lastIndexOf("\n\n**");
    if (cut > 0) text = text.slice(0, cut) + "\n\n（内容过长已截断）";
  }
  return text;
}

/* ---------------- 发送 ---------------- */

function signedUrl(webhook: string, secret: string): string {
  if (!secret) return webhook;
  const timestamp = Date.now().toString();
  const sign = crypto
    .createHmac("sha256", secret)
    .update(`${timestamp}\n${secret}`)
    .digest("base64");
  const sep = webhook.includes("?") ? "&" : "?";
  return `${webhook}${sep}timestamp=${timestamp}&sign=${encodeURIComponent(sign)}`;
}

async function send(text: string): Promise<void> {
  let lastErr = "";
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch(signedUrl(WEBHOOK, SECRET), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          msgtype: "markdown",
          markdown: { title: "转债日报", text },
        }),
        signal: AbortSignal.timeout(15_000),
      });
      const json: any = await res.json();
      if (json?.errcode === 0) return;
      lastErr = `errcode=${json?.errcode} ${json?.errmsg ?? ""}`;
      // 签名错误(310000)、token 无效(300001~300005)、限流(410100)：重试无意义
      const code = Number(json?.errcode);
      const fatal = code === 310000 || code === 410100 || (code >= 300001 && code <= 300005);
      if (fatal) break;
    } catch (e) {
      lastErr = (e as Error).message;
    }
    if (attempt < 2) await sleep(2000 * (attempt + 1));
  }
  throw new Error(`钉钉推送失败：${lastErr}`);
}

/* ---------------- 主流程 ---------------- */

const today = new Date();
if (today.getDay() === 0 || today.getDay() === 6) {
  console.log("周末不推送（可用 --force 覆盖）");
  if (!argv.includes("--force")) process.exit(0);
}

const bonds = await fetchBonds(true);
if (!bonds.length) {
  console.error("没有取到行情数据，放弃推送");
  process.exit(1);
}

const revPath = path.resolve("public/revisions.json");
let revisions: Record<string, Revision | null> = {};
try {
  revisions = JSON.parse(fs.readFileSync(revPath, "utf8")).bonds ?? {};
} catch {
  console.warn("未找到 public/revisions.json，下修相关内容将为空");
}

const redeemPath = path.resolve("public/redeem.json");
let redeemMap: Record<string, RedeemInfo> = {};
try {
  redeemMap = JSON.parse(fs.readFileSync(redeemPath, "utf8")).bonds ?? {};
} catch {
  console.warn("未找到 public/redeem.json，强赎相关内容将为空");
}

/** 强赎状态来自离线快照，合进行情行 */
const merged: Bond[] = bonds.map((b) => {
  const r = redeemMap[b.code];
  if (!r) return b;
  return {
    ...b,
    redeemFlag: r.flag,
    redeemCount: r.count,
    redeemNeed: r.need,
    recountDate: r.recountDate,
    recountInDays: r.daysToRecount,
    redeemLastTrade: r.lastTradeDate,
    redeemNote: r.note,
  };
});

const text = buildMessage(merged, revisions);
console.log(text);
console.log(`\n--- 长度 ${text.length} 字符 ---`);

if (DRY_RUN) {
  console.log(WEBHOOK ? "（--dry-run：只打印，不发送）" : "（未设置 DINGTALK_WEBHOOK：只打印，不发送）");
  process.exit(0);
}

try {
  await send(text);
  console.log("已推送到钉钉");
} catch (e) {
  console.error((e as Error).message);
  process.exit(1);
}