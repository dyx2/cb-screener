import fs from "node:fs";
import path from "node:path";
import { fetchBonds } from "../src/api.ts";
import type { RedeemInfo } from "../src/types.ts";

const t0 = Date.now();
const bonds = await fetchBonds(true);
const ms = Date.now() - t0;

console.log(`耗时 ${ms}ms，共 ${bonds.length} 只`);

const withYtm = bonds.filter((b) => b.ytm != null);
console.log(`YTM 可算：${withYtm.length} / ${bonds.length}`);
console.log(`双低可算：${bonds.filter((b) => b.doubleLow != null).length}`);
console.log(`有评级：${bonds.filter((b) => b.rating !== "—").length}`);
console.log(`有强赎触发价：${bonds.filter((b) => b.redeemTrigger != null).length}`);

const bad = bonds.filter((b) => b.ytm == null);
if (bad.length) {
  console.log("\n算不出 YTM 的样本：");
  for (const b of bad.slice(0, 5)) {
    console.log(" ", b.code, b.name, "price", b.price, "redeemPrice", b.redeemPrice, "coupons", b.coupons.length);
  }
}

const top = [...withYtm].sort((a, b) => b.ytm! - a.ytm!).slice(0, 5);
console.log("\nYTM 最高的 5 只：");
for (const b of top) {
  console.log(
    `  ${b.code} ${b.name} 价${b.price.toFixed(2)} 溢价${b.premium}% YTM ${(b.ytm! * 100).toFixed(2)}% 剩余${b.yearsLeft?.toFixed(2)}年 赎回价${b.redeemPrice}`
  );
}

const low = [...bonds].filter((b) => b.doubleLow != null).sort((a, b) => a.doubleLow! - b.doubleLow!).slice(0, 5);
console.log("\n双低最低的 5 只：");
for (const b of low) {
  console.log(`  ${b.code} ${b.name} 价${b.price.toFixed(2)} 溢价${b.premium}% 双低 ${b.doubleLow!.toFixed(1)}`);
}

// 强赎/下修改为离线快照，这里直接读文件
function readJson<T>(rel: string): T | null {
  try {
    return JSON.parse(fs.readFileSync(path.resolve(rel), "utf8")) as T;
  } catch {
    return null;
  }
}

const redeem = readJson<{ generatedAt: string; bonds: Record<string, RedeemInfo> }>("public/redeem.json");
const revisions = readJson<{ generatedAt: string; bonds: Record<string, unknown> }>("public/revisions.json");

if (!redeem) {
  console.log("\n未找到 public/redeem.json，先跑 npm run redeem");
} else {
  const vals = Object.values(redeem.bonds);
  const by = (f: string) => vals.filter((v) => v.flag === f).length;
  console.log(`\n强赎快照 ${redeem.generatedAt.slice(0, 10)}：覆盖 ${vals.length} | Y ${by("Y")} / N ${by("N")} / X ${by("X")}`);

  const n = vals.filter((v) => v.flag === "N").slice(0, 8);
  if (n.length) {
    console.log("承诺不强赎（含重新计时日）：");
    for (const v of n) {
      console.log(`  重新计时 ${v.recountDate}（${v.daysToRecount} 天）当前 ${v.count}/15`);
    }
  }

  const hot = vals.filter((v) => v.flag === "X" && (v.count ?? 0) >= 10);
  console.log(`计数 ≥10 天的：${hot.length}`);
}

if (revisions) {
  const vals = Object.values(revisions.bonds).filter(Boolean) as { restartDate: string | null }[];
  const active = vals.filter((v) => v.restartDate && Date.parse(v.restartDate) >= Date.now() - 86_400_000);
  console.log(`下修快照 ${revisions.generatedAt.slice(0, 10)}：有公告 ${vals.length} | 有重算日 ${vals.filter((v) => v.restartDate).length} | 仍生效 ${active.length}`);
}

// 合理性断言
const anomalies = bonds.filter((b) => b.ytm != null && (b.ytm < -0.5 || b.ytm > 0.5));
console.log(`\nYTM 异常值（超出 ±50%）：${anomalies.length}`);
for (const b of anomalies.slice(0, 5)) {
  console.log(" ", b.code, b.name, (b.ytm! * 100).toFixed(2) + "%", "price", b.price);
}
