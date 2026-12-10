import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { fetchBonds, fetchDetail, type BondDetail } from "./api";
import { daysToRestart, loadRevisionFile, noticeUrl, type Revision } from "./revision";
import { loadRedeemFile } from "./redeem";
import { RATING_ORDER, ratingScore } from "./metrics";
import type { Bond, Filters, RedeemInfo } from "./types";

/* ========================= 工具 ========================= */

const nf = (v: number | null | undefined, d = 2) =>
  v == null || !isFinite(v) ? "—" : v.toFixed(d);

const pct = (v: number | null | undefined, d = 2) =>
  v == null || !isFinite(v) ? "—" : `${(v * 100).toFixed(d)}%`;

const timeStr = (ts: number) =>
  new Date(ts).toLocaleTimeString("zh-CN", { hour12: false });

/* ========================= 筛选 ========================= */

const DEFAULT_FILTERS: Filters = {
  search: "",
  priceMin: null,
  priceMax: null,
  premMax: null,
  doubleLowMax: null,
  ytmMin: null,
  ratingMin: "",
  scaleMax: null,
  yearsMin: null,
  redeemDistMin: null,
  redeemState: "",
  revisionState: "",
};

function isNum(v: unknown): v is number {
  return typeof v === "number" && isFinite(v);
}

function pass(b: Bond, f: Filters): boolean {
  if (f.search) {
    const q = f.search.trim().toLowerCase();
    if (
      !b.code.toLowerCase().includes(q) &&
      !b.name.toLowerCase().includes(q) &&
      !b.stockName.toLowerCase().includes(q)
    )
      return false;
  }
  if (isNum(f.priceMin) && b.price < f.priceMin) return false;
  if (isNum(f.priceMax) && b.price > f.priceMax) return false;
  if (isNum(f.premMax) && (b.premium == null || b.premium > f.premMax)) return false;
  if (isNum(f.doubleLowMax) && (b.doubleLow == null || b.doubleLow > f.doubleLowMax)) return false;
  if (isNum(f.ytmMin) && (b.ytm == null || b.ytm * 100 < f.ytmMin)) return false;
  if (f.ratingMin && b.ratingScore < ratingScore(f.ratingMin)) return false;
  if (isNum(f.scaleMax) && (b.scale == null || b.scale > f.scaleMax)) return false;
  if (isNum(f.yearsMin) && (b.yearsLeft == null || b.yearsLeft < f.yearsMin)) return false;
  if (isNum(f.redeemDistMin) && (b.redeemDist == null || b.redeemDist * 100 < f.redeemDistMin))
    return false;
  if (f.redeemState) {
    if (f.redeemState === "M") {
      if (!/临近到期/.test(b.redeemNote ?? "")) return false;
    } else if (b.redeemFlag !== f.redeemState) return false;
  }
  if (f.revisionState) {
    const d = daysToRestart(b.revision);
    const active = d != null && d >= 0;
    if (f.revisionState === "in" && !active) return false;
    if (f.revisionState === "none" && active) return false;
    if (f.revisionState === "any" && !b.revision) return false;
  }
  return true;
}

/* ========================= 列定义 ========================= */

type SortKey = keyof Bond;
type Dir = "asc" | "desc";

interface Col {
  key: SortKey;
  label: string;
  /** 自定义排序取值（不填则用 b[key]） */
  sortValue?: (b: Bond) => number | string | null;
  /** 首次点击时的方向，默认升序 */
  defaultDir?: Dir;
  align?: "left" | "right" | "center";
  cls?: (b: Bond) => string;
  render: (b: Bond) => React.ReactNode;
}

