/**
 * 衣窩 woo！服飾聯盟導購商城（/shop）
 *
 * 第一階段：用測試商品（Mock Provider）搭好架子。
 * - 商城總開關 settings.shop_enabled 預設關閉：關閉時只有 GM 能預覽，其他人看到 404，不影響社群。
 * - 測試商品一律 is_test = 1，只在 GM 預覽時出現；正式開放後前台永遠不顯示測試商品。
 * - 不自行販售：「前往購買」記錄點擊後 302 到聯盟商原始分潤連結，追蹤參數原封不動。
 */
import { Hono } from 'hono';
import type { AppEnv, Env, User } from '../env';
import { getSettings, imgUrl, newId, now } from '../env';

export const SHOP_NAME = '衣窩 woo！';
const TAGLINE = '衣起探索，穿出自我。';
const TAGLINE_EN = 'Explore Fashion. Express Yourself.';
const SEO_TITLE = '衣窩 woo！｜男女服飾・流行穿搭・時尚選物';
const INTRO = '衣窩 woo！匯集各大服飾品牌、流行單品與個性穿搭，透過專屬穿搭顧問、每日風格推薦及社群分享，讓你輕鬆探索適合自己的時尚風格。';

type Gender = 'women' | 'men';
export const CATEGORIES: Record<Gender, [string, string][]> = {
  women: [['tops', '上衣'], ['dresses', '洋裝'], ['pants', '褲裝'], ['skirts', '裙裝'], ['outer', '外套'], ['acc', '包包配件']],
  men: [['tops', '上衣'], ['pants', '褲裝'], ['outer', '外套'], ['acc', '配件']],
};
const GENDER_NAME: Record<Gender, string> = { women: '女裝', men: '男裝' };

interface Product {
  id: string; provider: string; external_id: string; gender: Gender; category: string; brand: string; title: string;
  description: string; image_url: string; price_twd: number; original_price_twd: number | null; in_stock: number;
  ships_from_tw: number; affiliate_url: string; source_url: string; is_test: number; status: string;
}

// ---------- 資料表（非破壞性：只新增，不改社群原有資料表） ----------
let schemaReady = false;
export async function ensureShop(env: Env) {
  if (schemaReady) return;
  const done = await env.DB.prepare("SELECT value FROM settings WHERE key = 'shop_schema'").first<{ value: string }>();
  if (done?.value !== '1') {
    await env.DB.batch([
      env.DB.prepare(`CREATE TABLE IF NOT EXISTS shop_products (
        id TEXT PRIMARY KEY, provider TEXT NOT NULL, external_id TEXT NOT NULL, gender TEXT NOT NULL, category TEXT NOT NULL,
        brand TEXT NOT NULL DEFAULT '', title TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', image_url TEXT NOT NULL DEFAULT '',
        price_twd INTEGER NOT NULL DEFAULT 0, original_price_twd INTEGER, in_stock INTEGER NOT NULL DEFAULT 1,
        ships_from_tw INTEGER NOT NULL DEFAULT 0, affiliate_url TEXT NOT NULL, source_url TEXT NOT NULL DEFAULT '',
        is_test INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'active', synced_at INTEGER, created_at INTEGER NOT NULL,
        UNIQUE (provider, external_id))`),
      env.DB.prepare('CREATE INDEX IF NOT EXISTS idx_shop_products_list ON shop_products (status, is_test, gender, category, created_at)'),
      env.DB.prepare(`CREATE TABLE IF NOT EXISTS shop_clicks (
        id INTEGER PRIMARY KEY AUTOINCREMENT, product_id TEXT NOT NULL, user_id TEXT, source TEXT NOT NULL DEFAULT 'shop', created_at INTEGER NOT NULL)`),
      env.DB.prepare('CREATE INDEX IF NOT EXISTS idx_shop_clicks_product ON shop_clicks (product_id, created_at)'),
      env.DB.prepare('CREATE INDEX IF NOT EXISTS idx_shop_clicks_time ON shop_clicks (created_at)'),
      env.DB.prepare(`CREATE TABLE IF NOT EXISTS shop_favorites (
        user_id TEXT NOT NULL, product_id TEXT NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY (user_id, product_id))`),
      env.DB.prepare('CREATE INDEX IF NOT EXISTS idx_shop_fav_product ON shop_favorites (product_id)'),
      env.DB.prepare(`CREATE TABLE IF NOT EXISTS shop_sync_runs (
        id INTEGER PRIMARY KEY AUTOINCREMENT, provider TEXT NOT NULL, started_at INTEGER NOT NULL, finished_at INTEGER,
        added INTEGER NOT NULL DEFAULT 0, updated INTEGER NOT NULL DEFAULT 0, removed INTEGER NOT NULL DEFAULT 0, errors INTEGER NOT NULL DEFAULT 0, message TEXT)`),
      env.DB.prepare("INSERT INTO settings (key, value) VALUES ('shop_schema', '1') ON CONFLICT(key) DO UPDATE SET value = excluded.value"),
    ]);
    const n = await env.DB.prepare('SELECT COUNT(*) AS n FROM shop_products').first<{ n: number }>();
    if (!n?.n) await seedMock(env);
  }
  schemaReady = true;
}

