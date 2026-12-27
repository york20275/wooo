import type { Env } from './env';

/** 分享預覽：讓貼文、個人頁、相簿的連結在 LINE、臉書、Threads 上顯示標題、摘要與圖片 */
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const clip = (s: string, n: number) => { const t = s.replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n - 1) + '…' : t; };

interface Meta { title: string; description: string; image: string | null; type?: string; jsonld?: any; body?: string }

async function metaFor(env: Env, path: string): Promise<Meta | null> {
  let m: RegExpMatchArray | null;
  if ((m = path.match(/^\/p\/([\w]+)$/))) {
    const p = await env.DB.prepare(
      "SELECT p.id, p.text, p.title, p.kind, p.image_key, p.sensitive, p.created_at, p.like_count, p.comment_count, p.community_id, u.name, u.handle, u.is_content, c.name AS board, c.slug AS board_slug FROM posts p JOIN users u ON u.id = p.user_id LEFT JOIN communities c ON c.id = p.community_id WHERE p.id = ? AND p.hidden = 0 AND u.status != 'banned'"
    ).bind(m[1]).first<any>();
    if (!p) return null;
    if (p.sensitive) return { title: `${p.name} 在窩Woo！`, description: '這篇文章含敏感內容，需登入並確認年滿 18 歲才能查看。', image: null, type: 'article' };
    // 標題用文章開頭（搜尋結果比較看得出在講什麼），沒有文字才用作者名
    const firstLine = (p.text || '').split('\n').map((s: string) => s.trim()).find(Boolean) || '';
    const headline = p.kind === 'blog' && p.title ? p.title : clip(firstLine.replace(/^【[^】]*】/, ''), 34) || `${p.name} 的分享`;
    const title = `${headline}｜${p.board ? `${p.board}・` : ''}窩Woo！`;
    const [cm, rel] = await Promise.all([
      env.DB.prepare("SELECT cm.text, cm.created_at, u.name FROM comments cm JOIN users u ON u.id = cm.user_id WHERE cm.post_id = ? AND cm.hidden = 0 AND u.status != 'banned' ORDER BY cm.created_at LIMIT 15").bind(p.id).all<any>(),
      p.community_id
        ? env.DB.prepare("SELECT p.id, p.text FROM posts p JOIN users u ON u.id = p.user_id WHERE p.community_id = ? AND p.id != ? AND p.hidden = 0 AND p.sensitive = 0 AND p.kind = 'post' AND u.status != 'banned' ORDER BY p.created_at DESC LIMIT 8").bind(p.community_id, p.id).all<any>()
        : Promise.resolve({ results: [] as any[] }),
    ]);
    const url = `https://wootw.com/p/${p.id}`;
    return {
      title,
      // 短文的摘要太短，搜尋引擎會判斷描述不足：補上分類版、留言數和第一則留言
      description: clip([p.text || '（圖片）', p.board ? `${p.board}討論` : '', p.comment_count ? `${p.comment_count} 則留言` : '', cm.results[0] ? `網友：${cm.results[0].text}` : '', '在窩Woo！暢所欲言'].filter(Boolean).join('｜'), 150),
      image: p.image_key ? `/img/${p.image_key}` : null,
      type: 'article',
      jsonld: {
        '@context': 'https://schema.org', '@type': 'DiscussionForumPosting', url, mainEntityOfPage: url,
        headline: clip(headline, 100), text: clip(p.text || '', 1000),
        author: { '@type': 'Person', name: p.name, url: `https://wootw.com/u/${p.handle}` },
        datePublished: new Date(p.created_at).toISOString(),
        ...(p.image_key ? { image: `https://wootw.com/img/${p.image_key}` } : {}),
        interactionStatistic: [{ '@type': 'InteractionCounter', interactionType: 'https://schema.org/LikeAction', userInteractionCount: p.like_count }, { '@type': 'InteractionCounter', interactionType: 'https://schema.org/CommentAction', userInteractionCount: p.comment_count }],
        ...(cm.results.length ? { comment: cm.results.map((x: any) => ({ '@type': 'Comment', text: clip(x.text || '', 300), author: { '@type': 'Person', name: x.name }, datePublished: new Date(x.created_at).toISOString() })) } : {}),
      },
      body: `<nav><a href="/">窩Woo！</a>${p.board_slug ? ` › <a href="/c/${esc(p.board_slug)}">${esc(p.board)}</a>` : ''}</nav>`
        + `<article><h1>${esc(headline)}</h1><p>作者：<a href="/u/${esc(p.handle)}">${esc(p.name)}</a></p><p>${esc(p.text || '').replace(/\n/g, '<br>')}</p></article>`
        + (cm.results.length ? `<section><h2>留言（${p.comment_count}）</h2><ul>${cm.results.map((x: any) => `<li>${esc(x.name)}：${esc(clip(x.text || '', 200))}</li>`).join('')}</ul></section>` : '')
        + (rel.results.length ? `<section><h2>${esc(p.board || '')}的其他討論</h2><ul>${rel.results.map((x: any) => `<li><a href="/p/${x.id}">${esc(clip((x.text || '').split('\n')[0], 60))}</a></li>`).join('')}</ul></section>` : ''),
    };
  }
  if ((m = path.match(/^\/u\/([\w]+)$/))) {
    const u = await env.DB.prepare("SELECT name, handle, bio, avatar_key, banner_key FROM users WHERE handle = ? AND status != 'banned'").bind(m[1]).first<any>();
    if (!u) return null;
    return { title: `${u.name}（@${u.handle}）｜窩Woo！`, description: clip(u.bio || `來窩Woo！看看 ${u.name} 的日常`, 140), image: u.banner_key ? `/img/${u.banner_key}` : u.avatar_key ? `/img/${u.avatar_key}` : null, type: 'profile' };
  }
  if ((m = path.match(/^\/album\/([\w]+)$/))) {
    const a = await env.DB.prepare(
      "SELECT a.title, a.description, a.sensitive, u.name, (SELECT image_key FROM album_photos ph WHERE ph.album_id = a.id ORDER BY ph.created_at LIMIT 1) AS cover FROM albums a JOIN users u ON u.id = a.user_id WHERE a.id = ?"
    ).bind(m[1]).first<any>();
    if (!a) return null;
    return { title: `${a.title}｜${a.name} 的相簿`, description: a.sensitive ? '這本相簿含敏感內容。' : clip(a.description || '窩Woo！相簿', 140), image: !a.sensitive && a.cover ? `/img/${a.cover}` : null };
  }
  if ((m = path.match(/^\/c\/([a-z0-9-]+)$/))) {
    const c = await env.DB.prepare('SELECT id, name, description, icon FROM communities WHERE slug = ?').bind(m[1]).first<any>();
    if (!c) return null;
    const posts = await env.DB.prepare("SELECT p.id, p.text, u.name FROM posts p JOIN users u ON u.id = p.user_id WHERE p.community_id = ? AND p.hidden = 0 AND p.sensitive = 0 AND u.status != 'banned' ORDER BY p.created_at DESC LIMIT 20").bind(c.id).all<any>();
    return {
      title: `${c.icon} ${c.name}｜窩Woo！分類版`,
      description: clip(`${c.description || c.name}。在窩Woo！暢所欲言，不怕被亂刪。`, 140),
      image: null,
      body: `<h1>${esc(c.name)}</h1><p>${esc(c.description || '')}</p><ul>${posts.results.map((x: any) => `<li><a href="/p/${x.id}">${esc(clip((x.text || '').split('\\n')[0], 80))}</a>（${esc(x.name)}）</li>`).join('')}</ul>`,
    };
  }
  if ((m = path.match(/^\/tag\/(.+)$/))) {
    const tag = decodeURIComponent(m[1]).replace(/[%_]/g, '').slice(0, 20);
    const posts = await env.DB.prepare("SELECT p.id, p.text, p.link_title, u.name FROM posts p JOIN users u ON u.id = p.user_id WHERE p.text LIKE ? AND p.hidden = 0 AND p.sensitive = 0 AND u.status != 'banned' ORDER BY p.created_at DESC LIMIT 20").bind(`%#${tag}%`).all<any>();
    const first = posts.results[0];
    return {
      title: `#${tag} 最新討論、影片與心得｜窩Woo！`,
      description: clip(`窩Woo！上關於 #${tag} 的最新文章、影片和網友討論。${first ? (first.link_title || first.text || '').split('\n')[0] : ''}`, 150),
      image: null,
      body: `<h1>#${esc(tag)}</h1><ul>${posts.results.map((x: any) => `<li><a href="/p/${x.id}">${esc(clip((x.text || '').replace(/\n/g, ' '), 140))}</a>（${esc(x.name)}）${x.link_title ? `（${esc(clip(x.link_title, 80))}）` : ''}</li>`).join('')}</ul>`,
    };
  }
  return null;
}

