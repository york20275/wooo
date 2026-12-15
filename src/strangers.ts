// @ts-nocheck  （從 nan-studio-site 的 lobby/src/strangers.js 搬過來的 Durable Object，2026-12-15）
// Two Strangers（/two-strangers/）：免登入的一對一匿名文字聊天。
// 整個服務一個 Durable Object（idFromName("hub")），WebSocket Hibernation，資料存在這個物件自己的 SQLite。
// 網站 functions/api/strangers.js 檢查過參數後轉進來，標頭帶：
//   x-ts-id 瀏覽器識別碼（localStorage 隨機產生）／x-ts-ip IP 的雜湊（不存原始 IP）／x-ts-cc 國家代碼（一律顯示）／x-ts-nick 暱稱
// GM 後台（/admin/strangers.html）經 functions/api/strangers-gm.js 連進來，帶 x-ts-gm（網站已驗證後台登入；公開入口會把這個標頭刪掉）。
//
// 聊天房間（2026-12-15 站長要求）：
//   - 房間和訊息存在 SQLite（rooms／msgs），兩人都沒「離開」就一直在：重新整理、斷線，用同一個瀏覽器識別碼連回來就接回原房間（{t:'resume'}）。
//     斷線的一方保留 GRACE（10 分鐘），對方看到「暫時斷線」；超過就結束房間。任何一方按離開／跳過／檢舉＝房間結束，訊息全部刪除。
//   - 圖片：房間開始滿 IMG_AFTER（10 分鐘）才能傳，一張最多 IMG_MAX 字元（用戶端壓縮成 jpeg／webp dataURL），10 秒一張。
//   - 廣告：關鍵字（GM 可改，kv 'kw'）命中就把訊息換成「[疑似廣告，已隱藏]」並記到 spam；同一句開場白在不同房間重複也記；
//     命中次數達 kv 'auto'（0＝關閉）自動停權 24 小時。
//   - 檢舉：存在 reports（附被檢舉當下最後 20 則文字訊息當證據），24 小時內 3 個不同的人檢舉 → 自動停權 24 小時。
//   - 停權：bans（key＝瀏覽器識別碼或 IP 雜湊）。
// 不做自動翻譯（站長決定：省額度）。國家／地區一律顯示。
// 人少時的「熱鬧感」（2026-12-15 站長要求，GM 後台可以關，kv 'fake' = {on, n, m}）：
//   - 顯示的線上人數＝真實人數＋隨時間跳動的假人數（showN）；GM 後台看到的一律是真實人數。
//   - 等待中、而且沒有其他真人在等的人，等 FAKE_WAIT 後會配對到假的對象（暱稱、國家隨機），1.5～4 秒後「對方離開了」。
//     真人永遠優先：假配對中的人有真人進來就直接結束假配對、跟真人配對。假配對不寫進 rooms、不算進每日配對次數。
//
// 用戶端 → 伺服器：{t:'find',lang,nick}／{t:'lang',l}／{t:'stop'}／{t:'m',x}／{t:'img',d}／{t:'ty',on}／{t:'skip'}／{t:'report',why}／{t:'g',d}／{t:'n'}
// 伺服器 → 用戶端：{t:'hi',n}／{t:'wait',n}／{t:'match',nick,cc,lang,el}／{t:'resume',nick,cc,lang,el,away,hist}／{t:'m',x,id}／{t:'img',d,id}／
//                 {t:'sys',x}（管理員提醒）／{t:'away'}／{t:'back'}／{t:'ty',on}／{t:'end',why}／{t:'g',d}／{t:'n',n}／{t:'err',x}
// GM → 伺服器：{t:'stats'|'rooms'|'reports'|'bans'|'spam'|'kw'}／{t:'watch',rid}／{t:'unwatch'}／{t:'end',rid}／{t:'warn',rid,x}／
//             {t:'ban',keys:[…],hours,why,nick}／{t:'unban',k}／{t:'rdone',id}／{t:'spamclear',id}／{t:'kwset',kw,auto}
import { DurableObject } from "cloudflare:workers";

