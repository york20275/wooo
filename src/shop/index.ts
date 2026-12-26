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
const ntd = (n: number) => 'NT$ ' + Math.round(n).toLocaleString('en-US');
const isGm = (u: User | null) => !!u && u.role === 'gm';

/** 前台能不能看：開放中所有人可看；未開放只有 GM 預覽。預覽時才顯示測試商品。 */
async function access(env: Env, u: User | null) {
  const s = await getSettings(env.DB);
  const enabled = s.shop_enabled === '1';
  const preview = !enabled && isGm(u);
  return { ok: enabled || preview, enabled, preview, showTest: preview };
}

function placeholderSvg(p: Pick<Product, 'title' | 'gender' | 'category'>) {
  const label = (CATEGORIES[p.gender].find(([k]) => k === p.category) || ['', ''])[1];
  const bg = p.gender === 'women' ? '#efebe6' : '#e6e9ec';
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 600 800"><rect width="600" height="800" fill="${bg}"/>`
    + `<text x="300" y="410" text-anchor="middle" font-family="sans-serif" font-size="30" letter-spacing="6" fill="#8d8a85">${esc(label)}</text>`
    + `<text x="300" y="450" text-anchor="middle" font-family="sans-serif" font-size="18" letter-spacing="4" fill="#a9a6a1">SAMPLE</text></svg>`;
}
const imgOf = (p: Product) => p.image_url || `/shop/ph/${encodeURIComponent(p.id)}.svg`;

const ICON = {
  heart: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.6-7 10-7 10z"/></svg>',
  user: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="8" r="4"/><path d="M4 21c1.5-4 4.5-6 8-6s6.5 2 8 6"/></svg>',
  tw: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 21s-6-5.6-6-11a6 6 0 0 1 12 0c0 5.4-6 11-6 11z"/><circle cx="12" cy="10" r="2.2"/></svg>',
  shop: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9h16l-1 11H5L4 9z"/><path d="M8 9V7a4 4 0 0 1 8 0v2"/></svg>',
  tag: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 12V4h8l10 10-8 8L3 12z"/><circle cx="7.5" cy="7.5" r="1.5"/></svg>',
  shield: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6l8-3z"/><path d="M8.5 12l2.5 2.5 4.5-5"/></svg>',
};
const ANNOUNCE = ['台灣品牌 衣窩 woo！｜台灣團隊用心選物', '衣起探索，穿出自我。 Explore Fashion. Express Yourself.', '本站不經手付款｜一鍵前往合作商店安心結帳'];