const COLS: Col[] = [
  {
    key: "code",
    label: "代码",
    render: (b) => <span className="mono muted">{b.code}</span>,
  },
  {
    key: "name",
    label: "名称 / 正股",
    render: (b) => (
      <div className="name-cell">
        <span className="bond-name">
          {b.name}
          {b.suspended && (
            <span className="tag-stop" data-tip="停牌：今日无成交，价格是最近一次收盘价">
              停
            </span>
          )}
        </span>
        <span className="stock-name">{b.stockName}</span>
      </div>
    ),
  },
  {
    key: "rating",
    label: "评级",
    align: "center",
    defaultDir: "desc",
    // 按信用等级排，而不是按字符串；无评级（0）两端都沉底
    sortValue: (b) => (b.ratingScore > 0 ? b.ratingScore : null),
    render: (b) => (
      <span
        className={`rating r-${b.rating.replace("+", "p").replace("-", "m")}`}
        data-tip={b.ratingScore > 0 ? `信用等级分 ${b.ratingScore}/${RATING_ORDER.length}` : "无评级"}
      >
        {b.rating}
      </span>
    ),
  },
  {
    key: "price",
    label: "价格",
    align: "right",
    cls: () => "strong",
    render: (b) => nf(b.price, 2),
  },
  {
    key: "changePct",
    label: "涨跌",
    align: "right",
    cls: (b) => (b.changePct == null ? "" : b.changePct > 0 ? "up" : b.changePct < 0 ? "down" : ""),
    render: (b) =>
      b.suspended || b.changePct == null
        ? "—"
        : `${b.changePct > 0 ? "+" : ""}${b.changePct.toFixed(2)}%`,
  },
  {
    key: "premium",
    label: "溢价率",
    align: "right",
    render: (b) => nf(b.premium, 2) + (b.premium == null ? "" : "%"),
  },
  {
    key: "doubleLow",
    label: "双低",
    align: "right",
    cls: (b) => (b.doubleLow != null && b.doubleLow <= 140 ? "good" : ""),
    render: (b) => nf(b.doubleLow, 1),
  },
  {
    key: "ytm",
    label: "YTM",
    align: "right",
    cls: (b) =>
      b.yearsLeft != null && b.yearsLeft < 0.15
        ? "dim"
        : b.ytm != null && b.ytm > 0
        ? "good"
        : b.ytm != null && b.ytm < 0
        ? "dim"
        : "",
    render: (b) =>
      b.yearsLeft != null && b.yearsLeft < 0.15 ? (
        <span data-tip="距到期不足 0.15 年，年化收益率已失真">—</span>
      ) : (
        <span data-tip={b.ytmAfterTax == null ? undefined : `税后约 ${pct(b.ytmAfterTax)}`}>
          {pct(b.ytm)}
        </span>
      ),
  },
  {
    key: "yearsLeft",
    label: "剩余年限",
    align: "right",
    render: (b) => nf(b.yearsLeft, 2),
  },
  {
    key: "scale",
    label: "规模",
    align: "right",
    render: (b) => (b.scale == null ? "—" : `${b.scale.toFixed(1)}亿`),
  },
  {
    key: "redeemDist",
    label: "距强赎",
    align: "right",
    cls: (b) => (b.redeemDist == null ? "" : b.redeemDist <= 0 ? "bad" : b.redeemDist < 0.05 ? "warn" : ""),
    render: (b) => {
      if (b.redeemDist != null) return pct(b.redeemDist, 1);
      const expiring = b.yearsLeft != null && b.yearsLeft < 0.15;
      return (
        <span className="muted" data-tip={expiring ? "临近到期，强赎已无法触发" : "缺少强赎触发价或正股价"}>
          —
        </span>
      );
    },
  },
  {
    key: "redeemFlag",
    label: "强赎",
    align: "left",
    sortValue: (b) =>
      b.redeemFlag === "Y" ? 999 : b.redeemFlag === "N" ? 500 : b.redeemCount ?? -1,
    render: (b) => {
      if (!b.redeemFlag) return <span className="muted">—</span>;
      if (b.redeemFlag === "Y")
        return (
          <span className="bad" data-tip={`强赎摘牌，最后交易日 ${b.redeemLastTrade ?? "—"}`}>
            已公告强赎
          </span>
        );
      if (b.redeemFlag === "N")
        return (
          <span className="info" data-tip={b.redeemNote ?? ""}>
            承诺不强赎
          </span>
        );
      if (b.redeemCount == null) {
        if (/临近到期/.test(b.redeemNote ?? ""))
          return (
            <span
              className="warn"
              data-tip={`到期摘牌，最后交易日 ${b.redeemLastTrade ?? "—"}（之后停止交易，只能转股或等兑付）`}
            >
              到期摘牌
            </span>
          );
        return <span className="muted">—</span>;
      }
      return (
        <span className={b.redeemCount >= 12 ? "warn" : "muted"} data-tip={b.redeemNote ?? ""}>
          {b.redeemCount}/15
        </span>
      );
    },
  },
  {
    key: "recountInDays",
    label: "重新计时",
    align: "right",
    sortValue: (b) => (b.redeemFlag === "N" ? b.recountInDays : null),
    render: (b) => {
      if (b.redeemFlag !== "N" || !b.recountDate) return <span className="muted">—</span>;
      const d = b.recountInDays;
      return (
        <span data-tip={`${b.recountDate} 起重新累计 30 个交易日`}>
          <span className="info mono">{b.recountDate.slice(5)}</span>
          {d != null && <span className="dim"> {d > 0 ? `+${d}天` : "已开始"}</span>}
        </span>
      );
    },
  },
  {
    key: "revision",
    label: "下修重算",
    align: "right",
    sortValue: (b) => {
      const d = daysToRestart(b.revision);
      return d == null ? null : d;
    },
    render: (b) => {
      const rev = b.revision;
      if (!rev) return <span className="muted">—</span>;
      const d = daysToRestart(rev);
      if (!rev.restartDate)
        return (
          <span className="muted" data-tip={`${rev.noticeDate} 公告，正文未解析出重新计算日`}>
            —
          </span>
        );
      if (d != null && d < 0)
        return (
          <span className="dim" data-tip={`承诺期已于 ${rev.commitEnd} 届满`}>
            已解除
          </span>
        );
      return (
        <span data-tip={`${rev.noticeDate} 公告不向下修正，承诺至 ${rev.commitEnd}`}>
          <span className="warn mono">{rev.restartDate.slice(5)}</span>
          {d != null && <span className="dim"> +{d}天</span>}
        </span>
      );
    },
  },
];

