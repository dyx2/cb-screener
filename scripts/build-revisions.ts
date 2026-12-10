/**
 * 离线生成「下修承诺 / 重新计时日」数据 → public/revisions.json
 *
 * 数据链路：
 *   1. 巨潮资讯（cninfo）全文检索「不向下修正」，一次拿到全市场近两年的相关公告
 *      （东财公告接口有 EdgeOne WAF，批量请求会被 567 拦截，不适合脚本化）
 *   2. 按转债名称匹配到具体债，取每只债最新的一条公告
 *   3. 下载公告 PDF，用 pdfjs 抽文字，解析承诺期与重新计时日
 *
 * 用法：
 *   npm run revisions            # 增量：公告号没变的直接复用缓存
 *   npm run revisions -- --force # 忽略缓存，全部重下
 */

import fs from "node:fs";
import path from "node:path";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { fetchBonds } from "../src/api.ts";
import { parseRevision, type Revision, type RevisionFile } from "../src/revision.ts";

const OUT = path.resolve("public/revisions.json");
const CKPT = path.resolve(".cache/revisions-progress.json");
const FORCE = process.argv.includes("--force");

const SEARCH = "http://www.cninfo.com.cn/new/hisAnnouncement/query";
const PDF_BASE = "http://static.cninfo.com.cn/";
const UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/* ---------------- 巨潮检索 ---------------- */

interface CninfoItem {
  secCode: string;
  secName: string;
  announcementId: string;
  announcementTitle: string;
  announcementTime: number;
  adjunctUrl: string;
  orgId: string;
}

function monthsAgo(n: number): string {
  const d = new Date();
  d.setMonth(d.getMonth() - n);
  return d.toISOString().slice(0, 10);
}

async function searchPage(pageNum: number): Promise<{ items: CninfoItem[]; total: number }> {
  const body = new URLSearchParams({
    pageNum: String(pageNum),
    pageSize: "30",
    column: "szse",
    tabName: "fulltext",
    plate: "",
    stock: "",
    searchkey: "不向下修正",
    secid: "",
    category: "",
    trade: "",
    seDate: `${monthsAgo(24)}~${new Date().toISOString().slice(0, 10)}`,
    sortName: "",
    sortType: "",
    isHLtitle: "true",
  });

  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      const res = await fetch(SEARCH, {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
          "User-Agent": UA,
          Referer: "http://www.cninfo.com.cn/",
        },
        body,
        signal: AbortSignal.timeout(25_000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = await res.json();
      return {
        items: (json?.announcements ?? []) as CninfoItem[],
        total: Number(json?.totalRecordNum ?? 0),
      };
    } catch (e) {
      if (attempt === 3) throw e;
      await sleep(1500 * (attempt + 1));
    }
  }
  return { items: [], total: 0 };
}

/** 拉全部检索结果（584 条 ≈ 20 页） */
async function searchAll(): Promise<CninfoItem[]> {
  const first = await searchPage(1);
  const pages = Math.min(40, Math.ceil(first.total / 30));
  const all = [...first.items];
  for (let p = 2; p <= pages; p++) {
    await sleep(350);
    const page = await searchPage(p);
    all.push(...page.items);
    process.stdout.write(`\r  检索公告 ${all.length}/${first.total}（第 ${p}/${pages} 页）   `);
  }
  console.log("");
  return all;
}

/* ---------------- PDF 文本 ---------------- */