function layout(o: { title: string; desc?: string; body: string; user: User | null; preview: boolean; path: string; canonical?: string; image?: string }) {
  const nav = [['/shop/women', '女裝', 'WOMEN'], ['/shop/men', '男裝', 'MEN'], ['/shop/outfits', '今日穿搭', 'STYLE'], ['/shop/stylists', '穿搭顧問', 'STYLIST']]
    .map(([href, t, en]) => `<a href="${href}"${o.path.startsWith(href) ? ' class="on"' : ''}>${t}<small>${en}</small></a>`).join('');
  const me = o.user
    ? `<a class="ic" href="/u/${esc(o.user.handle)}" title="${esc(o.user.name)}" aria-label="我的帳號">${o.user.avatar_key ? `<img class="av" src="${esc(imgUrl(o.user.avatar_key))}" alt="">` : ICON.user}</a>`
    : `<a class="ic" href="/auth/google?next=${encodeURIComponent(o.path)}" aria-label="登入">${ICON.user}</a>`;
  return `<!doctype html><html lang="zh-Hant-TW"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(o.title)}</title><meta name="description" content="${esc(o.desc || INTRO)}">
${o.preview ? '<meta name="robots" content="noindex,nofollow">' : ''}
${o.canonical ? `<link rel="canonical" href="${esc(o.canonical)}">` : ''}
<meta property="og:title" content="${esc(o.title)}"><meta property="og:description" content="${esc(o.desc || INTRO)}">
<meta property="og:image" content="${esc(o.image || 'https://wootw.com/shop-logo.png')}"><meta property="og:type" content="website"><meta property="og:locale" content="zh_TW">
<link rel="icon" href="/favicon.png"><link rel="stylesheet" href="/shop.css?v=3"></head><body>
${o.preview ? '<div class="preview">預覽模式：衣窩商城尚未開放，只有 GM 看得到；測試商品只在預覽時出現。</div>' : ''}
<div class="announce" aria-live="polite">${ANNOUNCE.map((t, i) => `<span${i ? '' : ' class="on"'}>${esc(t)}</span>`).join('')}</div>
<header class="top"><div class="wrap">
<nav class="nav" aria-label="商城分類">${nav}</nav>
<a class="logo" href="/shop" aria-label="${esc(SHOP_NAME)} 首頁"><img src="/shop-logo.png" alt="${esc(SHOP_NAME)}" width="148" height="44"></a>
<div class="tools"><a class="back" href="/">窩Woo！社群</a><a class="ic" href="/shop/favorites" aria-label="我的收藏">${ICON.heart}</a>${me}</div>
</div></header>
<main>${o.body}</main>
<footer class="foot">
<div class="wrap trust">
<div>${ICON.tw}<b>台灣品牌</b><span>台灣在地團隊經營</span></div>
<div>${ICON.shop}<b>精選合作商店</b><span>人氣服飾品牌一次逛</span></div>
<div>${ICON.tag}<b>價格透明</b><span>以商店頁面價格為準</span></div>
<div>${ICON.shield}<b>安心結帳</b><span>付款與售後由商店負責</span></div>
</div>
<div class="wrap cols">
<div class="brand"><img src="/shop-logo.png" alt="${esc(SHOP_NAME)}" width="120" height="36"><p>${esc(TAGLINE)}<br><span class="en">${esc(TAGLINE_EN)}</span></p><p>來自台灣的穿搭選物平台，母品牌為台灣社群 窩Woo！。</p></div>
<div><h4>逛商品</h4><a href="/shop/women">女裝</a><a href="/shop/men">男裝</a><a href="/shop/outfits">今日穿搭</a><a href="/shop/stylists">穿搭顧問</a></div>
<div><h4>會員</h4><a href="/shop/favorites">我的收藏</a><a href="/">窩Woo！社群</a></div>
<div><h4>購物說明</h4><p class="disc">本站為導購網站，不販售商品。部分連結為聯盟行銷連結，透過連結購買本站可能獲得分潤，不影響你的購買價格。付款、出貨、退換貨與客服皆由原商店負責。</p><p class="disc">穿搭顧問為虛擬編輯角色，推薦內容不代表實際購買或試穿經驗。</p></div>
</div>
<div class="wrap copy">© ${new Date().getFullYear()} ${esc(SHOP_NAME)}　Taiwan 台灣</div>
</footer>
<script>
(()=>{const s=document.querySelectorAll('.announce span');let i=0;if(s.length>1)setInterval(()=>{s[i].classList.remove('on');i=(i+1)%s.length;s[i].classList.add('on')},4000)})();
document.addEventListener('click',async(e)=>{const b=e.target.closest('[data-fav]');if(!b)return;e.preventDefault();e.stopPropagation();
const r=await fetch('/api/shop/fav/'+b.dataset.fav,{method:'POST',headers:{'content-type':'application/json'}});
if(r.status===401){location.href='/auth/google?next='+encodeURIComponent(location.pathname);return}
const d=await r.json().catch(()=>({}));if(d.ok){b.classList.toggle('on',d.faved);b.setAttribute('aria-pressed',String(d.faved));const t=b.querySelector('span');if(t)t.textContent=d.faved?'已加入收藏':'加入收藏'}});
</script></body></html>`;
}

