import { INDEXNOW_KEY } from './indexnow';
import { Hono } from 'hono';
import { getCookie } from 'hono/cookie';
import type { AppEnv, Env } from './env';
import { now, twDay } from './env';
import { auth, loadUser } from './auth';
import { api, HttpError } from './api';
import { social } from './social';
import { admin } from './admin';
import { mod } from './moderation';
import { features } from './features';
import { handleCron } from './content';
import { postSitemap, robots, sitemap, withOg } from './og';
import { shop, shopApi } from './shop';
export { StrangersHub } from './strangers';

const app = new Hono<AppEnv>();

// www.wootw.com、xxx.workers.dev 一律轉到正式網址（登入狀態才不會分散在不同網址）
app.use('*', async (c, next) => {
  if (c.env.DEV_MODE !== '1' && c.env.SITE_URL.startsWith('https://')) {
    const url = new URL(c.req.url);
    const site = new URL(c.env.SITE_URL);
    const host = (c.req.header('host') || url.host).toLowerCase();
    if (host !== site.host && (host === `www.${site.host}` || host.endsWith('.workers.dev'))) {
      return c.redirect(site.origin + url.pathname + url.search, 301);
    }
  }
  await next();
});

// 載入登入者，並記錄每日活躍（10 分鐘內只記一次）
app.use('*', async (c, next) => {
  const u = await loadUser(c.env, getCookie(c, 'sid'));
  c.set('user', u);
  if (u && (!u.last_seen_at || now() - u.last_seen_at > 600_000)) {
    c.executionCtx.waitUntil(c.env.DB.batch([
      c.env.DB.prepare('UPDATE users SET last_seen_at = ? WHERE id = ?').bind(now(), u.id),
      c.env.DB.prepare('INSERT OR IGNORE INTO daily_active (day, user_id) VALUES (?, ?)').bind(twDay(), u.id),
    ]));
  }
  await next();
});

// 防 CSRF：會改資料的請求必須來自同一個網站
const sameOrigin = async (c: any, next: any) => {
  if (!['GET', 'HEAD', 'OPTIONS'].includes(c.req.method)) {
    const origin = c.req.header('origin');
    if (origin && new URL(origin).host !== new URL(c.req.url).host) return c.json({ error: '來源不被允許' }, 403);
  }
  await next();
};
app.use('/api/*', sameOrigin);
app.use('/auth/logout', sameOrigin);

app.onError((err, c) => {
  if (err instanceof HttpError) return c.json({ error: err.message }, err.status as any);
  console.error('Unhandled', err);
  return c.json({ error: '伺服器發生錯誤，請稍後再試' }, 500);
});

// Two Strangers 匿名聊天（/two-strangers/）：免登入的 WebSocket，轉進 Durable Object（src/strangers.ts）。
// 不存原始 IP，只傳雜湊（檢舉、封鎖用）；國家代碼由 Cloudflare 判斷。x-ts-* 標頭一律先刪掉（x-ts-gm 只有 GM 入口能帶）。
function strangersReq(c: any, extra: Record<string, string>) {
  const h = new Headers(c.req.raw.headers);
  for (const k of [...h.keys()]) if (k.startsWith('x-ts-')) h.delete(k);
  for (const [k, v] of Object.entries(extra)) h.set(k, v);
  return c.env.STRANGERS.get(c.env.STRANGERS.idFromName('hub')).fetch(new Request(c.req.url, { method: 'GET', headers: h }));
}
app.get('/api/strangers', async (c) => {
  if (c.req.header('upgrade') !== 'websocket') return c.text('expected websocket', 426);
  const id = c.req.query('id') || '';
  if (!/^[A-Za-z0-9_-]{8,40}$/.test(id)) return c.text('bad id', 400);
  const ip = c.req.header('cf-connecting-ip') || '';
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('woo-two-strangers|' + ip));
  const iph = [...new Uint8Array(buf)].slice(0, 16).map((b) => b.toString(16).padStart(2, '0')).join('');
  const cf: any = (c.req.raw as any).cf || {};
  return strangersReq(c, { 'x-ts-id': id, 'x-ts-ip': iph, 'x-ts-cc': String(cf.country || '').toUpperCase(), 'x-ts-nick': (c.req.query('nick') || '').slice(0, 16) });
});
// GM 後台（/two-strangers/gm.html，在 /admin 的「匿名聊天」分頁裡）：只有 GM 能連
app.get('/api/strangers-gm', async (c) => {
  const u = c.get('user');
  if (!u || u.role !== 'gm') return c.text('請先用 GM 帳號登入', 401);
  if (c.req.header('upgrade') !== 'websocket') return c.text('expected websocket', 426);
  return strangersReq(c, { 'x-ts-gm': (u.handle || u.id).slice(0, 40) });
});

app.route('/auth', auth);
app.route('/api/shop', shopApi);
app.route('/api/admin', admin);
app.route('/api', mod);
app.route('/api', features);
app.route('/api', social);
app.route('/api', api);

// 圖片
app.get('/img/*', async (c) => {
  const key = c.req.path.slice('/img/'.length);
  const obj = await c.env.IMAGES.get(key);
  if (!obj) return c.notFound();
  return new Response(obj.body, {
    headers: {
      'content-type': obj.httpMetadata?.contentType || 'application/octet-stream',
      'cache-control': 'public, max-age=31536000, immutable',
      'x-content-type-options': 'nosniff',
    },
  });
});

// 分享預覽（貼文、個人頁、相簿、標籤頁）
app.route('/shop', shop);
app.get('/p/:id', (c) => withOg(c.env, c.req.raw));
app.get('/u/:handle', (c) => withOg(c.env, c.req.raw));
app.get('/album/:id', (c) => withOg(c.env, c.req.raw));
app.get('/tag/:tag', (c) => withOg(c.env, c.req.raw));
app.get('/c/:slug', (c) => withOg(c.env, c.req.raw));
app.get(`/${INDEXNOW_KEY}.txt`, (c) => c.text(INDEXNOW_KEY));
app.get('/robots.txt', async (c) => c.text(await robots(c.env, c.env.SITE_URL.startsWith('https://') ? c.env.SITE_URL : new URL(c.req.url).origin), 200, { 'cache-control': 'public, max-age=3600' }));
app.get('/:file{sitemap-posts-[0-9]+\\.xml}', async (c) => {
  const n = parseInt((c.req.param('file') || '').replace(/\D/g, ''), 10);
  const xml = n >= 1 ? await postSitemap(c.env, c.env.SITE_URL.startsWith('https://') ? c.env.SITE_URL : new URL(c.req.url).origin, n) : null;
  return xml ? c.body(xml, 200, { 'content-type': 'application/xml; charset=utf-8', 'cache-control': 'public, max-age=21600' }) : c.notFound();
});
app.get('/sitemap.xml', async (c) => c.body(await sitemap(c.env, c.env.SITE_URL.startsWith('https://') ? c.env.SITE_URL : new URL(c.req.url).origin), 200, { 'content-type': 'application/xml; charset=utf-8', 'cache-control': 'public, max-age=3600' }));

app.all('/api/*', (c) => c.json({ error: '找不到這個 API' }, 404));

export default {
  fetch: app.fetch,
  async scheduled(event: ScheduledEvent, env: Env, ctx: ExecutionContext) {
    ctx.waitUntil(handleCron(env, event.cron));
  },
};