export async function withOg(env: Env, req: Request): Promise<Response> {
  const url = new URL(req.url);
  const page = await env.ASSETS.fetch(new Request(new URL('/index.html', url.origin).toString(), { headers: req.headers }));
  let meta: Meta | null = null;
  try { meta = await metaFor(env, url.pathname); } catch {}
  if (!meta) return page;
  const img = new URL(meta.image || '/og.png', url.origin).toString();
  const tags = [
    `<meta property="og:site_name" content="窩Woo！">`,
    `<meta property="og:type" content="${meta.type || 'website'}">`,
    `<meta property="og:title" content="${esc(meta.title)}">`,
    `<meta property="og:description" content="${esc(meta.description)}">`,
    `<meta property="og:image" content="${esc(img)}">`,
    `<meta property="og:url" content="${esc(url.origin + url.pathname)}">`,
    `<meta name="twitter:card" content="${meta.image ? 'summary_large_image' : 'summary'}">`,
    `<meta name="description" content="${esc(meta.description)}">`,
    `<link rel="canonical" href="${esc(url.origin + url.pathname)}">`,
    meta.jsonld ? `<script type="application/ld+json">${JSON.stringify(meta.jsonld).replace(/</g, '\\u003c')}</script>` : '',
  ].join('');
  return new HTMLRewriter()
    .on('title', { element(e) { e.setInnerContent(meta!.title); } })
    .on('meta[name="description"]', { element(e) { e.remove(); } })
    .on('meta[property^="og:"]', { element(e) { e.remove(); } })
    .on('link[rel="canonical"]', { element(e) { e.remove(); } })
    .on('head', { element(e) { e.append(tags, { html: true }); } })
    // 給搜尋引擎與不執行 JavaScript 的爬蟲看的文字內容（跟畫面上顯示的是同一份）
    .on('body', { element(e) { if (meta!.body) e.prepend(`<noscript>${meta!.body}</noscript>`, { html: true }); } })
    .transform(new Response(page.body, { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'public, max-age=60' } }));
}