/** 列显示顺序：改这里即可调整布局（评级放最后，条款类紧跟溢价率） */
const COLUMN_ORDER: SortKey[] = [
  "code",
  "name",
  "price",
  "changePct",
  "premium",
  "redeemFlag",
  "recountInDays",
  "revision",
  "doubleLow",
  "ytm",
  "yearsLeft",
  "scale",
  "redeemDist",
  "rating",
];

COLS.sort((a, b) => COLUMN_ORDER.indexOf(a.key) - COLUMN_ORDER.indexOf(b.key));

/* ========================= 预设 ========================= */

const PRESETS: { label: string; hint: string; filters: Partial<Filters>; sort: { key: SortKey; dir: Dir } }[] = [
  {
    label: "双低",
    hint: "价格 + 溢价率 从小到大",
    filters: { priceMax: 115, premMax: 30, doubleLowMax: 140 },
    sort: { key: "doubleLow", dir: "asc" },
  },
  {
    label: "高 YTM",
    hint: "到期收益率为正，向下有保护",
    filters: { ytmMin: 0, priceMax: 115 },
    sort: { key: "ytm", dir: "desc" },
  },
  {
    label: "低溢价",
    hint: "跟涨能力强",
    filters: { premMax: 10 },
    sort: { key: "premium", dir: "asc" },
  },
  {
    label: "小盘",
    hint: "规模 5 亿以下，弹性大",
    filters: { scaleMax: 5 },
    sort: { key: "scale", dir: "asc" },
  },
  {
    label: "低价",
    hint: "110 元以下，债性为主",
    filters: { priceMax: 110 },
    sort: { key: "price", dir: "asc" },
  },
];

/** 一组转债的中位数指标 */
function calcMedians(list: Bond[]) {
  const med = (vals: number[]) => {
    if (!vals.length) return null;
    const a = [...vals].sort((x, y) => x - y);
    const m = a.length >> 1;
    return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
  };
  const pick = (get: (b: Bond) => number | null) =>
    med(list.map(get).filter((x): x is number => typeof x === "number" && isFinite(x)));

  return {
    price: pick((b) => b.price),
    premium: pick((b) => b.premium),
    doubleLow: pick((b) => b.doubleLow),
    ytm: pick((b) => b.ytm),
    years: pick((b) => b.yearsLeft),
  };
}

/**
 * 中位数展示项：筛选生效时并排给出全市场基准。
 * market 为 null 表示不显示对照（未筛选，或就是全市场）。
 */
