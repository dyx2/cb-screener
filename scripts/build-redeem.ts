/**
 * 生成强赎状态快照 → public/redeem.json
 *
 * 强赎是「收盘后更新一次」的数据：计数按收盘价算，公告在盘后发布。
 * 所以不需要前端实时请求集思录，改为每日离线抓一次。
 *
 *   npm run redeem              # 抓取并写入
 *   npm run redeem -- --dry-run # 只打印统计，不写文件
 *
 * 建议排期：每交易日 22:00（覆盖晚间公告）+ 次日 08:45（覆盖夜间公告）。
 */

import fs from "node:fs";
import path from "node:path";
import { parseRedeem, type RedeemFile } from "../src/redeem.ts";
import type { RedeemInfo } from "../src/types.ts";

const OUT = path.resolve("public/redeem.json");
const DRY = process.argv.includes("--dry-run");
const SRC = "https://www.jisilu.cn/data/cbnew/redeem_list/?___jsl=LST___t=";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function fetchRows(): Promise<{ cell?: Record<string, unknown> }[]> {
  let lastErr: unknown;
  for (let attempt = 0; attempt < 3; attempt++) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 20_000);
    try {
      const res = await fetch(`${SRC}${Date.now()}`, {
        headers: {
          "User-Agent":
            "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
          Referer: "https://www.jisilu.cn/data/cbnew/",
        },
        signal: ctrl.signal,
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json: any = await res.json();
      const rows = json?.rows ?? [];
      if (!rows.length) throw new Error("返回为空（可能需要登录态或被限流）");
      return rows;
    } catch (e) {
      lastErr = e;
      if (attempt < 2) await sleep(2000 * (attempt + 1));
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastErr;
}

const rows = await fetchRows();
console.log(`集思录返回 ${rows.length} 行`);

const bonds: Record<string, RedeemInfo> = {};
for (const r of rows) {
  const id = r.cell?.bond_id;
  if (typeof id === "string") bonds[id] = parseRedeem(r.cell!);
}

const file: RedeemFile = {
  generatedAt: new Date().toISOString(),
  coverage: Object.keys(bonds).length,
  bonds,
};

const vals = Object.values(bonds);
const byFlag = (f: string) => vals.filter((v) => v.flag === f).length;
const expiring = vals.filter((v) => /临近到期/.test(v.note)).length;

console.log(
  `覆盖 ${file.coverage} 只 | 已公告强赎 ${byFlag("Y")} / 承诺期内 ${byFlag("N")} / 未满足 ${byFlag("X")} | 临近到期摘牌 ${expiring}`
);

if (DRY) {
  console.log("（--dry-run：不写文件）");
  process.exit(0);
}

fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, JSON.stringify(file));
console.log(`写入 ${path.relative(process.cwd(), OUT)}（${(fs.statSync(OUT).size / 1024).toFixed(1)}KB）`);