const MSG_MAX = 500;              // 一則訊息最多字數
const RATE_N = 8, RATE_MS = 5000; // 5 秒內最多 8 則
const BLOCK_DAYS = 60;            // 檢舉後互相不再配對的天數
const BAN_REPORTS = 3;            // 24 小時內被 3 個不同的人檢舉 → 停權
const BAN_HOURS = 24;
const DAY = 86400000, MIN = 60000;
export const GRACE = 10 * MIN;    // 斷線保留房間的時間
export const IMG_AFTER = 10 * MIN; // 聊滿 10 分鐘才能傳圖片
const IMG_MAX = 200000;           // 圖片 dataURL 最多字元
const IMG_GAP = 10000;            // 10 秒一張
const HIST_MAX = 400;             // 每個房間最多保留的訊息數
const FAKE_WAIT = [5000, 12000];   // 等多久給一次假配對（之後每次再多等一點）
const FAKE_NICK = ["", "", "", "", "", "小雨", "阿哲", "Momo", "路過", "貓貓", "夜貓子", "Leo", "小白", "Kai", "無聊中", "Yuki", "阿傑", "Ann", "Jay", "睡不著", "Rin", "小鹿", "Max", "Coco", "Ken", "芒果", "Hana", "lulu", "阿翔", "Nina"];
const FAKE_CC = [["TW", 46], ["HK", 8], ["MY", 6], ["US", 6], ["JP", 5], ["SG", 4], ["CN", 4], ["KR", 3], ["VN", 3], ["PH", 3], ["TH", 2], ["ID", 2], ["CA", 2], ["GB", 2], ["AU", 2], ["DE", 1], ["FR", 1]];
const DEFAULT_KW = ["加賴", "加line", "line id", "賴id", "加我line", "telegram", "加tg", "加我ig", "微信", "wechat", "vx", "約炮", "援交", "代儲", "穩賺", "投資群", "飛機群"];

const clean = (s, n) => String(s ?? "").replace(/[\u0000-\u001f\u007f​-‏‪-‮]/g, " ").trim().slice(0, n);
const LINK = /(https?:\/\/|www\.)\S+|\b[a-z0-9-]+\.(com|net|org|tw|io|me|gg|ly|co|cc|xyz|app|link|top|vip|club|site|shop|info|biz|live)\b(\/\S*)?/gi;
export const scrub = (s) => clean(s, MSG_MAX).replace(LINK, "[連結已隱藏]");
const norm = (s) => String(s).toLowerCase().replace(/[\s_\-.。·・]/g, "");
export const LANGS = ["zh-Hant", "zh-Hans", "en", "ja", "ko", "es", "pt", "fr", "de", "vi", "th", "id"];
const langOf = (l) => (LANGS.includes(l) ? l : "en");
const rid8 = () => crypto.randomUUID().replace(/-/g, "").slice(0, 10);
const day = (t = Date.now()) => new Date(t + 8 * 3600000).toISOString().slice(0, 10); // 台灣日期