function MedItem({
  label,
  cur,
  market,
  fmt,
}: {
  label: string;
  cur: number | null;
  market: number | null;
  fmt: (v: number | null) => string;
}) {
  return (
    <span className="med-item">
      {label}
      <b>{fmt(cur)}</b>
      {market != null && <em>全市场 {fmt(market)}</em>}
    </span>
  );
}

/** 全局即时提示：替代原生 title（原生要悬停约 1 秒才出） */
function Tooltip() {
  const [tip, setTip] = useState<{ text: string; x: number; y: number } | null>(null);
  const current = useRef<HTMLElement | null>(null);

  useEffect(() => {
    const onOver = (e: MouseEvent) => {
      const el = (e.target as HTMLElement | null)?.closest?.("[data-tip]") as HTMLElement | null;
      if (!el) return;
      const text = el.getAttribute("data-tip");
      if (!text) return;
      // 同一元素内移动不重复触发渲染
      if (el === current.current) return;
      current.current = el;
      setTip({ text, x: e.clientX, y: e.clientY });
    };
    const onMove = (e: MouseEvent) => {
      if (!current.current) return;
      setTip((t) => (t ? { ...t, x: e.clientX, y: e.clientY } : t));
    };
    const onOut = (e: MouseEvent) => {
      const el = (e.target as HTMLElement | null)?.closest?.("[data-tip]");
      if (!el) return;
      current.current = null;
      setTip(null);
    };
    const clear = () => {
      current.current = null;
      setTip(null);
    };

    document.addEventListener("mouseover", onOver);
    document.addEventListener("mousemove", onMove);
    document.addEventListener("mouseout", onOut);
    window.addEventListener("scroll", clear, true);
    return () => {
      document.removeEventListener("mouseover", onOver);
      document.removeEventListener("mousemove", onMove);
      document.removeEventListener("mouseout", onOut);
      window.removeEventListener("scroll", clear, true);
    };
  }, []);

  if (!tip) return null;
  const left = Math.min(tip.x + 14, window.innerWidth - 340);
  const top = Math.min(tip.y + 18, window.innerHeight - 72);
  return (
    <div className="tip-pop" style={{ left: Math.max(8, left), top: Math.max(8, top) }}>
      {tip.text}
    </div>
  );
}

/* ========================= 主组件 ========================= */

