/**
 * 强赎状态：数据模型、集思录字段解析、静态文件读取。
 *
 * 强赎状态是「收盘后更新一次」的数据，不需要实时拉取：
 * 计数按收盘价算，公告盘后发布。因此改为每日离线快照（public/redeem.json），
 * 前端只读文件，不再请求集思录。
 */

import type { RedeemInfo } from "./types.ts";

export interface RedeemFile {
  generatedAt: string;
  coverage: number;
  bonds: Record<string, RedeemInfo>;
}

const stripTags = (s: string) => (s || "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();

function daysFromToday(dateStr: string): number {
  const t = new Date(`${dateStr}T00:00:00`).getTime();
  const now = new Date();
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  return Math.round((t - start) / 86_400_000);
}

/** 把集思录 redeem_list 的一行 cell 解析成结构化状态 */
export function parseRedeem(cell: Record<string, unknown>): RedeemInfo {
  const note = stripTags(String(cell.redeem_count ?? ""));
  const flagRaw = String(cell.redeem_flag ?? "");
  const flag = flagRaw === "Y" || flagRaw === "N" || flagRaw === "X" ? flagRaw : null;

  const m = note.match(/(\d+)\s*\/\s*(\d+)/);
  const count = m ? Number(m[1]) : null;
  const needMatch = note.match(/至少还需\s*(\d+)\s*天/);
  const need = needMatch ? Number(needMatch[1]) : count != null ? Math.max(0, 15 - count) : null;

  const recountDate = cell.recount_dt ? String(cell.recount_dt).slice(0, 10) : null;
  const lastTrade = cell.redeem_dt
    ? String(cell.redeem_dt).slice(0, 10)
    : note.match(/(\d{4}-\d{2}-\d{2})\s*最后交易/)?.[1] ?? null;

  return {
    flag,
    count,
    need,
    recountDate,
    daysToRecount: recountDate ? daysFromToday(recountDate) : null,
    lastTradeDate: lastTrade,
    note,
  };
}

/** 读取离线快照；文件缺失或格式错误时返回 null，页面按「无数据」降级 */
export async function loadRedeemFile(): Promise<RedeemFile | null> {
  try {
    const res = await fetch(`${import.meta.env.BASE_URL}redeem.json?t=${Math.floor(Date.now() / 3_600_000)}`, {
      cache: "no-cache",
    });
    if (!res.ok) return null;
    const json = (await res.json()) as RedeemFile;
    return json?.bonds ? json : null;
  } catch {
    return null;
  }
}