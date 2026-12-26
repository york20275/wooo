/**
 * 衣窩商城：Awin 商品資料同步（目前是 Stylevana）
 *
 * - 商品資料網址（含 API 金鑰）只存在 Cloudflare 機密變數 AWIN_FEED_URL，程式不記錄、不輸出它。
 * - 只收服飾和配件，依分類路徑判斷女裝／男裝與分類；美妝保養等其他商品略過。
 * - 「前往購買」直接用 Awin 給的 aw_deep_link，追蹤參數原封不動。
 * - 價格以美元計價時，用 settings.usd_twd（預設 32）換算成新台幣。
 * - 這次同步沒出現的舊商品改成下架（status = 'inactive'），不刪除，收藏和點擊紀錄都保留。
 */
import type { Env } from '../env';
import { getSettings, newId, now } from '../env';

export const AWIN_PROVIDER = 'awin';
const MAX_PRODUCTS = 4000; // 每次最多收幾件，避免超過 Worker 執行時間
const BATCH = 80;

type Gender = 'women' | 'men';

/** 逐行讀 gzip CSV（支援引號內的逗號、換行與 "" 跳脫） */
async function* csvRows(body: ReadableStream<Uint8Array>, gzip: boolean): AsyncGenerator<string[]> {
  const stream = gzip ? body.pipeThrough(new DecompressionStream('gzip')) : body;
  const reader = stream.pipeThrough(new TextDecoderStream()).getReader();
  let field = '';
  let row: string[] = [];
  let inQuotes = false;
  let pendingQuote = false; // 在引號內看到一個 "，要看下一個字元才知道是跳脫還是結束
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    for (let i = 0; i < value.length; i++) {
      const ch = value[i];
      if (inQuotes) {
        if (pendingQuote) {
          pendingQuote = false;
          if (ch === '"') { field += '"'; continue; }
          inQuotes = false; // 引號結束，這個字元照一般規則處理
        } else if (ch === '"') { pendingQuote = true; continue; }
        else { field += ch; continue; }
      }
      if (ch === '"' && field === '') { inQuotes = true; continue; }
      if (ch === ',') { row.push(field); field = ''; continue; }
      if (ch === '\n') { row.push(field); field = ''; yield row; row = []; continue; }
      if (ch === '\r') continue;
      field += ch;
    }
  }
  if (pendingQuote) inQuotes = false;
  if (field !== '' || row.length) { row.push(field); yield row; }
}

const has = (s: string, words: string[]) => words.some((w) => s.includes(w));

const NOT_FASHION = ['skin care', 'skincare', 'makeup', 'make-up', 'cosmetic', 'serum', 'toner', 'cleanser', 'sunscreen', 'mask pack', 'sheet mask', 'lipstick', 'foundation', 'cushion', 'shampoo', 'hair care', 'fragrance', 'perfume', 'supplement', 'nail', 'beauty', 'lotion', 'cream', 'essence', 'ampoule', 'moistur'];
const FASHION = ['clothing', 'apparel', 'fashion', 'wear', 'dress', 'skirt', 'top', 'shirt', 'blouse', 'tee', 't-shirt', 'sweater', 'knit', 'cardigan', 'hoodie', 'sweatshirt', 'jacket', 'coat', 'blazer', 'pants', 'trousers', 'jeans', 'shorts', 'leggings', 'bag', 'handbag', 'backpack', 'hat', 'cap', 'scarf', 'belt', 'jewelry', 'jewellery', 'earring', 'necklace', 'bracelet', 'socks', 'shoes', 'sneaker'];