export default function App() {
  const [bonds, setBonds] = useState<Bond[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [updatedAt, setUpdatedAt] = useState<number | null>(null);
  const [loadedOnce, setLoadedOnce] = useState(false);

  const [filters, setFilters] = useState<Filters>(() => {
    try {
      const s = localStorage.getItem("cb.filters");
      return s ? { ...DEFAULT_FILTERS, ...JSON.parse(s) } : DEFAULT_FILTERS;
    } catch {
      return DEFAULT_FILTERS;
    }
  });
  const [sort, setSort] = useState<{ key: SortKey; dir: Dir }>({ key: "doubleLow", dir: "asc" });
  const [detailCode, setDetailCode] = useState<string | null>(null);

  // 条款类数据由离线脚本预生成，前端只读静态文件
  const [revisions, setRevisions] = useState<Record<string, Revision | null>>({});
  const [revisionAt, setRevisionAt] = useState<string | null>(null);
  const [redeemMap, setRedeemMap] = useState<Record<string, RedeemInfo>>({});
  const [redeemAt, setRedeemAt] = useState<string | null>(null);

  const load = useCallback(async (force: boolean) => {
    setLoading(true);
    setError(null);
    try {
      const data = await fetchBonds(force);
      setBonds(data);
      setUpdatedAt(Date.now());
    } catch (e) {
      setError((e as Error).message || "获取数据失败");
    } finally {
      setLoading(false);
      setLoadedOnce(true);
    }
  }, []);

  const loadSnapshots = useCallback(async () => {
    const [revFile, redeemFile] = await Promise.all([loadRevisionFile(), loadRedeemFile()]);
    if (revFile) {
      setRevisions(revFile.bonds);
      setRevisionAt(revFile.generatedAt?.slice(0, 10) ?? null);
    }
    if (redeemFile) {
      setRedeemMap(redeemFile.bonds);
      setRedeemAt(redeemFile.generatedAt?.slice(0, 10) ?? null);
    }
  }, []);

  useEffect(() => {
    loadSnapshots();
  }, [loadSnapshots]);

  useEffect(() => {
    load(false);
  }, [load]);

  useEffect(() => {
    try {
      localStorage.setItem("cb.filters", JSON.stringify(filters));
    } catch {
      /* ignore */
    }
  }, [filters]);

  /** 把扫描到的下修信息合并进每一行 */
  const view = useMemo(
    () =>
      bonds.map((b) => {
        const r = redeemMap[b.code];
        const merged: Bond = r
          ? {
              ...b,
              redeemFlag: r.flag,
              redeemCount: r.count,
              redeemNeed: r.need,
              recountDate: r.recountDate,
              recountInDays: r.daysToRecount,
              redeemLastTrade: r.lastTradeDate,
              redeemNote: r.note,
            }
          : b;
        return b.code in revisions ? { ...merged, revision: revisions[b.code] } : merged;
      }),
    [bonds, revisions, redeemMap]
  );

  const filtered = useMemo(() => {
    const list = view.filter((b) => pass(b, filters));
    const col = COLS.find((c) => c.key === sort.key);
    const val = (x: Bond) => (col?.sortValue ? col.sortValue(x) : x[sort.key]);
    list.sort((a, b) => {
      const av = val(a);
      const bv = val(b);
      const an = av == null;
      const bn = bv == null;
      if (an || bn) return an && bn ? 0 : an ? 1 : -1;
      const base =
        typeof av === "number" && typeof bv === "number"
          ? av - bv
          : String(av).localeCompare(String(bv), "zh-CN");
      return sort.dir === "asc" ? base : -base;
    });
    return list;
  }, [view, filters, sort]);


  /** 当前筛选结果 vs 全市场的分位基准 */
  const medians = useMemo(() => calcMedians(filtered), [filtered]);
  const marketMedians = useMemo(() => calcMedians(bonds), [bonds]);
  const filtering = bonds.length > 0 && filtered.length !== bonds.length;

  const set = <K extends keyof Filters>(k: K, v: Filters[K]) =>
    setFilters((f) => ({ ...f, [k]: v }));

  const numInput = (k: keyof Filters, placeholder: string, step = "0.1") => (
    <input
      type="number"
      step={step}
      placeholder={placeholder}
      value={(filters[k] as number | null) ?? ""}
      onChange={(e) => set(k, (e.target.value === "" ? null : Number(e.target.value)) as never)}
    />
  );

  const applyPreset = (p: (typeof PRESETS)[number]) => {
    setFilters({ ...DEFAULT_FILTERS, ...p.filters, search: filters.search });
    setSort(p.sort);
  };

  /** 只清筛选条件，保留当前排序 */
  const clearFilters = () => setFilters(DEFAULT_FILTERS);

  const activeFilterCount = useMemo(() => {
    let n = 0;
    if (filters.search.trim()) n++;
    for (const k of [
      "priceMin",
      "priceMax",
      "premMax",
      "doubleLowMax",
      "ytmMin",
      "scaleMax",
      "yearsMin",
      "redeemDistMin",
    ] as const) {
      if (typeof filters[k] === "number") n++;
    }
    if (filters.ratingMin) n++;
    if (filters.redeemState) n++;
    if (filters.revisionState) n++;
    return n;
  }, [filters]);

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <span className="logo">转</span>
          <div>
            <h1>可转债筛选器</h1>
            <p className="sub">
              {updatedAt ? `数据获取于 ${timeStr(updatedAt)}` : "尚未获取数据"}
              {bonds.length > 0 && ` · 全市场 ${bonds.length} 只`}
            </p>
          </div>
        </div>

        <div className="actions">
          {error && (
            <span className="err" data-tip={error}>
              ⚠ {error}
            </span>
          )}
          {redeemAt && (
            <span className="err2" data-tip="强赎状态每日离线快照，不是实时数据">
              强赎 {redeemAt.slice(5)}
            </span>
          )}
          {revisionAt && (
            <span className="err2" data-tip="下修承诺每日离线快照，不是实时数据">
              下修 {revisionAt.slice(5)}
            </span>
          )}
          <button className="refresh" onClick={() => load(true)} disabled={loading}>
            {loading ? <span className="spin" /> : "↻"} {loading ? "获取中…" : "刷新数据"}
          </button>
        </div>
      </header>

      <div className="body">
        <aside className="sidebar">
          <div className="side-title">筛选条件</div>

          <div className="fields">
            <label className="field span2">
              <span>搜索</span>
              <input
                type="text"
                placeholder="代码 / 名称 / 正股"
                value={filters.search}
                onChange={(e) => set("search", e.target.value)}
              />
            </label>

            <div className="field span2">
              <span>价格区间</span>
              <div className="row">
                {numInput("priceMin", "下限")}
                {numInput("priceMax", "上限")}
              </div>
            </div>

            <label className="field">
              <span>溢价率 ≤ %</span>
              {numInput("premMax", "不限")}
            </label>

            <label className="field">
              <span>双低 ≤</span>
              {numInput("doubleLowMax", "不限")}
            </label>

            <label className="field">
              <span>YTM ≥ %</span>
              {numInput("ytmMin", "不限")}
            </label>

            <label className="field">
              <span>剩余年限 ≥</span>
              {numInput("yearsMin", "不限")}
            </label>

            <label className="field">
              <span>规模 ≤ 亿</span>
              {numInput("scaleMax", "不限")}
            </label>

            <label className="field">
              <span>距强赎 ≥ %</span>
              {numInput("redeemDistMin", "不限")}
            </label>

            <label className="field span2">
              <span>评级 ≥</span>
              <select value={filters.ratingMin} onChange={(e) => set("ratingMin", e.target.value)}>
                <option value="">不限</option>
                {RATING_ORDER.slice(0, 10).map((r) => (
                  <option key={r} value={r}>
                    {r}
                  </option>
                ))}
              </select>
            </label>

            <label className="field span2">
              <span>强赎状态</span>
              <select
                value={filters.redeemState}
                onChange={(e) => set("redeemState", e.target.value as Filters["redeemState"])}
              >
                <option value="">不限</option>
                <option value="Y">已公告强赎</option>
                <option value="N">承诺期内（不强赎）</option>
                <option value="X">未满足条件</option>
                <option value="M">临近到期摘牌</option>
              </select>
            </label>

            <label className="field span2">
              <span>下修承诺</span>
              <select
                value={filters.revisionState}
                onChange={(e) => set("revisionState", e.target.value as Filters["revisionState"])}
              >
                <option value="">不限</option>
                <option value="in">承诺期内（不下修）</option>
                <option value="none">无生效承诺</option>
                <option value="any">有不下修公告</option>
              </select>
            </label>

            <button
              className="ghost span2"
              onClick={clearFilters}
              disabled={activeFilterCount === 0}
            >
              {activeFilterCount > 0 ? `清除筛选（${activeFilterCount} 项）` : "暂无筛选条件"}
            </button>
          </div>
        </aside>

        <main className="main">
          <div className="presets">
            {PRESETS.map((p) => (
              <button key={p.label} className="preset" data-tip={p.hint} onClick={() => applyPreset(p)}>
                {p.label}
              </button>
            ))}
            {activeFilterCount > 0 && (
              <button
                className="clear-btn"
                onClick={clearFilters}
                data-tip="清除全部筛选条件（保留排序）"
              >
                ✕ 清除筛选
              </button>
            )}
            <span className="count">
              筛出 <b>{filtered.length}</b> / {bonds.length} 只
            </span>
          </div>

          <div className="medians" data-tip="左边是当前筛选结果，右边「全市场」是全部在市转债的基准">
            <span className="med-label">中位数</span>
            <MedItem
              label="价格"
              cur={medians.price}
              market={filtering ? marketMedians.price : null}
              fmt={(v) => nf(v, 2)}
            />
            <MedItem
              label="溢价率"
              cur={medians.premium}
              market={filtering ? marketMedians.premium : null}
              fmt={(v) => `${nf(v, 1)}%`}
            />
            <MedItem
              label="双低"
              cur={medians.doubleLow}
              market={filtering ? marketMedians.doubleLow : null}
              fmt={(v) => nf(v, 1)}
            />
            <MedItem
              label="YTM"
              cur={medians.ytm}
              market={filtering ? marketMedians.ytm : null}
              fmt={(v) => pct(v, 2)}
            />
            <MedItem
              label="剩余"
              cur={medians.years}
              market={filtering ? marketMedians.years : null}
              fmt={(v) => `${nf(v, 2)}年`}
            />
            <span className="med-note">
              {filtering ? `${filtered.length} / ${bonds.length} 只` : `${bonds.length} 只`}
            </span>
          </div>

          <div className="table-wrap">
            {!loadedOnce && loading && <div className="placeholder">正在获取行情数据…</div>}
            {loadedOnce && bonds.length === 0 && !loading && (
              <div className="placeholder">暂无数据，点击右上角「刷新数据」重试</div>
            )}

            {bonds.length > 0 && (
              <table className="grid">
                <thead>
                  <tr>
                    {COLS.map((c) => (
                      <th
                        key={c.key}
                        className={`${c.align ?? "left"} ${sort.key === c.key ? "sorted" : ""}`}
                        onClick={() =>
                          setSort((s) =>
                            s.key === c.key
                              ? { key: c.key, dir: s.dir === "asc" ? "desc" : "asc" }
                              : { key: c.key, dir: c.defaultDir ?? "asc" }
                          )
                        }
                      >
                        {c.label}
                        {sort.key === c.key && (
                          <span className="arrow">{sort.dir === "asc" ? "▲" : "▼"}</span>
                        )}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {filtered.map((b) => (
                    <tr key={b.code} onClick={() => setDetailCode(b.code)}>
                      {COLS.map((c) => (
                        <td key={c.key} className={`${c.align ?? "left"} ${c.cls ? c.cls(b) : ""}`}>
                          {c.render(b)}
                        </td>
                      ))}
                    </tr>
                  ))}
                  {filtered.length === 0 && (
                    <tr>
                      <td colSpan={COLS.length} className="empty">
                        没有符合条件的转债，放宽一点条件试试
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            )}
          </div>

          <footer className="foot">
            数据来源东方财富数据中心（非官方接口，约 15 秒延迟，非实时逐笔）。双低 = 价格 + 转股溢价率×100，
            越小越便宜。距强赎 = 正股还需上涨多少才触及强赎触发价，负数代表已高于触发价；距到期不足 0.15 年的不适用。YTM 为税前口径：票息按年付、
            末期按条款中的到期赎回价折现，税后约低 0.3~0.8 个百分点；距到期不足 0.15 年时年化已失真，显示为「—」。
            规模为发行规模，非剩余规模。「强赎」一列来自集思录：Y=已公告强赎，N=已公告不强赎（承诺期内），
            其余为当前 30 个交易日窗口内的达标天数。「下修重算」由每日离线的公告扫描生成：从「不向下修正转股价格」
            公告正文解析承诺期截止日，次日即重新起算 30 个交易日；承诺已届满显示「已解除」。
            该数据非实时，页头会标出生成日期。
          </footer>
        </main>
      </div>

      <Tooltip />

      {detailCode && (
        <DetailModal
          code={detailCode}
          bond={view.find((b) => b.code === detailCode)}
          onClose={() => setDetailCode(null)}
        />
      )}
    </div>
  );
}

/* ========================= 详情弹窗 ========================= */

function DetailModal({
  code,
  bond,
  onClose,
}: {
  code: string;
  bond?: Bond;
  onClose: () => void;
}) {
  const [detail, setDetail] = useState<BondDetail | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    setDetail(null);
    setErr(null);
    fetchDetail(code)
      .then((d) => alive && setDetail(d))
      .catch((e) => alive && setErr((e as Error).message));
    return () => {
      alive = false;
    };
  }, [code]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div className="overlay" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <div>
            <h2>
              {detail?.SECURITY_NAME_ABBR ?? "…"}{" "}
              <span className="mono muted">{code}</span>
            </h2>
            <p className="sub">{detail?.SECURITY_SHORT_NAME ?? ""}</p>
          </div>
          <button className="close" onClick={onClose}>
            ✕
          </button>
        </div>

        {err && <div className="placeholder">{err}</div>}
        {!detail && !err && <div className="placeholder">加载条款…</div>}

        {detail && (
          <div className="modal-body">
            <dl className="kv">
              <div>
                <dt>评级</dt>
                <dd>{detail.RATING ?? "—"}</dd>
              </div>
              <div>
                <dt>发行规模</dt>
                <dd>{detail.ACTUAL_ISSUE_SCALE ? `${detail.ACTUAL_ISSUE_SCALE} 亿` : "—"}</dd>
              </div>
              <div>
                <dt>债价</dt>
                <dd>{detail.CURRENT_BOND_PRICE ?? "—"}</dd>
              </div>
              <div>
                <dt>转股价</dt>
                <dd>{detail.TRANSFER_PRICE ?? "—"}</dd>
              </div>
              <div>
                <dt>转股价值</dt>
                <dd>{detail.TRANSFER_VALUE ?? "—"}</dd>
              </div>
              <div>
                <dt>溢价率</dt>
                <dd>{detail.TRANSFER_PREMIUM_RATIO ?? "—"}%</dd>
              </div>
              <div>
                <dt>正股价</dt>
                <dd>{detail.CONVERT_STOCK_PRICE ?? "—"}</dd>
              </div>
              <div>
                <dt>正股 PB</dt>
                <dd>{detail.PBV_RATIO ?? "—"}</dd>
              </div>
              <div>
                <dt>强赎触发价</dt>
                <dd>{detail.REDEEM_TRIG_PRICE ?? "—"}</dd>
              </div>
              <div>
                <dt>回售触发价</dt>
                <dd>{detail.RESALE_TRIG_PRICE ?? "—"}</dd>
              </div>
              <div>
                <dt>起息日</dt>
                <dd>{detail.VALUE_DATE?.slice(0, 10) ?? "—"}</dd>
              </div>
              <div>
                <dt>到期日</dt>
                <dd>{detail.EXPIRE_DATE?.slice(0, 10) ?? "—"}</dd>
              </div>
              <div>
                <dt>强赎状态</dt>
                <dd>
                  {bond?.redeemFlag === "Y"
                    ? "已公告强赎"
                    : bond?.redeemFlag === "N"
                    ? "承诺不强赎"
                    : bond?.redeemCount != null
                    ? `${bond.redeemCount}/15`
                    : "—"}
                </dd>
              </div>
              <div>
                <dt>重新计时日</dt>
                <dd>{bond?.redeemFlag === "N" ? bond.recountDate ?? "—" : "—"}</dd>
              </div>
              <div>
                <dt>下修承诺</dt>
                <dd>
                  {bond?.revision
                    ? daysToRestart(bond.revision) != null && daysToRestart(bond.revision)! >= 0
                      ? "承诺期内"
                      : "已解除"
                    : "—"}
                </dd>
              </div>
              <div>
                <dt>下修重算日</dt>
                <dd>{bond?.revision?.restartDate ?? "—"}</dd>
              </div>
            </dl>

            {bond?.revision && (
              <p className="note">
                {bond.revision.noticeDate} 公告不向下修正转股价格
                {bond.revision.commitEnd ? `，承诺期至 ${bond.revision.commitEnd}` : ""}
                {bond.revision.restartDate
                  ? `，${bond.revision.restartDate} 起重新累计 30 个交易日`
                  : ""}
                。{" "}
                <a href={noticeUrl(bond.revision) ?? "#"} target="_blank" rel="noreferrer">
                  查看公告原文 ↗
                </a>
              </p>
            )}

            {bond?.redeemFlag === "N" && bond.recountDate && (
              <p className="note">
                公司已公告不行使提前赎回权，{bond.recountDate} 起重新累计 30 个交易日
                （需 ≥15 日收盘价达到转股价的 130%）。
              </p>
            )}

            <Section title="票息结构" text={detail.INTEREST_RATE_EXPLAIN} />
            <Section title="强赎条款" text={detail.REDEEM_CLAUSE} />
            <Section title="回售条款" text={detail.RESALE_CLAUSE} />
          </div>
        )}
      </div>
    </div>
  );
}

function Section({ title, text }: { title: string; text?: string | null }) {
  if (!text) return null;
  return (
    <section className="clause">
      <h3>{title}</h3>
      <p>{text}</p>
    </section>
  );
}