async function fetchPdfText(url: string): Promise<string> {
  const res = await fetch(url, {
    headers: { "User-Agent": UA, Referer: "http://www.cninfo.com.cn/" },
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) throw new Error(`PDF HTTP ${res.status}`);
  const buf = new Uint8Array(await res.arrayBuffer());

  const doc = await pdfjs.getDocument({ data: buf, useSystemFonts: true, verbosity: 0 }).promise;
  let text = "";
  try {
    for (let i = 1; i <= doc.numPages; i++) {
      const page = await doc.getPage(i);
      const content = await page.getTextContent();
      text += content.items.map((it: any) => it.str).join("") + "\n";
    }
  } finally {
    await doc.destroy();
  }
  return text;
}

const cleanTitle = (t: string) => (t || "").replace(/<[^>]+>/g, "");

/* ---------------- 缓存 ---------------- */

interface CacheEntry {
  art: string;
  v: Revision | null;
}
type Cache = Record<string, CacheEntry>;

function loadCache(): Cache {
  try {
    return JSON.parse(fs.readFileSync(CKPT, "utf8")) as Cache;
  } catch {
    return {};
  }
}

/* ---------------- 主流程 ---------------- */

const t0 = Date.now();
const bonds = await fetchBonds(true);
console.log(`行情 ${bonds.length} 只（${((Date.now() - t0) / 1000).toFixed(1)}s）`);

const byStock = new Map<string, typeof bonds>();
for (const b of bonds) {
  if (!b.stockCode) continue;
  const list = byStock.get(b.stockCode) ?? [];
  list.push(b);
  byStock.set(b.stockCode, list);
}

const announcements = await searchAll();
console.log(`检索到 ${announcements.length} 条「不向下修正」公告`);

// 同一只债可能公告多次，按时间升序，后面取最后一条
const sorted = [...announcements].sort((a, b) => a.announcementTime - b.announcementTime);

const cache = loadCache();
const result: Record<string, Revision | null> = {};
const jobs: { bondCode: string; bondName: string; stockCode: string; item: CninfoItem; title: string }[] = [];
const noNotice: string[] = [];

for (const bond of bonds) {
  if (!bond.stockCode) continue;
  let hit: CninfoItem | null = null;
  let hitTitle = "";
  for (const a of sorted) {
    if (a.secCode !== bond.stockCode) continue;
    const title = cleanTitle(a.announcementTitle);
    if (!title.includes(bond.name)) continue;
    hit = a;
    hitTitle = title;
  }
  if (!hit) {
    noNotice.push(bond.code);
    result[bond.code] = null;
    continue;
  }
  jobs.push({ bondCode: bond.code, bondName: bond.name, stockCode: bond.stockCode, item: hit, title: hitTitle });
}

console.log(`有公告的转债 ${jobs.length} 只，需要下载 PDF ${jobs.length} 份`);

/* ---------------- 并发下载 + 解析 ---------------- */

let done = 0;
let fails = 0;

async function processJob(job: (typeof jobs)[number]) {
  const key = job.bondCode;
  const art = job.item.adjunctUrl;

  if (!FORCE && cache[key]?.art === art) {
    result[key] = cache[key].v;
    done++;
    return;
  }

  const noticeDate = new Date(job.item.announcementTime).toISOString().slice(0, 10);
  let parsed = { restartDate: null, commitStart: null, commitEnd: null, method: null as Revision["method"] };

  try {
    await sleep(Math.random() * 300);
    const url = job.item.adjunctUrl.startsWith("http")
      ? job.item.adjunctUrl
      : PDF_BASE + job.item.adjunctUrl.replace(/^\//, "");
    const text = await fetchPdfText(url);
    parsed = parseRevision(text, noticeDate);
  } catch (e) {
    fails++;
  }

  const rev: Revision = {
    bondCode: job.bondCode,
    stockCode: job.stockCode,
    noticeDate,
    commitStart: parsed.commitStart,
    commitEnd: parsed.commitEnd,
    restartDate: parsed.restartDate,
    artCode: job.item.announcementId,
    title: job.title,
    method: parsed.method,
  };

  cache[key] = { art, v: rev };
  result[key] = rev;
  done++;
}

const CONC = 4;
let head = 0;
await Promise.all(
  Array.from({ length: CONC }, async () => {
    for (;;) {
      const i = head++;
      if (i >= jobs.length) return;
      await processJob(jobs[i]);
      if (done % 10 === 0 || done === jobs.length) {
        process.stdout.write(`\r  解析公告 ${done}/${jobs.length}  失败 ${fails}   `);
      }
    }
  })
);

fs.mkdirSync(path.dirname(CKPT), { recursive: true });
fs.writeFileSync(CKPT, JSON.stringify(cache));

/* ---------------- 输出 ---------------- */

const file: RevisionFile & { failures: number } = {
  generatedAt: new Date().toISOString(),
  coverage: Object.keys(result).length,
  failures: fails,
  bonds: result,
};

fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, JSON.stringify(file));

const vals = Object.values(result).filter(Boolean) as Revision[];
const active = vals.filter((v) => v.restartDate && Date.parse(v.restartDate) >= Date.now() - 86_400_000);

console.log(
  `\n完成：覆盖 ${Object.keys(result).length} 只，有公告 ${vals.length} 只，` +
    `解析出重算日 ${vals.filter((v) => v.restartDate).length} 只，仍生效 ${active.length} 只，` +
    `失败 ${fails} 只，耗时 ${((Date.now() - t0) / 1000).toFixed(0)}s`
);
console.log(`写入 ${path.relative(process.cwd(), OUT)}（${(fs.statSync(OUT).size / 1024).toFixed(1)}KB）`);

console.log("\n最近生效的 10 只：");
for (const v of active.sort((a, b) => (a.restartDate! < b.restartDate! ? -1 : 1)).slice(0, 10)) {
  console.log(`  ${v.bondCode} ${v.noticeDate} 公告 → 重算 ${v.restartDate}（${v.method}）`);
}