// ---------- Mock Provider：測試商品（全部 is_test = 1，圖片是灰階示意圖，不是 AI 圖也不是別人的照片） ----------
const MOCK: [Gender, string, string[]][] = [
  ['women', 'tops', ['短版針織上衣', '法式方領襯衫', '落肩寬鬆 T 恤', '泡泡袖雪紡上衣', '條紋船領長袖', '無袖坑條背心', '蕾絲拼接上衣', '翻領 Polo 衫']],
  ['women', 'dresses', ['碎花綁帶洋裝', '針織長版洋裝', '方領泡袖洋裝', '素面吊帶洋裝', '格紋襯衫洋裝', '小黑裙']],
  ['women', 'pants', ['高腰寬褲', '直筒牛仔褲', '西裝打褶褲', '運動束口褲', '燈芯絨長褲', '短褲']],
  ['women', 'skirts', ['百褶長裙', 'A 字牛仔裙', '緞面魚尾裙', '格紋短裙', '開衩直筒裙']],
  ['women', 'outer', ['短版牛仔外套', '針織開襟外套', '長版風衣', '西裝外套', '鋪棉背心', '羽絨短外套']],
  ['women', 'acc', ['帆布托特包', '迷你斜背包', '細版皮帶', '毛呢貝蕾帽', '珍珠耳環', '絲巾']],
  ['men', 'tops', ['重磅素 T', '牛津襯衫', '圓領大學 T', '連帽 T', '條紋長袖 T', '亞麻襯衫']],
  ['men', 'pants', ['錐形工作褲', '直筒牛仔褲', '休閒短褲', '運動長褲']],
  ['men', 'outer', ['教練外套', '飛行外套', '丹寧外套', '機能防風外套']],
  ['men', 'acc', ['棒球帽', '後背包', '帆布腰包']],
];
const MOCK_BRANDS = ['測試品牌 A', '測試品牌 B', '測試品牌 C', '測試品牌 D'];

export async function seedMock(env: Env) {
  const stmts: D1PreparedStatement[] = [];
  let i = 0;
  for (const [gender, category, names] of MOCK) {
    for (const name of names) {
      i++;
      const ext = `mock-${gender}-${category}-${i}`;
      const price = 290 + ((i * 137) % 1500);
      const orig = i % 3 === 0 ? price + 200 + ((i * 53) % 500) : null;
      stmts.push(env.DB.prepare(`INSERT OR IGNORE INTO shop_products
        (id, provider, external_id, gender, category, brand, title, description, image_url, price_twd, original_price_twd, in_stock, ships_from_tw, affiliate_url, source_url, is_test, status, synced_at, created_at)
        VALUES (?, 'mock', ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, '', 1, 'active', ?, ?)`)
        .bind(newId(), ext, gender, category, MOCK_BRANDS[i % MOCK_BRANDS.length], `【測試】${name}`,
          '這是測試用的示意商品，用來檢查商城版面與功能，不是真實商品。', '', price, orig, i % 4 === 0 ? 1 : 0,
          `https://wootw.com/shop/test-item/${ext}`, now(), now() - i * 60_000));
    }
  }
  for (let k = 0; k < stmts.length; k += 50) await env.DB.batch(stmts.slice(k, k + 50));
  return stmts.length;
}