function priceHtml(p: Product, big = false) {
  const sale = p.original_price_twd && p.original_price_twd > p.price_twd;
  // 有優惠：先放原價（刪除線），再放紅色優惠價
  return sale
    ? `<span class="price${big ? ' big' : ''} sale"><s>${ntd(p.original_price_twd!)}</s><b>${ntd(p.price_twd)}</b></span>`
    : `<span class="price${big ? ' big' : ''}"><b>${ntd(p.price_twd)}</b></span>`;
}

function card(p: Product, faved = false) {
  return `<div class="card"><a href="/shop/product/${esc(p.id)}">
<div class="img"><img src="${esc(imgOf(p))}" alt="${esc(p.title)}" loading="lazy">${p.is_test ? '<i class="flag test">測試</i>' : p.ships_from_tw ? '<i class="flag">台灣出貨</i>' : ''}</div>
<div class="meta"><small>${esc(p.brand)}</small><b>${esc(p.title.replace(/^【測試】/, ''))}</b>${priceHtml(p)}</div></a>
<button class="heart${faved ? ' on' : ''}" data-fav="${esc(p.id)}" aria-pressed="${faved}" aria-label="加入收藏">${ICON.heart}</button></div>`;
}
const grid = (items: Product[], favs: Set<string> = new Set()) => `<div class="grid">${items.map((p) => card(p, favs.has(p.id))).join('')}</div>`;

async function favSet(env: Env, u: User | null) {
  if (!u) return new Set<string>();
  const r = await env.DB.prepare('SELECT product_id FROM shop_favorites WHERE user_id = ?').bind(u.id).all<{ product_id: string }>();
  return new Set(r.results.map((x) => x.product_id));
}