/** robots.txt */
export async function robots(env: Env, origin: string) {
  const n = await postSitemapPages(env).catch(() => 0);
  const extra = Array.from({ length: n }, (_, i) => `Sitemap: ${origin}/sitemap-posts-${i + 1}.xml\n`).join('');
  return `User-agent: *\nAllow: /\nDisallow: /api/\nDisallow: /admin\nDisallow: /auth/\nDisallow: /settings\nDisallow: /messages\nDisallow: /notifications\nDisallow: /shop\n\nSitemap: ${origin}/sitemap.xml\n${extra}`;
}

const POSTS_PER_SITEMAP = 5000;
const PUBLIC_POSTS = "FROM posts p JOIN users u ON u.id = p.user_id WHERE p.hidden = 0 AND p.sensitive = 0 AND p.kind != 'repost' AND u.status = 'active'";
async function postSitemapPages(env: Env) {
  const r = await env.DB.prepare(`SELECT COUNT(*) AS n ${PUBLIC_POSTS}`).first<{ n: number }>();
  return Math.min(50, Math.ceil((r?.n || 0) / POSTS_PER_SITEMAP));
}

/** 全部公開文章的分頁 sitemap（每份 5000 篇，從舊到新，舊的那幾份內容不會再變） */
export async function postSitemap(env: Env, origin: string, page: number) {
  const rows = await env.DB.prepare(`SELECT p.id, p.created_at ${PUBLIC_POSTS} ORDER BY p.created_at ASC LIMIT ? OFFSET ?`).bind(POSTS_PER_SITEMAP, (page - 1) * POSTS_PER_SITEMAP).all<any>();
  if (!rows.results.length) return null;
  const day = (t: number) => new Date(t).toISOString().slice(0, 10);
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${rows.results.map((p: any) => `<url><loc>${origin}/p/${p.id}</loc><lastmod>${day(p.created_at)}</lastmod></url>`).join('\n')}\n</urlset>`;
}

/** sitemap.xml：首頁、分類版、透明度報告、最近的公開文章與活躍用戶 */
export async function sitemap(env: Env, origin: string) {
  const day = (t: number) => new Date(t).toISOString().slice(0, 10);
  const urls: { loc: string; lastmod?: string; freq?: string; pri?: string }[] = [
    { loc: '/', freq: 'hourly', pri: '1.0' },
    { loc: '/communities', freq: 'daily', pri: '0.8' },
    { loc: '/explore', freq: 'hourly', pri: '0.7' },
    { loc: '/about', freq: 'monthly', pri: '0.5' },
    { loc: '/transparency', freq: 'weekly', pri: '0.6' },
    // Two Strangers 匿名聊天：繁中主頁＋11 種語言頁（scripts/ts-prerender.mjs 產生）
    { loc: '/two-strangers/', freq: 'weekly', pri: '0.8' },
    ...['zh-hans', 'en', 'ja', 'ko', 'es', 'pt', 'fr', 'de', 'vi', 'th', 'id'].map((l) => ({ loc: `/two-strangers/${l}/`, freq: 'weekly', pri: '0.7' })),
  ];
  const boards = await env.DB.prepare('SELECT slug FROM communities').all<any>();
  for (const b of boards.results) urls.push({ loc: `/c/${b.slug}`, freq: 'hourly', pri: '0.8' });
  const posts = await env.DB.prepare(
    "SELECT p.id, p.created_at FROM posts p JOIN users u ON u.id = p.user_id WHERE p.hidden = 0 AND p.sensitive = 0 AND p.kind != 'repost' AND u.status = 'active' ORDER BY p.created_at DESC LIMIT 2000"
  ).all<any>();
  for (const p of posts.results) urls.push({ loc: `/p/${p.id}`, lastmod: day(p.created_at), freq: 'weekly', pri: '0.6' });
  // 熱門 #標籤頁（最近 7 天出現最多次的前 100 個）
  const recent = await env.DB.prepare("SELECT text FROM posts WHERE created_at > ? AND hidden = 0 AND sensitive = 0 AND text LIKE '%#%'").bind(Date.now() - 7 * 86400_000).all<any>();
  const count = new Map<string, number>();
  for (const r of recent.results) for (const t of new Set<string>((r.text || '').match(/#[^\s#，,。！!？?]{1,20}/gu) || [])) count.set(t.slice(1), (count.get(t.slice(1)) || 0) + 1);
  for (const [t] of [...count.entries()].filter(([, n]) => n >= 2).sort((a, b) => b[1] - a[1]).slice(0, 100)) urls.push({ loc: `/tag/${encodeURIComponent(t)}`, freq: 'daily', pri: '0.5' });
  const users = await env.DB.prepare("SELECT handle FROM users WHERE status = 'active' AND is_content = 0 ORDER BY last_seen_at DESC LIMIT 500").all<any>();
  for (const u of users.results) urls.push({ loc: `/u/${u.handle}`, freq: 'daily', pri: '0.4' });
  const x = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.map((u) => `<url><loc>${x(origin + u.loc)}</loc>${u.lastmod ? `<lastmod>${u.lastmod}</lastmod>` : ''}${u.freq ? `<changefreq>${u.freq}</changefreq>` : ''}${u.pri ? `<priority>${u.pri}</priority>` : ''}</url>`).join('\n')}\n</urlset>`;
}
