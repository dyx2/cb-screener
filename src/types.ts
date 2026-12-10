/** 东财 RPT_BOND_CB_LIST 返回的原始行（只保留用到的字段） */
export interface RawBond {
  SECURITY_CODE: string;
  SECURITY_NAME_ABBR: string;
  SECURITY_SHORT_NAME: string | null;
  CONVERT_STOCK_CODE: string | null;
  DELIST_DATE: string | null;
  RATING: string | null;
  ACTUAL_ISSUE_SCALE: number | null;
  EXPIRE_DATE: string | null;
  VALUE_DATE: string | null;
  INTEREST_RATE_EXPLAIN: string | null;

  // 以下来自 quoteColumns
  CURRENT_BOND_PRICE: number | null;
  CHANGE_PCT: number | null;
  AMOUNT: number | string | null;
  TRANSFER_PRICE: number | null;
  TRANSFER_VALUE: number | null;
  TRANSFER_PREMIUM_RATIO: number | null;
  CONVERT_STOCK_PRICE: number | null;
  PBV_RATIO: number | null;
  RESALE_TRIG_PRICE: number | null;
  REDEEM_TRIG_PRICE: number | null;
}

import type { Revision } from "./revision.ts";

/** 加工后用于展示的一行 */
export interface Bond {
  code: string;
  name: string;
  stockCode: string;
  stockName: string;
  rating: string;
  ratingScore: number;
  price: number;
  /** 停牌：无成交，price 为最近收盘价 */
  suspended: boolean;
  changePct: number | null;
  amount: number | null; // 元
  transferPrice: number | null;
  transferValue: number | null;
  premium: number | null;
  doubleLow: number | null;
  ytm: number | null;
  ytmAfterTax: number | null;
  yearsLeft: number | null;
  scale: number | null; // 亿元
  stockPrice: number | null;
  pb: number | null;
  redeemTrigger: number | null;
  resaleTrigger: number | null;
  redeemDist: number | null; // 正股距强赎触发价，0.05 = 还差 5%
  resaleDist: number | null;
  expireDate: string | null;
  redeemPrice: number | null;
  coupons: number[];
  /** 来自集思录的强赎状态，拿不到时全为 null */
  redeemFlag: "Y" | "N" | "X" | null;
  redeemCount: number | null; // 当前窗口内已达标天数
  redeemNeed: number | null; // 还需几天达标
  recountDate: string | null; // 重新开始计数日（不强赎公告后的起算日）
  recountInDays: number | null; // 距重新计数还有几天
  redeemLastTrade: string | null;
  redeemNote: string | null;
  /** 下修公告扫描结果（承诺期 / 重新计时日），未扫描或无非见时报 null */
  revision: Revision | null;
}

/** 强赎状态：Y=已公告强赎，N=已公告不强赎（承诺期内），X=未满足/未公告 */
export type RedeemFlag = "Y" | "N" | "X" | null;

export interface RedeemInfo {
  flag: RedeemFlag;
  count: number | null; // 当前窗口内已达标天数
  need: number | null; // 还需几天达标
  recountDate: string | null; // 重新开始计数日（flag=N 时即承诺期结束后的起算日）
  daysToRecount: number | null; // 距重新计数还有几天
  lastTradeDate: string | null; // 已公告强赎时的最后交易日
  note: string;
}

export interface Filters {
  search: string;
  priceMin: number | null;
  priceMax: number | null;
  premMax: number | null;
  doubleLowMax: number | null;
  ytmMin: number | null;
  ratingMin: string;
  scaleMax: number | null;
  yearsMin: number | null;
  redeemDistMin: number | null;
  redeemState: "" | "Y" | "N" | "X" | "M";
  /** in=承诺期内不下修，none=无生效承诺，any=有公告记录 */
  revisionState: "" | "in" | "none" | "any";
}