/** 從分類文字判斷是不是服飾，以及性別和分類；不是服飾就回傳 null */
export function classify(text: string): { gender: Gender; category: string } | null {
  const s = ` ${text.toLowerCase()} `;
  if (!has(s, FASHION)) return null;
  // 分類路徑同時出現美妝字眼又沒有明確服飾分類，就當成美妝略過
  if (has(s, NOT_FASHION) && !has(s, ['clothing', 'apparel', 'fashion'])) return null;
  const men = /\b(men|mens|men's|male|homme)\b/.test(s) && !/\b(women|womens|women's|ladies)\b/.test(s);
  const gender: Gender = men ? 'men' : 'women';
  let category = '';
  if (has(s, ['dress', 'one-piece', 'jumpsuit'])) category = gender === 'women' ? 'dresses' : 'tops';
  else if (has(s, ['skirt'])) category = gender === 'women' ? 'skirts' : 'pants';
  else if (has(s, ['jacket', 'coat', 'blazer', 'cardigan', 'outer', 'parka', 'vest', 'padding', 'puffer'])) category = 'outer';
  else if (has(s, ['pants', 'trousers', 'jeans', 'shorts', 'leggings', 'jogger', 'slacks', 'bottom'])) category = 'pants';
  else if (has(s, ['top', 'shirt', 'blouse', 'tee', 'sweater', 'knit', 'hoodie', 'sweatshirt', 'camisole', 'tank', 'polo'])) category = 'tops';
  else if (has(s, ['bag', 'backpack', 'hat', 'cap', 'scarf', 'belt', 'jewel', 'earring', 'necklace', 'bracelet', 'ring', 'socks', 'accessor', 'wallet', 'sunglass', 'hair clip', 'shoes', 'sneaker', 'sandal'])) category = 'acc';
  if (!category) return null;
  return { gender, category };
}

const num = (s: string | undefined) => {
  const n = parseFloat(String(s ?? '').replace(/[^0-9.]/g, ''));
  return Number.isFinite(n) ? n : 0;
};

export interface SyncResult { ok: boolean; rows: number; fashion: number; added: number; updated: number; removed: number; skipped: number; message: string; categories?: Record<string, number> }

/** 只讀前幾千筆，統計分類文字（給後台檢查分類規則用，不寫資料庫） */
export async function sampleAwin(env: Env, limit = 3000) {
  const url = env.AWIN_FEED_URL;
  if (!url) return { ok: false, message: '還沒設定 AWIN_FEED_URL' };
  const res = await fetch(url);
  if (!res.ok || !res.body) return { ok: false, message: `下載失敗（HTTP ${res.status}）` };
  const gzip = /gzip|compression\/gzip/i.test(url) || (res.headers.get('content-type') || '').includes('gzip');
  let header: string[] | null = null;
  const cats: Record<string, number> = {};
  let rows = 0, fashion = 0;
  const examples: { cat: string; name: string; result: string }[] = [];
  for await (const r of csvRows(res.body, gzip)) {
    if (!header) { header = r.map((h) => h.trim()); continue; }
    const get = (k: string) => r[header!.indexOf(k)] ?? '';
    const cat = [get('merchant_category'), get('category_name'), get('merchant_product_category_path')].filter(Boolean).join(' | ');
    cats[cat] = (cats[cat] || 0) + 1;
    const c = classify(`${cat} ${get('product_name')}`);
    if (c) fashion++;
    if (examples.length < 40 && c) examples.push({ cat, name: get('product_name').slice(0, 80), result: `${c.gender}/${c.category}` });
    if (++rows >= limit) break;
  }
  const top = Object.entries(cats).sort((a, b) => b[1] - a[1]).slice(0, 60);
  return { ok: true, columns: header, rows, fashion, top, examples };
}