export async function clearMock(env: Env) {
  const r = await env.DB.prepare("DELETE FROM shop_products WHERE is_test = 1 AND provider = 'mock'").run();
  return r.meta.changes || 0;
}

// ---------- 小工具 ----------
const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]!);
const ntd = (n: number) => 'NT$' + Math.round(n).toLocaleString('en-US');
const isGm = (u: User | null) => !!u && u.role === 'gm';

/** 前台能不能看：開放中所有人可看；未開放只有 GM 預覽。預覽時才顯示測試商品。 */
async function access(env: Env, u: User | null) {
  const s = await getSettings(env.DB);
  const enabled = s.shop_enabled === '1';
  const preview = !enabled && isGm(u);
  return { ok: enabled || preview, enabled, preview, showTest: preview };
}

function placeholderSvg(p: Pick<Product, 'title' | 'gender' | 'category'>) {
  const hue = p.gender === 'women' ? 24 : 210;
  const label = (CATEGORIES[p.gender].find(([k]) => k === p.category) || ['', ''])[1];
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 600 750"><rect width="600" height="750" fill="hsl(${hue},30%,94%)"/>`
    + `<rect x="150" y="190" width="300" height="340" rx="40" fill="hsl(${hue},25%,84%)"/>`
    + `<text x="300" y="380" text-anchor="middle" font-family="sans-serif" font-size="44" fill="hsl(${hue},20%,40%)">${esc(label)}</text>`
    + `<text x="300" y="640" text-anchor="middle" font-family="sans-serif" font-size="34" fill="hsl(${hue},15%,45%)">測試商品示意圖</text></svg>`;
}
const imgOf = (p: Product) => p.image_url || `/shop/ph/${encodeURIComponent(p.id)}.svg`;

function layout(o: { title: string; desc?: string; body: string; user: User | null; preview: boolean; path: string; canonical?: string; image?: string }) {
  const nav = [['/shop/women', '女裝'], ['/shop/men', '男裝'], ['/shop/outfits', '今日穿搭'], ['/shop/stylists', '穿搭顧問']]
    .map(([href, t]) => `<a href="${href}"${o.path.startsWith(href) ? ' class="on"' : ''}>${t}</a>`).join('');
  const me = o.user
    ? `<a class="me" href="/u/${esc(o.user.handle)}" title="${esc(o.user.name)}">${o.user.avatar_key ? `<img src="${esc(imgUrl(o.user.avatar_key))}" alt="">` : esc(o.user.name.slice(0, 1))}</a>`
    : `<a class="btn ghost" href="/auth/google?next=${encodeURIComponent(o.path)}">登入</a>`;
  return `<!doctype html><html lang="zh-Hant-TW"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(o.title)}</title><meta name="description" content="${esc(o.desc || INTRO)}">
${o.preview ? '<meta name="robots" content="noindex,nofollow">' : ''}
${o.canonical ? `<link rel="canonical" href="${esc(o.canonical)}">` : ''}
<meta property="og:title" content="${esc(o.title)}"><meta property="og:description" content="${esc(o.desc || INTRO)}">
<meta property="og:image" content="${esc(o.image || 'https://wootw.com/shop-logo.png')}"><meta property="og:type" content="website">
<link rel="icon" href="/favicon.png"><link rel="stylesheet" href="/shop.css?v=1"></head><body>
${o.preview ? '<div class="preview">預覽模式：衣窩商城尚未開放，只有 GM 看得到；測試商品只在預覽時出現。</div>' : ''}
<header class="top"><div class="wrap">
<a class="logo" href="/shop" aria-label="${esc(SHOP_NAME)} 首頁"><img src="/shop-logo.png" alt="${esc(SHOP_NAME)}" width="148" height="44"></a>
<nav aria-label="商城分類">${nav}</nav>
<div class="right"><a class="back" href="/">← 回窩Woo！</a>${me}</div>
</div></header>
<main class="wrap">${o.body}</main>
<footer class="foot"><div class="wrap">
<p><b>${esc(SHOP_NAME)}</b>　${esc(TAGLINE)} <span class="en">${esc(TAGLINE_EN)}</span></p>
<p class="disc">本站為導購網站，不販售商品。部分商品連結為聯盟行銷連結，透過連結購買本站可能獲得分潤，不影響你的購買價格。付款、出貨、退換貨與客服皆由原商家負責，價格與庫存以商家頁面為準。</p>
<p class="disc">穿搭顧問為虛擬編輯角色，推薦內容不代表實際購買或試穿經驗。</p>
<p><a href="/">窩Woo！社群</a>・母品牌 窩Woo！</p>
</div></footer>
<script>
document.addEventListener('click',async(e)=>{const b=e.target.closest('[data-fav]');if(!b)return;e.preventDefault();
const r=await fetch('/api/shop/fav/'+b.dataset.fav,{method:'POST',headers:{'content-type':'application/json'}});
if(r.status===401){location.href='/auth/google?next='+encodeURIComponent(location.pathname);return}
const d=await r.json().catch(()=>({}));if(d.ok){b.classList.toggle('on',d.faved);b.setAttribute('aria-pressed',String(d.faved));b.querySelector('span').textContent=d.faved?'已收藏':'收藏'}});
</script></body></html>`;
}

