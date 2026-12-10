import type { RawBond, Bond } from "./types.ts";

/* ---------------- 评级 ---------------- */

/** 从高到低；排序、筛选统一用这个顺序，避免两套分数量级不一致 */
export const RATING_ORDER = [
  "AAA", "AA+", "AA", "AA-",
  "A+", "A", "A-",
  "BBB+", "BBB", "BBB-",
  "BB+", "BB", "B",
  "CCC", "CC", "C", "D",
];

/** 东财的评级偶尔带后缀（如 "AA+sti"），先归一化 */
export function normalizeRating(r: string | null): string {
  if (!r) return "—";
  const m = r.toUpperCase().match(/^(AAA|AA\+|AA-|AA|A\+|A-|A|BBB\+|BBB-|BBB|BB\+|BB|B|CCC|CC|C|D)/);
  return m ? m[1] : "—";
}

/**
 * 信用等级分：越大越好，AAA = 17，D = 1，未知 = 0。
 * 排序时 0 视为「无评级」，两端都排最后。
 */
export function ratingScore(r: string | null): number {
  const norm = normalizeRating(r);
  const i = RATING_ORDER.indexOf(norm);
  return i < 0 ? 0 : RATING_ORDER.length - i;
}

/* ---------------- 条款解析 ---------------- */

/** 解析票息：第一年0.10%、第二年0.20%… */
export function parseCoupons(text: string | null): number[] {
  if (!text) return [];
  const m = [...text.matchAll(/第\s*[一二三四五六七八九十\d]+\s*年\s*([\d.]+)\s*%/g)];
  if (m.length) return m.map((x) => Number(x[1]) / 100);

  // 退化：纯百分比列表（排除明显不是票息的 100%）
  return [...text.matchAll(/([\d.]+)\s*%/g)]
    .map((x) => Number(x[1]))
    .filter((n) => n > 0 && n < 20)
    .map((n) => n / 100);
}

/** 解析到期赎回价：如「到期赎回价格为108元」「按面值的118.00%」 */
export function parseRedeemPrice(text: string | null): number | null {
  if (!text) return null;
  const byYuan = text.match(/(?:到期)?赎回价格(?:为|按)?\s*([\d.]+)\s*元/);
  if (byYuan) return Number(byYuan[1]);

  const byPct = text.match(/(?:面值(?:的)?|票面面值)\s*([\d.]+)\s*%/);
  if (byPct) return Number(byPct[1]);

  return null;
}

/* ---------------- 日期 ---------------- */

function parseDate(s: string | null): Date | null {
  if (!s) return null;
  const d = new Date(s.replace(" ", "T"));
  return isNaN(d.getTime()) ? null : d;
}

function addYears(d: Date, n: number): Date {
  const r = new Date(d.getTime());
  r.setFullYear(r.getFullYear() + n);
  return r;
}

const YEAR_MS = 365.2425 * 24 * 3600 * 1000;

/* ---------------- 到期收益率 ---------------- */

/**
 * 现金流折现求解 YTM（单位：小数）。
 * 票息按年支付，最后一期现金流使用「到期赎回价」（条款里已含最后一期利息）。
 */
function solveYtm(
  price: number,
  coupons: number[],
  redeemPrice: number,
  valueDate: Date,
  today: Date,
  taxRate = 0
): number | null {
  if (!coupons.length || !isFinite(price) || price <= 0) return null;

  const flows: { t: number; cf: number }[] = [];
  for (let k = 1; k <= coupons.length; k++) {
    const date = addYears(valueDate, k);
    const t = (date.getTime() - today.getTime()) / YEAR_MS;
    if (t <= 0.002) continue; // 已经付过的期次
    const isLast = k === coupons.length;
    let cf = isLast ? redeemPrice : coupons[k - 1] * 100;
    if (taxRate > 0) {
      cf = isLast ? 100 + (redeemPrice - 100) * (1 - taxRate) : cf * (1 - taxRate);
    }
    flows.push({ t, cf });
  }
  if (!flows.length) return null;

  const pv = (y: number) => flows.reduce((s, f) => s + f.cf / Math.pow(1 + y, f.t), 0);

  // 二分法：pv(y) 关于 y 单调递减
  let lo = -0.95;
  let hi = 1.5;
  if (pv(lo) < price) return null; // 现金流太少，无法达到该价格
  for (let i = 0; i < 200; i++) {
    const mid = (lo + hi) / 2;
    if (pv(mid) > price) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

/* ---------------- 主加工 ---------------- */

export function derive(raw: RawBond, today = new Date()): Bond | null {
  const price = raw.CURRENT_BOND_PRICE;
  if (price == null || !isFinite(price)) return null; // 未上市 / 无行情

  const text = raw.INTEREST_RATE_EXPLAIN;
  const coupons = parseCoupons(text);
  const redeemPrice = parseRedeemPrice(text) ?? (coupons.length ? 100 + coupons.reduce((a, b) => a + b, 0) * 100 : null);

  const valueDate = parseDate(raw.VALUE_DATE);
  const expireDate = parseDate(raw.EXPIRE_DATE);
  const yearsLeft = expireDate ? (expireDate.getTime() - today.getTime()) / YEAR_MS : null;

  const ytm =
    redeemPrice && valueDate ? solveYtm(price, coupons, redeemPrice, valueDate, today, 0) : null;
  const ytmAfterTax =
    redeemPrice && valueDate ? solveYtm(price, coupons, redeemPrice, valueDate, today, 0.2) : null;

  const premium = raw.TRANSFER_PREMIUM_RATIO;
  const doubleLow = premium == null ? null : price + premium;

  const stockPrice = raw.CONVERT_STOCK_PRICE;
  const redeemTrigger = raw.REDEEM_TRIG_PRICE;
  const resaleTrigger = raw.RESALE_TRIG_PRICE;

  return {
    code: raw.SECURITY_CODE,
    name: raw.SECURITY_NAME_ABBR,
    stockCode: raw.CONVERT_STOCK_CODE ?? "",
    stockName: raw.SECURITY_SHORT_NAME ?? "",
    rating: normalizeRating(raw.RATING),
    ratingScore: ratingScore(raw.RATING),
    price,
    suspended: false,
    changePct: raw.CHANGE_PCT,
    amount: typeof raw.AMOUNT === "number" ? raw.AMOUNT : null,
    transferPrice: raw.TRANSFER_PRICE,
    transferValue: raw.TRANSFER_VALUE,
    premium,
    doubleLow,
    ytm,
    ytmAfterTax,
    yearsLeft,
    scale: raw.ACTUAL_ISSUE_SCALE,
    stockPrice,
    pb: raw.PBV_RATIO,
    redeemTrigger,
    resaleTrigger,
    // 正股还需要涨多少才会触发强赎；负数表示已经跌破触发价。
    // 剩余不足 0.15 年时强赎已不可能发生（触发要连续 30 个交易日，还要公告与赎回流程），故置空。
    redeemDist:
      stockPrice != null && redeemTrigger && (yearsLeft == null || yearsLeft >= 0.15)
        ? (redeemTrigger - stockPrice) / stockPrice
        : null,
    resaleDist:
      stockPrice != null && resaleTrigger ? (resaleTrigger - stockPrice) / stockPrice : null,
    expireDate: raw.EXPIRE_DATE?.slice(0, 10) ?? null,
    redeemPrice,
    coupons,
    redeemFlag: null,
    redeemCount: null,
    redeemNeed: null,
    recountDate: null,
    recountInDays: null,
    redeemLastTrade: null,
    redeemNote: null,
    revision: null,
  };
}