/** 下載商品資料、篩出服飾、寫進 shop_products */
export async function syncAwin(env: Env): Promise<SyncResult> {
  const url = env.AWIN_FEED_URL;
  const started = now();
  const result: SyncResult = { ok: false, rows: 0, fashion: 0, added: 0, updated: 0, removed: 0, skipped: 0, message: '' };
  const log = async () => {
    await env.DB.prepare('INSERT INTO shop_sync_runs (provider, started_at, finished_at, added, updated, removed, errors, message) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .bind(AWIN_PROVIDER, started, now(), result.added, result.updated, result.removed, result.ok ? 0 : 1, result.message.slice(0, 500)).run().catch(() => {});
  };
  if (!url) { result.message = '還沒設定 AWIN_FEED_URL'; await log(); return result; }

  const s = await getSettings(env.DB);
  const rate = Number(s.usd_twd) > 10 ? Number(s.usd_twd) : 32;

  let res: Response;
  try { res = await fetch(url); } catch (e) { result.message = `下載失敗：${String(e).slice(0, 120)}`; await log(); return result; }
  if (!res.ok || !res.body) { result.message = `下載失敗（HTTP ${res.status}）`; await log(); return result; }
  const gzip = /gzip/i.test(url) || (res.headers.get('content-type') || '').includes('gzip');

  // 先讀出現有的 awin 商品，判斷新增還是更新
  const existing = new Map<string, string>();
  const ex = await env.DB.prepare('SELECT id, external_id FROM shop_products WHERE provider = ?').bind(AWIN_PROVIDER).all<{ id: string; external_id: string }>();
  for (const r of ex.results) existing.set(r.external_id, r.id);

  const seen = new Set<string>();
  let header: string[] | null = null;
  let stmts: D1PreparedStatement[] = [];
  const flush = async () => { if (stmts.length) { await env.DB.batch(stmts); stmts = []; } };
  const t = now();

  try {
    for await (const r of csvRows(res.body, gzip)) {
      if (!header) { header = r.map((h) => h.trim()); continue; }
      result.rows++;
      const idx = (k: string) => header!.indexOf(k);
      const get = (k: string) => { const i = idx(k); return i >= 0 ? (r[i] ?? '').trim() : ''; };
      const extId = get('aw_product_id') || get('merchant_product_id');
      const link = get('aw_deep_link');
      const title = get('product_name');
      if (!extId || !title || !/^https:\/\//.test(link)) { result.skipped++; continue; }
      const cat = [get('merchant_category'), get('category_name'), get('merchant_product_category_path')].filter(Boolean).join(' | ');
      const c = classify(`${cat} ${title}`);
      if (!c) continue;
      if (seen.has(extId)) continue;
      const currency = (get('currency') || 'USD').toUpperCase();
      const fx = currency === 'TWD' ? 1 : rate;
      const price = Math.round(num(get('search_price') || get('store_price')) * fx);
      if (price <= 0) { result.skipped++; continue; }
      const rrp = Math.round(num(get('rrp_price') || get('product_price_old')) * fx);
      const orig = rrp > price ? rrp : null;
      const stockRaw = get('in_stock').toLowerCase();
      const inStock = stockRaw === '' || stockRaw === '1' || stockRaw === 'yes' || stockRaw === 'true' ? 1 : 0;
      const img = get('large_image') || get('merchant_image_url') || get('aw_image_url');
      if (!/^https:\/\//.test(img)) { result.skipped++; continue; }
      const brand = get('brand_name') || get('merchant_name') || 'Stylevana';
      const desc = get('description').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').slice(0, 600);
      seen.add(extId);
      result.fashion++;
      const id = existing.get(extId);
      if (id) {
        result.updated++;
        stmts.push(env.DB.prepare(`UPDATE shop_products SET gender = ?, category = ?, brand = ?, title = ?, description = ?, image_url = ?,
          price_twd = ?, original_price_twd = ?, in_stock = ?, affiliate_url = ?, source_url = ?, status = 'active', is_test = 0, synced_at = ? WHERE id = ?`)
          .bind(c.gender, c.category, brand, title.slice(0, 200), desc, img, price, orig, inStock, link, get('merchant_deep_link'), t, id));
      } else {
        result.added++;
        stmts.push(env.DB.prepare(`INSERT OR IGNORE INTO shop_products
          (id, provider, external_id, gender, category, brand, title, description, image_url, price_twd, original_price_twd, in_stock, ships_from_tw, affiliate_url, source_url, is_test, status, synced_at, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, 0, 'active', ?, ?)`)
          .bind(newId(), AWIN_PROVIDER, extId, c.gender, c.category, brand, title.slice(0, 200), desc, img, price, orig, inStock, link, get('merchant_deep_link'), t, t));
      }
      if (stmts.length >= BATCH) await flush();
      if (result.fashion >= MAX_PRODUCTS) break;
    }
    await flush();
    // 這次沒出現的舊商品改成下架（只在這次真的有讀到商品時才做，避免下載出錯把全部下架）
    if (result.fashion > 50) {
      const off = await env.DB.prepare("UPDATE shop_products SET status = 'inactive' WHERE provider = ? AND status = 'active' AND (synced_at IS NULL OR synced_at < ?)")
        .bind(AWIN_PROVIDER, t).run();
      result.removed = off.meta.changes || 0;
    }
    result.ok = true;
    result.message = `讀了 ${result.rows} 筆，服飾 ${result.fashion} 筆（新增 ${result.added}、更新 ${result.updated}、下架 ${result.removed}）`;
  } catch (e) {
    await flush().catch(() => {});
    result.message = `同步中斷：${String(e).slice(0, 200)}`;
  }
  await env.DB.prepare("INSERT INTO settings (key, value) VALUES ('shop_last_sync', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
    .bind(JSON.stringify({ at: now(), ...result })).run().catch(() => {});
  await log();
  return result;
}