function card(p: Product) {
  return `<a class="card" href="/shop/product/${esc(p.id)}">
<div class="img"><img src="${esc(imgOf(p))}" alt="${esc(p.title)}" loading="lazy">${p.ships_from_tw ? '<i class="tag">台灣出貨</i>' : ''}${p.is_test ? '<i class="tag test">測試</i>' : ''}</div>
<div class="meta"><small>${esc(p.brand)}</small><b>${esc(p.title)}</b>
<span class="price">${ntd(p.price_twd)}${p.original_price_twd && p.original_price_twd > p.price_twd ? ` <s>${ntd(p.original_price_twd)}</s>` : ''}</span></div></a>`;
}

async function listProducts(env: Env, o: { gender?: Gender; category?: string; showTest: boolean; limit: number; offset?: number; sort?: string }) {
  const where = ["status = 'active'", 'in_stock = 1'];
  const binds: unknown[] = [];
  if (!o.showTest) where.push('is_test = 0');
  if (o.gender) { where.push('gender = ?'); binds.push(o.gender); }
  if (o.category) { where.push('category = ?'); binds.push(o.category); }
  const order = o.sort === 'price_asc' ? 'price_twd ASC' : o.sort === 'price_desc' ? 'price_twd DESC' : 'ships_from_tw DESC, created_at DESC';
  const r = await env.DB.prepare(`SELECT * FROM shop_products WHERE ${where.join(' AND ')} ORDER BY ${order} LIMIT ? OFFSET ?`)
    .bind(...binds, o.limit, o.offset || 0).all<Product>();
  return r.results;
}

const notFoundPage = (c: any) => c.html('<!doctype html><meta charset="utf-8"><title>找不到頁面</title><p style="font-family:sans-serif;padding:40px">找不到這個頁面。<a href="/">回窩Woo！</a></p>', 404);

// ---------- 前台頁面 ----------
export const shop = new Hono<AppEnv>();

shop.use('*', async (c, next) => { await ensureShop(c.env); await next(); });

shop.get('/ph/:file', async (c) => {
  const id = c.req.param('file').replace(/\.svg$/, '');
  const p = await c.env.DB.prepare('SELECT title, gender, category FROM shop_products WHERE id = ?').bind(id).first<Product>();
  if (!p) return c.notFound();
  return c.body(placeholderSvg(p), 200, { 'content-type': 'image/svg+xml; charset=utf-8', 'cache-control': 'public, max-age=86400' });
});

