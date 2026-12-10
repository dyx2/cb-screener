/**
 * 下修（转股价格向下修正）—— 数据模型与公告正文解析
 *
 * 重新计时日的来源：公司在「关于不向下修正 XX 转债转股价格的公告」里会写明承诺期，
 * 承诺期结束的次日重新累计 30 个交易日。三种常见表述，按优先级解析：
 *   1. 正文直述：「自 2027 年 1 月 30 日起首个交易日重新开始计算」→ 直接取该日
 *   2. 承诺期区间：「自 2026 年 10 月 30 日至 2027 年 1 月 29 日」→ 截止日 + 1 天
 *   3. 只给时长：「未来 6 个月内」→ 公告日 + 6 个月，再 + 1 天
 *
 * 注意：东财公告接口有 EdgeOne WAF，浏览器端批量扫描会被 567 拦截，
 * 所以扫描放在 scripts/build-revisions.ts 里离线跑，前端只读生成的 revisions.json。
 */

export interface Revision {
  bondCode: string;
  stockCode: string;
  noticeDate: string; // 公告日 YYYY-MM-DD
  commitStart: string | null;
  commitEnd: string | null;
  restartDate: string | null; // 重新计时日
  artCode: string;
  title: string;
  method: "text" | "span" | "duration" | null;
}

export interface RevisionFile {
  generatedAt: string;
  coverage: number;
  bonds: Record<string, Revision | null>;
}

/* ---------------- 日期 ---------------- */

const dayMs = 86_400_000;

const ymd = (y: string, m: string, d: string) =>
  `${y}-${String(Number(m)).padStart(2, "0")}-${String(Number(d)).padStart(2, "0")}`;

function shiftDays(date: string, days: number): string {
  const t = new Date(`${date}T00:00:00Z`).getTime() + days * dayMs;
  return new Date(t).toISOString().slice(0, 10);
}

/* ---------------- 正文解析 ---------------- */

// 重新计时日的写法五花八门：
//   「自 2027 年 1 月 30 日起首个交易日重新开始计算」
//   「从 2027 年 3 月 8 日开始重新起算」
//   「从本次触发修正条件的次一交易日（即 2026 年 11 月 18 日）重新计算」
// 统一策略：定位「重新计算/重新起算」，取它前面最近的一个日期。
const REGEX_RESTART_WORD = /重新(?:开始)?(?:计算|起算)/;
const REGEX_DATE = /(\d{4})年(\d{1,2})月(\d{1,2})日/g;

const REGEX_SPAN =
  /(?:自|从)?(\d{4})年(\d{1,2})月(\d{1,2})日(?:起)?\s*至\s*(\d{4})年(\d{1,2})月(\d{1,2})日/g;
const REGEX_DURATION = /未来\s*(\d+)\s*个月内/;

export interface ParsedRevision {
  restartDate: string | null;
  commitStart: string | null;
  commitEnd: string | null;
  method: Revision["method"];
}

export function parseRevision(text: string, noticeDate: string): ParsedRevision {
  const clean = (text || "").replace(/<[^>]+>/g, "").replace(/\s+/g, "");

  // 1) 正文直述重新计算日：取「重新计算」前最近的一个日期
  const wordIdx = clean.search(REGEX_RESTART_WORD);
  if (wordIdx >= 0) {
    const before = clean.slice(Math.max(0, wordIdx - 90), wordIdx);
    const dates = [...before.matchAll(REGEX_DATE)];
    const last = dates[dates.length - 1];
    if (last) {
      const restart = ymd(last[1], last[2], last[3]);
      const gap = (Date.parse(restart) - Date.parse(noticeDate)) / dayMs;
      // 防御：日期必须落在公告日之后的合理区间，否则说明命中了别的条款
      if (gap >= 0 && gap <= 400) {
        return {
          restartDate: restart,
          commitStart: noticeDate,
          commitEnd: shiftDays(restart, -1),
          method: "text",
        };
      }
    }
  }

  // 2) 承诺期区间：起点是公告日（或前一天，公告常在收盘后发），终点在公告日之后
  let best: { start: string; end: string } | null = null;
  REGEX_SPAN.lastIndex = 0;
  for (let m = REGEX_SPAN.exec(clean); m; m = REGEX_SPAN.exec(clean)) {
    const start = ymd(m[1], m[2], m[3]);
    const end = ymd(m[4], m[5], m[6]);
    if (end <= noticeDate) continue;
    // 公告常在收盘后发布，cninfo 的 announcementTime 与正文承诺期起点可能差 1~3 天
    if (Math.abs(Math.round((Date.parse(start) - Date.parse(noticeDate)) / dayMs)) > 3) continue;
    if (!best || end > best.end) best = { start, end };
  }
  if (best) {
    return {
      restartDate: shiftDays(best.end, 1),
      commitStart: best.start,
      commitEnd: best.end,
      method: "span",
    };
  }

  // 3) 只给了时长
  const m3 = REGEX_DURATION.exec(clean);
  if (m3) {
    const d = new Date(`${noticeDate}T00:00:00Z`);
    d.setUTCMonth(d.getUTCMonth() + Number(m3[1]));
    const end = d.toISOString().slice(0, 10);
    return { restartDate: shiftDays(end, 1), commitStart: noticeDate, commitEnd: end, method: "duration" };
  }

  return { restartDate: null, commitStart: null, commitEnd: null, method: null };
}

/* ---------------- 派生 ---------------- */

/** 距重新计时还有几天（负数表示承诺期已届满） */
export function daysToRestart(rev: Revision | null | undefined, today = new Date()): number | null {
  if (!rev?.restartDate) return null;
  const t = new Date(`${rev.restartDate}T00:00:00Z`).getTime();
  const n = new Date(
    Date.UTC(today.getFullYear(), today.getMonth(), today.getDate())
  ).getTime();
  return Math.round((t - n) / dayMs);
}

/** 公告原文链接（东财） */
export function noticeUrl(rev: Revision | null | undefined): string | null {
  if (!rev) return null;
  return `https://data.eastmoney.com/notices/detail/${rev.stockCode}/${rev.artCode}.html`;
}

/* ---------------- 前端读取预生成数据 ---------------- */

export async function loadRevisionFile(): Promise<RevisionFile | null> {
  try {
    const res = await fetch(`${import.meta.env.BASE_URL}revisions.json?t=${Math.floor(Date.now() / 3_600_000)}`, {
      cache: "no-cache",
    });
    if (!res.ok) return null;
    const json = (await res.json()) as RevisionFile;
    return json?.bonds ? json : null;
  } catch {
    return null;
  }
}