export class StrangersHub extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS rooms (rid TEXT PRIMARY KEY, a_id TEXT, a_ip TEXT, a_nick TEXT, a_cc TEXT, a_lang TEXT,
        b_id TEXT, b_ip TEXT, b_nick TEXT, b_cc TEXT, b_lang TEXT, start INTEGER, last INTEGER, n INTEGER DEFAULT 0,
        a_gone INTEGER DEFAULT 0, b_gone INTEGER DEFAULT 0, flag INTEGER DEFAULT 0);
      CREATE INDEX IF NOT EXISTS rooms_a ON rooms(a_id); CREATE INDEX IF NOT EXISTS rooms_b ON rooms(b_id);
      CREATE TABLE IF NOT EXISTS msgs (rid TEXT, seq INTEGER, side INTEGER, k TEXT, x TEXT, at INTEGER, PRIMARY KEY (rid, seq));
      CREATE TABLE IF NOT EXISTS reports (id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER, rid TEXT, rep_id TEXT, rep_ip TEXT,
        tgt_id TEXT, tgt_ip TEXT, tgt_nick TEXT, tgt_cc TEXT, why TEXT, log TEXT, done INTEGER DEFAULT 0);
      CREATE TABLE IF NOT EXISTS bans (k TEXT PRIMARY KEY, until INTEGER, why TEXT, nick TEXT, at INTEGER, by TEXT);
      CREATE TABLE IF NOT EXISTS spam (id TEXT PRIMARY KEY, ip TEXT, nick TEXT, cc TEXT, hits INTEGER DEFAULT 0, rep INTEGER DEFAULT 0,
        last INTEGER, sample TEXT, fm TEXT);
      CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT);`);
  }

  // ---------- 小工具
  grace() { return +this.env.TS_GRACE || GRACE; } // 測試時可以縮短
  q(s, ...a) { return [...this.sql.exec(s, ...a)]; }
  one(s, ...a) { return this.q(s, ...a)[0] || null; }
  kv(k, d) { const r = this.one("SELECT v FROM kv WHERE k=?", k); return r ? JSON.parse(r.v) : d; }
  setKv(k, v) { this.sql.exec("INSERT INTO kv(k,v) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v", k, JSON.stringify(v)); }
  send(ws, o) { try { ws.send(typeof o === "string" ? o : JSON.stringify(o)); } catch (e) {} }
  att(ws) { return ws.deserializeAttachment() || {}; }
  set(ws, a) { ws.serializeAttachment(a); }
  users() { return this.ctx.getWebSockets("user"); }
  gms() { return this.ctx.getWebSockets("gm"); }
  online() { return this.users().length; }
  fakeCfg() { return { on: this.env.TS_FAKE === "0" ? 0 : 1, n: 18, m: 46, ...this.kv("fake", {}) }; } // TS_FAKE=0：測試時預設關
  // 用戶看到的線上人數：真實＋假人數（照台灣時間的早晚、每 20 秒跳一次，大家看到的一樣）
  showN() {
    const real = this.online(), f = this.fakeCfg();
    if (!f.on) return real;
    const now = Date.now(), hr = new Date(now + 8 * 3600000).getUTCHours();
    const curve = [.8, .7, .55, .4, .3, .25, .25, .3, .4, .5, .55, .6, .65, .6, .6, .62, .65, .7, .78, .85, .92, 1, 1, .95][hr];
    const b = Math.floor(now / 20000), r = (k) => { let x = (k * 2654435761) >>> 0; x ^= x >>> 15; x = Math.imul(x, 2246822519) >>> 0; x ^= x >>> 13; return (x >>> 0) / 4294967296; };
    const base = f.n + (f.m - f.n) * curve;
    return real + Math.max(0, Math.round(base * (0.85 + 0.3 * r(Math.floor(b / 6))) + (r(b) - 0.5) * 8));
  }
  // 房間裡某一邊目前的連線（可能斷線＝null）
  sideWs(room, side) {
    const id = side === 0 ? room.a_id : room.b_id;
    for (const w of this.ctx.getWebSockets("u:" + id)) { const a = this.att(w); if (a.rid === room.rid && a.side === side) return w; }
    return null;
  }
  room(rid) { return rid ? this.one("SELECT * FROM rooms WHERE rid=?", rid) : null; }
  toWatchers(rid, o) { const s = JSON.stringify(o); for (const g of this.gms()) if (this.att(g).watch === rid) this.send(g, s); }
  bannedUntil(id, ip) { return this.banInfo(id, ip).until; }
  banInfo(id, ip) {
    const r = this.one("SELECT until, by FROM bans WHERE (k=? OR k=?) AND until>? ORDER BY until DESC LIMIT 1", id, ip, Date.now());
    return r ? { until: r.until, gm: r.by && r.by !== "auto" ? 1 : 0 } : { until: 0, gm: 0 };
  }
  async blocks(id) {
    const now = Date.now();
    const list = (await this.ctx.storage.get("b:" + id)) || [];
    return new Set(list.filter((e) => e[1] > now).map((e) => e[0]));
  }
  async addBlock(owner, other) {
    const now = Date.now();
    const list = ((await this.ctx.storage.get("b:" + owner)) || []).filter((e) => e[1] > now && e[0] !== other);
    list.push([other, now + BLOCK_DAYS * DAY]);
    await this.ctx.storage.put("b:" + owner, list.slice(-300));
  }
  hist(rid, withImg = true) {
    return this.q("SELECT seq,side,k,x,at FROM msgs WHERE rid=? ORDER BY seq", rid).map((m) => (withImg || m.k !== "img" ? m : { ...m, x: "" }));
  }
  addMsg(room, side, k, x) {
    const seq = (room.n || 0) + 1, at = Date.now();
    this.sql.exec("INSERT INTO msgs(rid,seq,side,k,x,at) VALUES(?,?,?,?,?,?)", room.rid, seq, side, k, x, at);
    this.sql.exec("UPDATE rooms SET n=?, last=? WHERE rid=?", seq, at, room.rid);
    if (seq % 50 === 0) this.sql.exec("DELETE FROM msgs WHERE rid=? AND seq<=?", room.rid, seq - HIST_MAX);
    room.n = seq; room.last = at;
    this.toWatchers(room.rid, { t: "gm", rid: room.rid, m: { seq, side, k, x, at } });
    return seq;
  }

  // ---------- 連線
  async fetch(request) {
    if (request.headers.get("upgrade") !== "websocket") return new Response("expected websocket", { status: 426 });
    const h = request.headers;
    const [client, server] = Object.values(new WebSocketPair());
    const gm = clean(h.get("x-ts-gm"), 40);
    if (gm) {
      this.ctx.acceptWebSocket(server, ["gm"]);
      server.serializeAttachment({ gm, watch: "" });
      this.send(server, { t: "hi", gm });
      return new Response(null, { status: 101, webSocket: client });
    }
    const id = clean(h.get("x-ts-id"), 40), ip = clean(h.get("x-ts-ip"), 64);
    if (!/^[A-Za-z0-9_-]{8,40}$/.test(id) || !ip) return new Response("bad request", { status: 400 });
    const sid = crypto.randomUUID().slice(0, 13);
    this.ctx.acceptWebSocket(server, ["user", "s:" + sid, "u:" + id]);
    const a = {
      sid, id, ip, st: 0, rid: "", side: 0, since: 0, rt: 0, rc: 0, it: 0, fm: 0,
      nick: clean(h.get("x-ts-nick"), 16) || "",
      cc: /^[A-Z]{2}$/.test(h.get("x-ts-cc") || "") && !["XX", "T1"].includes(h.get("x-ts-cc")) ? h.get("x-ts-cc") : "",
      lang: "en", ban: 0,
    };
    const bi = this.banInfo(id, ip); a.ban = bi.until;
    server.serializeAttachment(a);
    this.send(server, { t: "hi", n: this.showN() });
    if (a.ban) { this.send(server, { t: "err", x: "banned", until: a.ban, gm: bi.gm }); return new Response(null, { status: 101, webSocket: client }); }
    // 還有沒離開的房間：接回去
    const room = this.one("SELECT * FROM rooms WHERE a_id=? OR b_id=? ORDER BY start DESC LIMIT 1", id, id);
    if (room) this.resume(server, a, room);
    return new Response(null, { status: 101, webSocket: client });
  }

  resume(ws, a, room) {
    const side = room.a_id === a.id ? 0 : 1;
    // 同一個人在別的分頁開著：舊的讓出來
    for (const w of this.ctx.getWebSockets("u:" + a.id)) {
      if (w === ws) continue;
      const o = this.att(w);
      if (o.rid === room.rid) { o.st = 0; o.rid = ""; this.set(w, o); this.send(w, { t: "end", why: "moved" }); }
    }
    a.st = 2; a.rid = room.rid; a.side = side; a.fm = 1;
    a.nick = side === 0 ? room.a_nick : room.b_nick; a.lang = side === 0 ? room.a_lang : room.b_lang;
    this.set(ws, a);
    this.sql.exec(`UPDATE rooms SET ${side === 0 ? "a_gone" : "b_gone"}=0 WHERE rid=?`, room.rid);
    const p = side === 0 ? "b" : "a";
    const peer = this.sideWs(room, 1 - side);
    this.send(ws, {
      t: "resume", nick: room[p + "_nick"], cc: room[p + "_cc"], lang: room[p + "_lang"], el: Date.now() - room.start,
      away: !peer, hist: this.hist(room.rid).map((m) => [m.seq, m.side === side ? 1 : 0, m.k, m.x]),
    });
    if (peer) this.send(peer, { t: "back" });
    this.toWatchers(room.rid, { t: "gmst", rid: room.rid, side, on: 1 });
  }

  // 房間結束：通知還在的人、刪掉訊息
  endRoom(rid, leaver, why, toLeaver) {
    const room = this.room(rid);
    if (!room) return;
    for (const side of [0, 1]) {
      const w = this.sideWs(room, side);
      if (!w) continue;
      const a = this.att(w);
      a.st = 0; a.rid = ""; this.set(w, a);
      if (side !== leaver) this.send(w, { t: "end", why });
      else if (toLeaver) this.send(w, { t: "end", why: toLeaver });
    }
    this.sql.exec("DELETE FROM msgs WHERE rid=?", rid);
    this.sql.exec("DELETE FROM rooms WHERE rid=?", rid);
    this.toWatchers(rid, { t: "gend", rid });
  }

  async find(ws, a) {
    if (a.ban && a.ban > Date.now()) return this.send(ws, { t: "err", x: "banned", until: a.ban, gm: this.banInfo(a.id, a.ip).gm });
    if (a.st === 2) this.endRoom(a.rid, a.side, "left");
    if (a.st === 3) { a.st = 0; this.set(ws, a); }
    a = this.att(ws);
    const mine = await this.blocks(a.id);
    let best = null, bestA = null;
    for (const w of this.users()) {
      if (w === ws) continue;
      const b = this.att(w);
      if ((b.st !== 1 && b.st !== 3) || b.id === a.id || b.ip === a.ip) continue;
      if (mine.has(b.id) || mine.has(b.ip)) continue;
      if (bestA && b.since >= bestA.since) continue;
      const theirs = await this.blocks(b.id);
      if (theirs.has(a.id) || theirs.has(a.ip)) continue;
      best = w; bestA = b;
    }
    if (best) {
      const b = this.att(best), me = this.att(ws);
      if ((b.st === 1 || b.st === 3) && me.st !== 2) {
        if (b.st === 3) this.send(best, { t: "end", why: "left" }); // 假配對中：先結束假的，改配真人
        const rid = rid8(), now = Date.now();
        this.sql.exec(`INSERT INTO rooms(rid,a_id,a_ip,a_nick,a_cc,a_lang,b_id,b_ip,b_nick,b_cc,b_lang,start,last) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`,
          rid, b.id, b.ip, b.nick, b.cc, b.lang, me.id, me.ip, me.nick, me.cc, me.lang, now, now);
        b.st = 2; b.rid = rid; b.side = 0; b.fm = 0; me.st = 2; me.rid = rid; me.side = 1; me.fm = 0;
        this.set(ws, me); this.set(best, b);
        this.send(best, { t: "match", nick: me.nick, cc: me.cc, lang: me.lang, el: 0 });
        this.send(ws, { t: "match", nick: b.nick, cc: b.cc, lang: b.lang, el: 0 });
        const k = "day:" + day(); this.setKv(k, this.kv(k, 0) + 1);
        return;
      }
    }
    const me = this.att(ws);
    me.st = 1; me.rid = ""; me.since = Date.now(); this.set(ws, me);
    this.send(ws, { t: "wait", n: this.showN() });
    this.fakeLater(ws, me);
  }

  // 假配對：等一下還在等、而且沒有其他真人在等，就給一個假的對象，幾秒後離開
  fakeLater(ws, me) {
    const f = this.fakeCfg();
    if (!f.on) return;
    const n = me.fk || 0, wait = +this.env.TS_FAKE_WAIT || FAKE_WAIT[0] + Math.random() * (FAKE_WAIT[1] - FAKE_WAIT[0]) + Math.min(n, 6) * 2500;
    const since = me.since;
    setTimeout(() => {
      let a; try { a = this.att(ws); } catch (e) { return; }
      if (a.st !== 1 || a.since !== since || !this.fakeCfg().on) return;
      if (this.users().some((w) => w !== ws && this.att(w).st === 1)) return; // 有真人在等：不要搶
      let t = Math.random() * 100, cc = "TW";
      for (const [c, w] of FAKE_CC) { if ((t -= w) < 0) { cc = c; break; } }
      a.st = 3; a.fk = n + 1; this.set(ws, a);
      this.send(ws, { t: "match", nick: FAKE_NICK[Math.floor(Math.random() * FAKE_NICK.length)], cc, lang: a.lang, el: 0 });
      setTimeout(() => {
        let b; try { b = this.att(ws); } catch (e) { return; }
        if (b.st !== 3) return;
        b.st = 0; this.set(ws, b);
        this.send(ws, { t: "end", why: "left" });
      }, 1500 + Math.random() * 2500);
    }, wait);
  }

  ban(keys, until, why, nick, by) {
    const now = Date.now();
    for (const k of keys) if (k) this.sql.exec("INSERT INTO bans(k,until,why,nick,at,by) VALUES(?,?,?,?,?,?) ON CONFLICT(k) DO UPDATE SET until=excluded.until, why=excluded.why, at=excluded.at, by=excluded.by",
      k, until, clean(why, 60), clean(nick, 16), now, by || "");
    // 他們的房間（就算斷線中）直接結束，線上的人馬上踢掉
    for (const k of keys) for (const r of this.q("SELECT rid,a_id,a_ip FROM rooms WHERE a_id=? OR a_ip=? OR b_id=? OR b_ip=?", k, k, k, k))
      this.endRoom(r.rid, r.a_id === k || r.a_ip === k ? 0 : 1, "left", "banned");
    for (const w of this.users()) {
      const a = this.att(w);
      if (!keys.includes(a.id) && !keys.includes(a.ip)) continue;
      if (a.st === 2) this.endRoom(a.rid, a.side, "left");
      const b = this.att(w); b.st = 0; b.ban = until; this.set(w, b);
      this.send(w, { t: "err", x: "banned", until, gm: by && by !== "auto" ? 1 : 0 });
    }
  }

  async report(ws, a, why) {
    const room = this.room(a.rid);
    if (!room) return;
    const p = a.side === 0 ? "b" : "a";
    const tgt = { id: room[p + "_id"], ip: room[p + "_ip"], nick: room[p + "_nick"], cc: room[p + "_cc"] };
    await this.addBlock(a.id, tgt.id); await this.addBlock(a.id, tgt.ip);
    await this.addBlock(tgt.id, a.id); await this.addBlock(tgt.id, a.ip);
    const tside = 1 - a.side;
    const log = this.q("SELECT side,k,x FROM msgs WHERE rid=? ORDER BY seq DESC LIMIT 20", room.rid).reverse()
      .map((m) => [m.side === tside ? 1 : 0, m.k === "img" ? "[圖片]" : m.x]);
    const now = Date.now();
    this.sql.exec("INSERT INTO reports(at,rid,rep_id,rep_ip,tgt_id,tgt_ip,tgt_nick,tgt_cc,why,log) VALUES(?,?,?,?,?,?,?,?,?,?)",
      now, room.rid, a.id, a.ip, tgt.id, tgt.ip, tgt.nick, tgt.cc, clean(why, 20), JSON.stringify(log));
    const r = this.one("SELECT COUNT(DISTINCT rep_id) AS c FROM reports WHERE (tgt_id=? OR tgt_ip=?) AND at>?", tgt.id, tgt.ip, now - DAY);
    this.endRoom(room.rid, a.side, "left"); // 被檢舉的人只看到「對方離開了」
    if (r && r.c >= BAN_REPORTS) this.ban([tgt.id, tgt.ip], now + BAN_HOURS * 3600000, "自動：24 小時內被 " + r.c + " 人檢舉", tgt.nick, "auto");
  }

  // 廣告偵測：回傳要送出的文字
  spamCheck(ws, a, room, x) {
    const kw = this.kv("kw", DEFAULT_KW);
    const n = norm(x);
    const hit = kw.some((k) => k && n.includes(norm(k)));
    let rep = false;
    if (!a.fm && x.length >= 6) { // 這個房間的第一句話：跟他上一個房間的第一句一樣＝複製貼上的開場白
      a.fm = 1; this.set(ws, a);
      const s = this.one("SELECT fm FROM spam WHERE id=?", a.id);
      rep = !!(s && s.fm && s.fm === n);
      this.sql.exec("INSERT INTO spam(id,ip,nick,cc,hits,rep,last,sample,fm) VALUES(?,?,?,?,0,0,?,'',?) ON CONFLICT(id) DO UPDATE SET fm=excluded.fm, ip=excluded.ip, nick=excluded.nick",
        a.id, a.ip, a.nick, a.cc, Date.now(), n);
    }
    if (!hit && !rep) return x;
    this.sql.exec(`INSERT INTO spam(id,ip,nick,cc,hits,rep,last,sample) VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET
      hits=hits+excluded.hits, rep=rep+excluded.rep, last=excluded.last, sample=excluded.sample, ip=excluded.ip, nick=excluded.nick, cc=excluded.cc`,
      a.id, a.ip, a.nick, a.cc, hit ? 1 : 0, rep ? 1 : 0, Date.now(), x.slice(0, 120));
    this.sql.exec("UPDATE rooms SET flag=1 WHERE rid=?", room.rid);
    const auto = +this.kv("auto", 0);
    const s = this.one("SELECT hits FROM spam WHERE id=?", a.id);
    if (auto > 0 && s && s.hits >= auto) {
      this.ban([a.id, a.ip], Date.now() + BAN_HOURS * 3600000, "自動：廣告關鍵字 " + s.hits + " 次", a.nick, "auto");
      return null;
    }
    return hit ? "[疑似廣告，已隱藏]" : x;
  }

  async webSocketMessage(ws, raw) {
    if (typeof raw !== "string" || raw.length > IMG_MAX + 200) return;
    let m; try { m = JSON.parse(raw); } catch (e) { return; }
    const a = this.att(ws);
    if (a.gm) return this.gmMessage(ws, a, m);
    if (m.t !== "img" && raw.length > 4000) return;
    switch (m.t) {
      case "find":
        if (typeof m.lang === "string") a.lang = langOf(m.lang);
        if (typeof m.nick === "string") a.nick = clean(m.nick, 16);
        this.set(ws, a);
        return this.find(ws, a);
      case "stop": case "skip":
        if (a.st === 2) return this.endRoom(a.rid, a.side, "left");
        if (m.t === "stop" || a.st === 3) { a.st = 0; this.set(ws, a); }
        return;
      case "report":
        if (a.st === 2) return this.report(ws, a, m.why);
        return;
      case "n":
        return this.send(ws, { t: "n", n: this.showN() });
      case "lang":
        a.lang = langOf(m.l); this.set(ws, a); return;
      case "m": case "img": case "ty": case "g": {
        if (a.st !== 2) return;
        const room = this.room(a.rid);
        if (!room) { a.st = 0; a.rid = ""; this.set(ws, a); return this.send(ws, { t: "end", why: "left" }); }
        const p = this.sideWs(room, 1 - a.side);
        if (m.t === "ty") return p && this.send(p, { t: "ty", on: !!m.on });
        if (m.t === "g") { const d = JSON.stringify(m.d ?? null); if (d.length > 1500) return; return p && this.send(p, { t: "g", d: m.d }); }
        const now = Date.now();
        if (m.t === "img") {
          const d = String(m.d || "");
          const after = +this.env.TS_IMG_AFTER || IMG_AFTER; // 測試時可以縮短
          if (now - room.start < after) return this.send(ws, { t: "err", x: "imglock", left: after - (now - room.start) });
          if (now - a.it < IMG_GAP) return this.send(ws, { t: "err", x: "slow" });
          if (d.length > IMG_MAX || !/^data:image\/(jpeg|webp|png);base64,[A-Za-z0-9+/=]+$/.test(d)) return this.send(ws, { t: "err", x: "imgbad" });
          a.it = now; this.set(ws, a);
          const id = this.addMsg(room, a.side, "img", d);
          if (p) this.send(p, { t: "img", d, id });
          return this.send(ws, { t: "ok", id });
        }
        if (now - a.rt > RATE_MS) { a.rt = now; a.rc = 0; }
        if (++a.rc > RATE_N) { this.set(ws, a); return this.send(ws, { t: "err", x: "slow" }); }
        this.set(ws, a);
        let x = scrub(m.x);
        if (!x) return;
        x = this.spamCheck(ws, this.att(ws), room, x);
        if (x === null) return;
        const id = this.addMsg(room, a.side, "m", x);
        if (p) this.send(p, { t: "m", x, id });
        return;
      }
    }
  }

  // ---------- GM 後台
  gmMessage(ws, g, m) {
    const now = Date.now();
    switch (m.t) {
      case "stats": {
        let waiting = 0; for (const w of this.users()) if (this.att(w).st === 1) waiting++;
        const rooms = this.one("SELECT COUNT(*) AS c, SUM(CASE WHEN a_gone>0 OR b_gone>0 THEN 1 ELSE 0 END) AS away FROM rooms");
        const rep = this.one("SELECT COUNT(*) AS c, SUM(CASE WHEN done=0 THEN 1 ELSE 0 END) AS open FROM reports WHERE at>?", now - DAY);
        const bans = this.one("SELECT COUNT(*) AS c FROM bans WHERE until>?", now);
        const spam = this.one("SELECT COUNT(*) AS c FROM spam WHERE hits>0 OR rep>1");
        const days = [0, 1, 2, 3, 4, 5, 6].map((i) => { const d = day(now - i * DAY); return [d, this.kv("day:" + d, 0)]; });
        return this.send(ws, { t: "stats", shown: this.showN(), fake: this.fakeCfg(), online: this.online(), waiting, rooms: rooms.c || 0, away: rooms.away || 0, rep24: rep.c || 0, repOpen: rep.open || 0, bans: bans.c || 0, spam: spam.c || 0, days, gms: this.gms().length });
      }
      case "rooms": {
        const list = this.q("SELECT rid,a_id,a_ip,a_nick,a_cc,b_id,b_ip,b_nick,b_cc,start,last,n,a_gone,b_gone,flag FROM rooms ORDER BY start DESC LIMIT 500")
          .map((r) => ({ ...r, a_on: !!this.sideWs(r, 0), b_on: !!this.sideWs(r, 1) }));
        return this.send(ws, { t: "rooms", list, now });
      }
      case "watch": {
        const room = this.room(m.rid);
        g.watch = room ? room.rid : ""; this.set(ws, g);
        if (!room) return this.send(ws, { t: "gend", rid: m.rid });
        return this.send(ws, { t: "hist", room: { ...room, a_on: !!this.sideWs(room, 0), b_on: !!this.sideWs(room, 1) }, msgs: this.hist(room.rid) });
      }
      case "unwatch": g.watch = ""; this.set(ws, g); return;
      case "end": return this.endRoom(m.rid, -1, "gm");
      case "warn": {
        const room = this.room(m.rid), x = clean(m.x, 200);
        if (!room || !x) return;
        this.addMsg(room, 2, "sys", x);
        for (const s of [0, 1]) { const w = this.sideWs(room, s); if (w) this.send(w, { t: "sys", x }); }
        return;
      }
      case "ban": {
        const keys = (Array.isArray(m.keys) ? m.keys : []).map((k) => clean(k, 64)).filter(Boolean).slice(0, 4);
        if (!keys.length) return;
        const h = +m.hours > 0 ? Math.min(+m.hours, 24 * 3650) : 24 * 365 * 100;
        this.ban(keys, now + h * 3600000, m.why || "GM 停權", m.nick, g.gm);
        return this.send(ws, { t: "ok", x: "已封鎖" });
      }
      case "unban": this.sql.exec("DELETE FROM bans WHERE k=?", clean(m.k, 64)); return this.gmMessage(ws, g, { t: "bans" });
      case "bans": return this.send(ws, { t: "bans", list: this.q("SELECT * FROM bans WHERE until>? ORDER BY at DESC LIMIT 500", now) });
      case "reports": return this.send(ws, { t: "reports", list: this.q("SELECT * FROM reports ORDER BY id DESC LIMIT 200").map((r) => ({ ...r, log: JSON.parse(r.log || "[]"), banned: this.bannedUntil(r.tgt_id, r.tgt_ip) })) });
      case "rdone": this.sql.exec("UPDATE reports SET done=1 WHERE id=?", +m.id || 0); return this.gmMessage(ws, g, { t: "reports" });
      case "spam": return this.send(ws, { t: "spam", list: this.q("SELECT id,ip,nick,cc,hits,rep,last,sample FROM spam WHERE hits>0 OR rep>1 ORDER BY last DESC LIMIT 300").map((s) => ({ ...s, banned: this.bannedUntil(s.id, s.ip), online: this.ctx.getWebSockets("u:" + s.id).length > 0 })) });
      case "spamclear": this.sql.exec("UPDATE spam SET hits=0, rep=0 WHERE id=?", clean(m.id, 40)); return this.gmMessage(ws, g, { t: "spam" });
      case "fakeset": {
        const f = { on: m.on ? 1 : 0, n: Math.max(0, Math.min(500, +m.n || 0)), m: Math.max(0, Math.min(500, +m.m || 0)) };
        if (f.m < f.n) f.m = f.n;
        this.setKv("fake", f); return this.gmMessage(ws, g, { t: "stats" });
      }
      case "kw": return this.send(ws, { t: "kw", kw: this.kv("kw", DEFAULT_KW), auto: +this.kv("auto", 0) });
      case "kwset": {
        const kw = (Array.isArray(m.kw) ? m.kw : []).map((k) => clean(k, 30)).filter(Boolean).slice(0, 300);
        this.setKv("kw", kw); this.setKv("auto", Math.max(0, Math.min(50, +m.auto || 0)));
        return this.gmMessage(ws, g, { t: "kw" });
      }
    }
  }

  // ---------- 斷線、計時
  async webSocketClose(ws) {
    const a = this.att(ws);
    if (!a.gm && a.st === 2 && a.rid) {
      const room = this.room(a.rid);
      // 同一個人還有別的連線在這個房間（例如剛重新整理）就不算斷線
      if (room && !this.ctx.getWebSockets("u:" + a.id).some((w) => w !== ws && this.att(w).rid === a.rid)) {
        const now = Date.now();
        this.sql.exec(`UPDATE rooms SET ${a.side === 0 ? "a_gone" : "b_gone"}=? WHERE rid=?`, now, a.rid);
        const p = this.sideWs(room, 1 - a.side);
        if (p) this.send(p, { t: "away" });
        this.toWatchers(a.rid, { t: "gmst", rid: a.rid, side: a.side, on: 0 });
        const cur = await this.ctx.storage.getAlarm();
        if (!cur || cur > now + this.grace() + 1000) await this.ctx.storage.setAlarm(now + this.grace() + 1000);
      }
    }
    try { ws.close(1000, "bye"); } catch (e) {}
  }
  async webSocketError(ws) { return this.webSocketClose(ws); }

  // 斷線超過 GRACE 的房間結束；順便清掉過期的檢舉、停權、廣告紀錄
  async alarm() {
    const now = Date.now(), cut = now - this.grace();
    for (const r of this.q("SELECT rid,a_gone,b_gone FROM rooms WHERE (a_gone>0 AND a_gone<=?) OR (b_gone>0 AND b_gone<=?)", cut, cut))
      this.endRoom(r.rid, r.a_gone > 0 && r.a_gone <= cut ? 0 : 1, "left");
    this.sql.exec("DELETE FROM bans WHERE until<?", now);
    this.sql.exec("DELETE FROM reports WHERE at<?", now - 30 * DAY);
    this.sql.exec("DELETE FROM spam WHERE last<?", now - 30 * DAY);
    const nx = this.one("SELECT MIN(x) AS t FROM (SELECT a_gone AS x FROM rooms WHERE a_gone>0 UNION ALL SELECT b_gone FROM rooms WHERE b_gone>0)");
    const t = nx && nx.t;
    if (t) await this.ctx.storage.setAlarm(Math.max(now + 1000, t + this.grace() + 1000));
  }
}