shop.get('/', async (c) => {
  const u = c.get('user'); const a = await access(c.env, u);
  if (!a.ok) return notFoundPage(c);
  const [women, men] = await Promise.all([
    listProducts(c.env, { gender: 'women', showTest: a.showTest, limit: 14 }),
    listProducts(c.env, { gender: 'men', showTest: a.showTest, limit: 6 }),
  ]);
  const chips = (g: Gender) => CATEGORIES[g].map(([k, t]) => `<a class="chip" href="/shop/${g}?cat=${k}">${t}</a>`).join('');
  const body = `<section class="hero"><h1>${esc(SHOP_NAME)}</h1><p class="tag">${esc(TAGLINE)}<br><span class="en">${esc(TAGLINE_EN)}</span></p>
<p class="intro">${esc(INTRO)}</p><p class="intro"><b>不必追隨潮流，穿出自己就是時尚。</b></p></section>
<section><div class="sec-h"><h2>女裝精選</h2><a href="/shop/women">看全部 →</a></div><div class="chips">${chips('women')}</div>
${women.length ? `<div class="grid">${women.map(card).join('')}</div>` : '<p class="empty">商品準備中，敬請期待。</p>'}</section>
<section><div class="sec-h"><h2>男裝精選</h2><a href="/shop/men">看全部 →</a></div><div class="chips">${chips('men')}</div>
${men.length ? `<div class="grid">${men.map(card).join('')}</div>` : '<p class="empty">商品準備中，敬請期待。</p>'}</section>`;
  return c.html(layout({ title: SEO_TITLE, body, user: u, preview: a.preview, path: '/shop', canonical: 'https://wootw.com/shop' }));
});

for (const g of ['women', 'men'] as Gender[]) {
  shop.get(`/${g}`, async (c) => {
    const u = c.get('user'); const a = await access(c.env, u);
    if (!a.ok) return notFoundPage(c);
    const cat = c.req.query('cat') || '';
    const catOk = CATEGORIES[g].some(([k]) => k === cat) ? cat : '';
    const sort = c.req.query('sort') || '';
    const page = Math.max(1, Number(c.req.query('page') || 1) || 1);
    const per = 40;
    const items = await listProducts(c.env, { gender: g, category: catOk || undefined, showTest: a.showTest, limit: per + 1, offset: (page - 1) * per, sort });
    const more = items.length > per;
    const q = (o: Record<string, string | number>) => '?' + new URLSearchParams(Object.entries({ cat: catOk, sort, ...o }).filter(([k, v]) => v !== '' && !(k === 'page' && Number(v) === 1)).map(([k, v]) => [k, String(v)])).toString();
    const chips = [`<a class="chip${!catOk ? ' on' : ''}" href="/shop/${g}${sort ? `?sort=${sort}` : ''}">全部</a>`]
      .concat(CATEGORIES[g].map(([k, t]) => `<a class="chip${catOk === k ? ' on' : ''}" href="/shop/${g}${q({ cat: k, page: 1 })}">${t}</a>`)).join('');
    const sorts = [['', '推薦'], ['price_asc', '價格低到高'], ['price_desc', '價格高到低']]
      .map(([k, t]) => `<a class="${sort === k ? 'on' : ''}" href="/shop/${g}${q({ sort: k, page: 1 })}">${t}</a>`).join('');
    const catName = catOk ? (CATEGORIES[g].find(([k]) => k === catOk) || ['', ''])[1] : '';
    const body = `<div class="sec-h"><h1>${GENDER_NAME[g]}${catName ? `・${catName}` : ''}</h1><div class="sorts">${sorts}</div></div>
<div class="chips">${chips}</div>
${items.length ? `<div class="grid">${items.slice(0, per).map(card).join('')}</div>` : '<p class="empty">這個分類的商品準備中。</p>'}
<div class="pager">${page > 1 ? `<a href="/shop/${g}${q({ page: page - 1 })}">← 上一頁</a>` : ''}${more ? `<a href="/shop/${g}${q({ page: page + 1 })}">下一頁 →</a>` : ''}</div>`;
    return c.html(layout({ title: `${GENDER_NAME[g]}${catName ? `・${catName}` : ''}｜${SHOP_NAME}`, body, user: u, preview: a.preview, path: `/shop/${g}`, canonical: `https://wootw.com/shop/${g}${catOk ? `?cat=${catOk}` : ''}` }));
  });
}

