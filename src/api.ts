import type { Bond, RawBond } from "./types.ts";
import { derive } from "./metrics.ts";

const BASE = "https://datacenter-web.eastmoney.com/api/data/v1/get";

/** 列表只需要这些列，体积从 ~9MB 降到 ~700KB */
const LIST_COLUMNS = [
  "SECURITY_CODE",
  "SECURITY_NAME_ABBR",
  "SECURITY_SHORT_NAME",
  "CONVERT_STOCK_CODE",
  "DELIST_DATE",
  "RATING",
  "ACTUAL_ISSUE_SCALE",
  "EXPIRE_DATE",
  "VALUE_DATE",
  "INTEREST_RATE_EXPLAIN",
].join(",");

const QUOTE_COLUMNS = [
  "f2~10~SECURITY_CODE~CURRENT_BOND_PRICE",
  "f3~10~SECURITY_CODE~CHANGE_PCT",
  "f6~10~SECURITY_CODE~AMOUNT",
  "f235~10~SECURITY_CODE~TRANSFER_PRICE",
  "f236~10~SECURITY_CODE~TRANSFER_VALUE",
  "f237~10~SECURITY_CODE~TRANSFER_PREMIUM_RATIO",
  "f2~01~CONVERT_STOCK_CODE~CONVERT_STOCK_PRICE",
  "f23~01~CONVERT_STOCK_CODE~PBV_RATIO",
  "f239~10~SECURITY_CODE~RESALE_TRIG_PRICE",
  "f240~10~SECURITY_CODE~REDEEM_TRIG_PRICE",
].join(",");

const CACHE_TTL = 60_000;

let cache: { at: number; bonds: Bond[] } | null = null;
let inflight: Promise<Bond[]> | null = null;

export function peekCacheAge(): number | null {
  return cache ? Date.now() - cache.at : null;
}

async function getResult(params: string): Promise<{ data: RawBond[]; pages: number }> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 20_000);
  try {
    const res = await fetch(`${BASE}?${params}`, { signal: ctrl.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const json = await res.json();
    if (!json?.result) throw new Error(json?.message || "接口返回为空");
    return { data: json.result.data ?? [], pages: json.result.pages ?? 1 };
  } catch (e) {
    if ((e as Error).name === "AbortError") throw new Error("请求超时，请稍后重试");
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

function listParams(page: number) {
  return [
    "reportName=RPT_BOND_CB_LIST",
    `columns=${LIST_COLUMNS}`,
    "source=WEB",
    "client=WEB",
    `pageNumber=${page}`,
    "pageSize=500",
    `quoteColumns=${QUOTE_COLUMNS}`,
  ].join("&");
}

/* ---------------- 北向：东财主表 ---------------- */

async function loadCore(): Promise<Bond[]> {
  const first = await getResult(listParams(1));
  const rest =
    first.pages > 1
      ? await Promise.all(
          Array.from({ length: first.pages - 1 }, (_, i) => getResult(listParams(i + 2)))
        )
      : [];

  const rows = [first.data, ...rest.map((r) => r.data)]
    .flat()
    .filter((r) => !r.DELIST_DATE && r.CURRENT_BOND_PRICE != null);

  const dedup = [...new Map(rows.map((r) => [r.SECURITY_CODE, r])).values()];
  const now = new Date();
  const bonds = dedup
    .map((r) => derive(r, now))
    .filter((b): b is Bond => b !== null)
    // 已到期但尚未摘牌的（数据滞后），剩余年限为负，筛出来没有意义
    .filter((b) => b.yearsLeft == null || b.yearsLeft > -0.02);

  // 停牌券：东财给的是最近收盘价，成交额为 "-"。
  // 盘前/休市时可能全市场都没有成交额，这时不做标记，避免整屏「停」。
  const noVolume = bonds.filter((b) => b.amount == null).length;
  if (noVolume > 0 && noVolume / bonds.length < 0.5) {
    for (const b of bonds) if (b.amount == null) b.suspended = true;
  }

  return bonds;
}

/* ---------------- 对外 ---------------- */

export function fetchBonds(force = false): Promise<Bond[]> {
  if (!force && cache && Date.now() - cache.at < CACHE_TTL) {
    return Promise.resolve(cache.bonds);
  }
  if (inflight) return inflight;

  inflight = loadCore()
    .then((bonds) => {
      cache = { at: Date.now(), bonds };
      return bonds;
    })
    .finally(() => {
      inflight = null;
    });

  return inflight;
}

export interface BondDetail extends RawBond {
  REDEEM_CLAUSE?: string | null;
  RESALE_CLAUSE?: string | null;
  REMARK?: string | null;
  TRANSFER_START_DATE?: string | null;
  LISTING_DATE?: string | null;
  ISSUE_YEAR?: string | null;
}

export async function fetchDetail(code: string): Promise<BondDetail> {
  const params = [
    "reportName=RPT_BOND_CB_LIST",
    "columns=ALL",
    "source=WEB",
    "client=WEB",
    "pageNumber=1",
    "pageSize=5",
    `quoteColumns=${QUOTE_COLUMNS}`,
    `filter=${encodeURIComponent(`(SECURITY_CODE="${code}")`)}`,
  ].join("&");
  const { data } = await getResult(params);
  if (!data.length) throw new Error("未找到该转债");
  return data[0] as BondDetail;
}