function buildWhere(o: { gender?: Gender; category?: string; showTest: boolean }) {
  const where = ["status = 'active'", 'in_stock = 1'];
  const binds: unknown[] = [];
  if (!o.showTest) where.push('is_test = 0');
  if (o.gender) { where.push('gender = ?'); binds.push(o.gender); }
  if (o.category) { where.push('category = ?'); binds.push(o.category); }
  return { sql: where.join(' AND '), binds };
}
async function listProducts(env: Env, o: { gender?: Gender; category?: string; showTest: boolean; limit: number; offset?: number; sort?: string }) {
  const w = buildWhere(o);
  const order = o.sort === 'price_asc' ? 'price_twd ASC' : o.sort === 'price_desc' ? 'price_twd DESC' : 'ships_from_tw DESC, created_at DESC';
  const r = await env.DB.prepare(`SELECT * FROM shop_products WHERE ${w.sql} ORDER BY ${order} LIMIT ? OFFSET ?`)
    .bind(...w.binds, o.limit, o.offset || 0).all<Product>();
  return r.results;
}
async function countProducts(env: Env, o: { gender?: Gender; category?: string; showTest: boolean }) {
  const w = buildWhere(o);
  return (await env.DB.prepare(`SELECT COUNT(*) AS n FROM shop_products WHERE ${w.sql}`).bind(...w.binds).first<{ n: number }>())?.n || 0;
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
  const s = await getSettings(c.env.DB);
  const bg = (k: string) => (/^https:\/\/[^\s"'<>()]+$/.test(s[k] || '') ? ` has-img" style="--bg:url('${esc(s[k])}')` : '');
  const [women, men, favs] = await Promise.all([
    listProducts(c.env, { gender: 'women', showTest: a.showTest, limit: 8 }),
    listProducts(c.env, { gender: 'men', showTest: a.showTest, limit: 4 }),
    favSet(c.env, u),
  ]);
  const tiles = CATEGORIES.women.filter(([k]) => k !== 'acc').map(([k, t]) => `<a href="/shop/women?cat=${k}">${t}</a>`).join('')
    + `<a href="/shop/women?cat=acc">包包配件</a><a href="/shop/men">男裝全部</a>`;
  const body = `<section class="banner">
<a class="panel w${bg('shop_banner_women')}" href="/shop/women"><span class="kick">WOMEN</span><strong>女裝</strong><span class="sub">冬季穿搭・人氣新品</span><span class="go">立即選購</span></a>
<a class="panel m${bg('shop_banner_men')}" href="/shop/men"><span class="kick">MEN</span><strong>男裝</strong><span class="sub">簡約日常・質感單品</span><span class="go">立即選購</span></a>
</section>
<div class="wrap">
<nav class="cats" aria-label="熱門分類">${tiles}</nav>
<section class="block"><div class="sec-h"><h2>女裝精選<small>WOMEN'S PICKS</small></h2><a href="/shop/women">查看全部</a></div>
${women.length ? grid(women, favs) : '<p class="empty">商品準備中，敬請期待。</p>'}</section>
</div>
<section class="story"><div class="wrap"><span class="kick">MADE BY TAIWAN TEAM</span><h2>來自台灣的穿搭選物</h2>
<p>${esc(SHOP_NAME)}是台灣在地團隊經營的服飾選物平台。我們從人氣服飾商店挑選流行單品，搭配每日穿搭推薦與社群分享，幫你更快找到適合自己的風格。</p>
<p class="en">${esc(TAGLINE)}　${esc(TAGLINE_EN)}</p></div></section>
<div class="wrap">
<section class="block"><div class="sec-h"><h2>男裝精選<small>MEN'S PICKS</small></h2><a href="/shop/men">查看全部</a></div>
${men.length ? grid(men, favs) : '<p class="empty">商品準備中，敬請期待。</p>'}</section>
</div>`;
  return c.html(layout({ title: SEO_TITLE, body, user: u, preview: a.preview, path: '/shop', canonical: 'https://wootw.com/shop' }));
});

for (const g of ['women', 'men'] as Gender[]) {
  shop.get(`/${g}`, async (c) => {
    const u = c.get('user'); const a = await access(c.env, u);
    if (!a.ok) return notFoundPage(c);
    const cat = c.req.query('cat') || '';
    const catOk = CATEGORIES[g].some(([k]) => k === cat) ? cat : '';
    const sort = ['price_asc', 'price_desc'].includes(c.req.query('sort') || '') ? c.req.query('sort')! : '';
    const page = Math.max(1, Number(c.req.query('page') || 1) || 1);
    const per = 40;
    const [items, total, favs] = await Promise.all([
      listProducts(c.env, { gender: g, category: catOk || undefined, showTest: a.showTest, limit: per, offset: (page - 1) * per, sort }),
      countProducts(c.env, { gender: g, category: catOk || undefined, showTest: a.showTest }),
      favSet(c.env, u),
    ]);
    const pages = Math.max(1, Math.ceil(total / per));
    const q = (o: Record<string, string | number>) => { const s = new URLSearchParams(Object.entries({ cat: catOk, sort, ...o }).filter(([k, v]) => v !== '' && !(k === 'page' && Number(v) === 1)).map(([k, v]) => [k, String(v)])).toString(); return s ? `?${s}` : ''; };
    const side = [`<a class="${!catOk ? 'on' : ''}" href="/shop/${g}${q({ cat: '', page: 1 })}">全部商品</a>`]
      .concat(CATEGORIES[g].map(([k, t]) => `<a class="${catOk === k ? 'on' : ''}" href="/shop/${g}${q({ cat: k, page: 1 })}">${t}</a>`)).join('');
    const sorts = [['', '推薦排序'], ['price_asc', '價格：低到高'], ['price_desc', '價格：高到低']]
      .map(([k, t]) => `<option value="${q({ sort: k, page: 1 }) || '?'}"${sort === k ? ' selected' : ''}>${t}</option>`).join('');
    const catName = catOk ? (CATEGORIES[g].find(([k]) => k === catOk) || ['', ''])[1] : '';
    const pager = pages > 1 ? `<nav class="pager">${Array.from({ length: pages }, (_, i) => i + 1).map((n) => n === page ? `<b>${n}</b>` : `<a href="/shop/${g}${q({ page: n })}">${n}</a>`).join('')}</nav>` : '';
    const body = `<div class="wrap">
<nav class="crumb"><a href="/shop">首頁</a><span>/</span><a href="/shop/${g}">${GENDER_NAME[g]}</a>${catName ? `<span>/</span>${esc(catName)}` : ''}</nav>
<div class="list-head"><h1>${catName || `${GENDER_NAME[g]}全部商品`}<small>${g === 'women' ? 'WOMEN' : 'MEN'}</small></h1></div>
<div class="listing"><aside class="side"><h4>${GENDER_NAME[g]}</h4>${side}</aside>
<div><div class="bar"><span>共 ${total} 件商品</span><select aria-label="排序" onchange="location.href='/shop/${g}'+this.value">${sorts}</select></div>
${items.length ? grid(items, favs) : '<p class="empty">這個分類的商品準備中。</p>'}${pager}</div></div></div>`;
    return c.html(layout({ title: `${GENDER_NAME[g]}${catName ? `・${catName}` : ''}｜${SHOP_NAME}`, body, user: u, preview: a.preview, path: `/shop/${g}`, canonical: `https://wootw.com/shop/${g}${catOk ? `?cat=${catOk}` : ''}` }));
  });
}

shop.get('/product/:id', async (c) => {
  const u = c.get('user'); const a = await access(c.env, u);
  if (!a.ok) return notFoundPage(c);
  const p = await c.env.DB.prepare("SELECT * FROM shop_products WHERE id = ? AND status = 'active'").bind(c.req.param('id')).first<Product>();
  if (!p || (p.is_test && !a.showTest)) return notFoundPage(c);
  const [favs, favCount, related] = await Promise.all([
    favSet(c.env, u),
    c.env.DB.prepare('SELECT COUNT(*) AS n FROM shop_favorites WHERE product_id = ?').bind(p.id).first<{ n: number }>(),
    listProducts(c.env, { gender: p.gender, category: p.category, showTest: a.showTest, limit: 9 }),
  ]);
  const fav = favs.has(p.id);
  const catName = (CATEGORIES[p.gender].find(([k]) => k === p.category) || ['', ''])[1];
  const rel = related.filter((r) => r.id !== p.id).slice(0, 4);
  const body = `<div class="wrap">
<nav class="crumb"><a href="/shop">首頁</a><span>/</span><a href="/shop/${p.gender}">${GENDER_NAME[p.gender]}</a><span>/</span><a href="/shop/${p.gender}?cat=${esc(p.category)}">${esc(catName)}</a></nav>
<article class="pd"><div class="pd-img"><img src="${esc(imgOf(p))}" alt="${esc(p.title)}">${p.is_test ? '<i class="flag test">測試商品</i>' : ''}</div>
<div class="pd-info"><p class="brand-name">${esc(p.brand)}</p><h1>${esc(p.title)}</h1>
${priceHtml(p, true)}
${p.ships_from_tw ? '<p class="note">商店標示由台灣出貨</p>' : ''}
<a class="buy" href="/shop/go/${esc(p.id)}" target="_blank" rel="nofollow sponsored noopener">前往商店購買</a>
<button class="save${fav ? ' on' : ''}" data-fav="${esc(p.id)}" aria-pressed="${fav}">${ICON.heart}<span>${fav ? '已加入收藏' : '加入收藏'}</span></button>
<p class="note">${favCount?.n || 0} 人收藏</p>
<div class="assure">${ICON.tw}<span><b>台灣品牌 ${esc(SHOP_NAME)} 精選推薦</b>由台灣團隊挑選，點擊後在合作商店完成付款與出貨。</span></div>
<details open><summary>商品說明</summary><p>${p.description ? esc(p.description) : '詳細尺寸、材質與洗滌方式請見商店頁面。'}</p></details>
<details><summary>價格與運送</summary><p>價格為約略新台幣金額，實際售價、運費、庫存與到貨時間以商店頁面為準。</p></details>
<details><summary>付款與退換貨</summary><p>本站不經手付款。付款、出貨、退換貨與客服皆由原商店負責，請依商店的規定辦理。</p></details>
<details><summary>穿搭顧問推薦</summary><p>穿搭顧問推薦即將推出。顧問為虛擬編輯角色。</p></details>
</div></article>
${rel.length ? `<section class="block"><div class="sec-h"><h2>你可能也喜歡<small>YOU MAY ALSO LIKE</small></h2></div>${grid(rel, favs)}</section>` : ''}
</div>`;
  return c.html(layout({ title: `${p.title}｜${SHOP_NAME}`, desc: `${p.brand} ${p.title} ${ntd(p.price_twd)}`, body, user: u, preview: a.preview, path: `/shop/product/${p.id}`, canonical: `https://wootw.com/shop/product/${p.id}`, image: p.image_url || undefined }));
});

shop.get('/favorites', async (c) => {
  const u = c.get('user'); const a = await access(c.env, u);
  if (!a.ok) return notFoundPage(c);
  if (!u) return c.redirect('/auth/google?next=/shop/favorites');
  const r = await c.env.DB.prepare(`SELECT p.* FROM shop_favorites f JOIN shop_products p ON p.id = f.product_id WHERE f.user_id = ? AND p.status = 'active'${a.showTest ? '' : ' AND p.is_test = 0'} ORDER BY f.created_at DESC LIMIT 200`).bind(u.id).all<Product>();
  const items = r.results;
  const body = `<div class="wrap"><div class="list-head"><h1>我的收藏<small>WISHLIST</small></h1></div>
${items.length ? grid(items, new Set(items.map((p) => p.id))) : '<p class="empty">還沒有收藏商品。看到喜歡的單品，點愛心就能收藏。</p>'}</div>`;
  return c.html(layout({ title: `我的收藏｜${SHOP_NAME}`, body, user: u, preview: a.preview, path: '/shop/favorites' }));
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
    return c.html(layout({ title: `測試商品｜${SHOP_NAME}`, body: `<div class="wrap msg"><h1>這是測試商品</h1><p>點擊已記錄。正式上線後，這裡會直接轉到合作商店的商品頁完成購買。</p><a class="buy" href="/shop/product/${esc(p.id)}">回商品頁</a></div>`, user: u, preview: a.preview, path: '/shop' }));
  }
  if (!/^https:\/\//.test(p.affiliate_url)) return notFoundPage(c);
  return c.redirect(p.affiliate_url, 302);
});

const comingSoon = (title: string, en: string, text: string) => async (c: any) => {
  const u = c.get('user'); const a = await access(c.env, u);
  if (!a.ok) return notFoundPage(c);
  return c.html(layout({ title: `${title}｜${SHOP_NAME}`, body: `<div class="wrap msg"><span class="kick">${en}</span><h1>${title}</h1><p>${text}</p><a class="buy" href="/shop">繼續逛逛</a></div>`, user: u, preview: a.preview, path: c.req.path }));
};
shop.get('/outfits', comingSoon('今日穿搭', 'COMING SOON', '每日穿搭推薦即將推出，敬請期待。'));
shop.get('/stylists', comingSoon('穿搭顧問', 'COMING SOON', '穿搭顧問即將登場。顧問為虛擬編輯角色，會依不同風格推薦穿搭。'));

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
  return { enabled: s.shop_enabled === '1', products: { real, test, women, men }, clicks7, favorites: favs, top, banners: { shop_banner_women: s.shop_banner_women || '', shop_banner_men: s.shop_banner_men || '' }, awin: { configured: !!env.AWIN_FEED_URL, last: s.shop_last_sync ? JSON.parse(s.shop_last_sync) : null }, usd_twd: s.usd_twd || '32' };
}