shop.get('/product/:id', async (c) => {
  const u = c.get('user'); const a = await access(c.env, u);
  if (!a.ok) return notFoundPage(c);
  const p = await c.env.DB.prepare("SELECT * FROM shop_products WHERE id = ? AND status = 'active'").bind(c.req.param('id')).first<Product>();
  if (!p || (p.is_test && !a.showTest)) return notFoundPage(c);
  const [fav, favCount, related] = await Promise.all([
    u ? c.env.DB.prepare('SELECT 1 FROM shop_favorites WHERE user_id = ? AND product_id = ?').bind(u.id, p.id).first() : Promise.resolve(null),
    c.env.DB.prepare('SELECT COUNT(*) AS n FROM shop_favorites WHERE product_id = ?').bind(p.id).first<{ n: number }>(),
    listProducts(c.env, { gender: p.gender, category: p.category, showTest: a.showTest, limit: 9 }),
  ]);
  const catName = (CATEGORIES[p.gender].find(([k]) => k === p.category) || ['', ''])[1];
  const body = `<nav class="crumb"><a href="/shop">${esc(SHOP_NAME)}</a> / <a href="/shop/${p.gender}">${GENDER_NAME[p.gender]}</a> / <a href="/shop/${p.gender}?cat=${esc(p.category)}">${esc(catName)}</a></nav>
<article class="pd"><div class="pd-img"><img src="${esc(imgOf(p))}" alt="${esc(p.title)}"></div>
<div class="pd-info"><small>${esc(p.brand)}</small><h1>${esc(p.title)}</h1>
<p class="price big">${ntd(p.price_twd)}${p.original_price_twd && p.original_price_twd > p.price_twd ? ` <s>${ntd(p.original_price_twd)}</s>` : ''}</p>
<p class="muted">價格為約略新台幣金額，實際價格、運費與庫存以商家頁面為準。${p.ships_from_tw ? '此商品標示由台灣出貨。' : ''}</p>
<div class="acts"><a class="btn buy" href="/shop/go/${esc(p.id)}" target="_blank" rel="nofollow sponsored noopener">前往購買</a>
<button class="btn ghost fav${fav ? ' on' : ''}" data-fav="${esc(p.id)}" aria-pressed="${fav ? 'true' : 'false'}">♡ <span>${fav ? '已收藏' : '收藏'}</span></button></div>
<p class="muted small">${favCount?.n || 0} 人收藏・點「前往購買」會開啟商家網站，在商家完成付款與出貨。</p>
${p.description ? `<h2>商品介紹</h2><p>${esc(p.description)}</p>` : ''}
<h2>穿搭顧問推薦</h2><p class="empty">穿搭顧問推薦即將推出。</p>
<h2>會員穿搭</h2><p class="empty">還沒有會員分享這件單品的穿搭。</p>
</div></article>
${related.filter((r) => r.id !== p.id).length ? `<section><div class="sec-h"><h2>你可能也喜歡</h2></div><div class="grid">${related.filter((r) => r.id !== p.id).slice(0, 8).map(card).join('')}</div></section>` : ''}`;
  return c.html(layout({ title: `${p.title}｜${SHOP_NAME}`, desc: `${p.brand} ${p.title} ${ntd(p.price_twd)}`, body, user: u, preview: a.preview, path: `/shop/product/${p.id}`, canonical: `https://wootw.com/shop/product/${p.id}`, image: p.image_url || undefined }));
});

/** 前往購買：記錄點擊後轉到聯盟商原始分潤連結（不改動任何追蹤參數） */
shop.get('/go/:id', async (c) => {
  const u = c.get('user'); const a = await access(c.env, u);
  if (!a.ok) return notFoundPage(c);
  const p = await c.env.DB.prepare("SELECT * FROM shop_products WHERE id = ? AND status = 'active'").bind(c.req.param('id')).first<Product>();
  if (!p || (p.is_test && !a.showTest)) return notFoundPage(c);
  const src = ['shop', 'post', 'stylist', 'outfit'].includes(c.req.query('src') || '') ? c.req.query('src')! : 'shop';
  c.executionCtx.waitUntil(c.env.DB.prepare('INSERT INTO shop_clicks (product_id, user_id, source, created_at) VALUES (?, ?, ?, ?)').bind(p.id, u?.id ?? null, src, now()).run().catch(() => {}));
  if (p.is_test) {
    return c.html(layout({ title: `測試商品｜${SHOP_NAME}`, body: `<section class="hero"><h1>這是測試商品</h1><p class="intro">點擊已記錄。正式上線後，這裡會直接轉到聯盟商的商品頁完成購買。</p><p><a class="btn" href="/shop/product/${esc(p.id)}">回商品頁</a></p></section>`, user: u, preview: a.preview, path: '/shop' }));
  }
  if (!/^https:\/\//.test(p.affiliate_url)) return notFoundPage(c);
  return c.redirect(p.affiliate_url, 302);
});

const comingSoon = (title: string, text: string) => async (c: any) => {
  const u = c.get('user'); const a = await access(c.env, u);
  if (!a.ok) return notFoundPage(c);
  return c.html(layout({ title: `${title}｜${SHOP_NAME}`, body: `<section class="hero"><h1>${title}</h1><p class="intro">${text}</p><p><a class="btn" href="/shop">逛逛商品</a></p></section>`, user: u, preview: a.preview, path: c.req.path }));
};
shop.get('/outfits', comingSoon('今日穿搭', '每日穿搭推薦即將推出，敬請期待。'));
shop.get('/stylists', comingSoon('穿搭顧問', '穿搭顧問即將登場。顧問為虛擬編輯角色，會依不同風格推薦穿搭。'));

// ---------- 前台 API（/api/shop） ----------
export const shopApi = new Hono<AppEnv>();
shopApi.use('*', async (c, next) => { await ensureShop(c.env); await next(); });

shopApi.post('/fav/:id', async (c) => {
  const u = c.get('user');
  if (!u) return c.json({ error: '請先登入' }, 401);
  const a = await access(c.env, u);
  if (!a.ok) return c.json({ error: '找不到' }, 404);
  const id = c.req.param('id');
  const p = await c.env.DB.prepare('SELECT is_test FROM shop_products WHERE id = ?').bind(id).first<{ is_test: number }>();
  if (!p || (p.is_test && !a.showTest)) return c.json({ error: '找不到商品' }, 404);
  const del = await c.env.DB.prepare('DELETE FROM shop_favorites WHERE user_id = ? AND product_id = ?').bind(u.id, id).run();
  if (del.meta.changes) return c.json({ ok: true, faved: false });
  await c.env.DB.prepare('INSERT OR IGNORE INTO shop_favorites (user_id, product_id, created_at) VALUES (?, ?, ?)').bind(u.id, id, now()).run();
  return c.json({ ok: true, faved: true });
});

// ---------- 後台 API（掛在 /api/admin/shop，沿用後台的 GM 權限檢查） ----------
export async function shopStatus(env: Env) {
  await ensureShop(env);
  const s = await getSettings(env.DB);
  const q = (sql: string, ...b: unknown[]) => env.DB.prepare(sql).bind(...b).first<{ n: number }>().then((r) => r?.n || 0);
  const since = now() - 7 * 86400_000;
  const [real, test, women, men, clicks7, favs] = await Promise.all([
    q("SELECT COUNT(*) AS n FROM shop_products WHERE is_test = 0 AND status = 'active'"),
    q('SELECT COUNT(*) AS n FROM shop_products WHERE is_test = 1'),
    q("SELECT COUNT(*) AS n FROM shop_products WHERE is_test = 0 AND status = 'active' AND gender = 'women'"),
    q("SELECT COUNT(*) AS n FROM shop_products WHERE is_test = 0 AND status = 'active' AND gender = 'men'"),
    q('SELECT COUNT(*) AS n FROM shop_clicks WHERE created_at > ?', since),
    q('SELECT COUNT(*) AS n FROM shop_favorites'),
  ]);
  const top = (await env.DB.prepare('SELECT p.id, p.title, COUNT(*) AS n FROM shop_clicks c JOIN shop_products p ON p.id = c.product_id WHERE c.created_at > ? GROUP BY p.id ORDER BY n DESC LIMIT 10').bind(since).all()).results;
  return { enabled: s.shop_enabled === '1', products: { real, test, women, men }, clicks7, favorites: favs, top };
}
