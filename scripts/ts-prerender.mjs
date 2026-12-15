// Two Strangers：把繁中文字、搜尋標題／描述、常見問題、結構化資料（JSON-LD）直接寫進 index.html，
// 讓搜尋引擎不用跑 JavaScript 也看得到內容；每種語言另外產生 public/two-strangers/<語言>/index.html（自己的網址、標題、常見問題）。改了 public/two-strangers/i18n.js 或 index.html 之後跑：node scripts/ts-prerender.mjs
import fs from "node:fs";
const dir = new URL("../public/two-strangers/", import.meta.url);
globalThis.window = {};
eval(fs.readFileSync(new URL("i18n.js", dir), "utf8"));
const T = window.TS_I18N, L = window.TS_LANGS;
const esc = (x) => String(x).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const SRC = fs.readFileSync(new URL("index.html", dir), "utf8");
const URL0 = "https://wootw.com/two-strangers/";
const OGL = { "zh-Hant": "zh_TW", "zh-Hans": "zh_CN", en: "en_US", ja: "ja_JP", ko: "ko_KR", es: "es_ES", pt: "pt_BR", fr: "fr_FR", de: "de_DE", vi: "vi_VN", th: "th_TH", id: "id_ID" };
const pageOf = (l) => URL0 + (l === "zh-Hant" ? "" : l.toLowerCase() + "/");
// 產生一種語言的網頁：主頁（繁中）＝ public/two-strangers/index.html，其他語言＝ public/two-strangers/<語言>/index.html
function render(lang) {
  const Z = T[lang], E = T.en, g = (k) => (Z[k] !== undefined ? Z[k] : E[k]);
  let h = SRC;
  // 語言頁先把主頁產生過的 window.__TS_LANG 拿掉再放自己的
  h = h.replace(/<script>window\.__TS_LANG=[^<]*<\/script>\n?/, "");
  h = h.replace(/<html lang="[^"]*">/, `<html lang="${lang}">`);
  if (lang !== "zh-Hant") h = h.replace("<script src=\"/two-strangers/i18n.js", `<script>window.__TS_LANG=${JSON.stringify(lang)}</script>\n<script src="/two-strangers/i18n.js`);
  // data-t 的元素：填入這個語言的文字（JS 載入後會照使用者選的語言換掉）
  h = h.replace(/(<(\w+)\b[^>]*\bdata-t="(\w+)"[^>]*>)([\s\S]*?)(<\/\2>)/g, (m, open, tag, k, _, close) => typeof g(k) === "string" ? open + g(k) + close : m);
  h = h.replace(/(<span id="ageTxt">)[\s\S]*?(<\/span>)/, `$1${g("age")}$2`);
  h = h.replace(/(<title data-seo="seoT">)[\s\S]*?(<\/title>)/, `$1${esc(g("seoT"))}$2`);
  for (const [id, v] of [["mdesc", g("seoD")], ["ogd", g("seoD")], ["ogt", g("seoT")], ["ogurl", pageOf(lang)]]) h = h.replace(new RegExp(`(id="${id}" content=")[^"]*(")`), `$1${esc(v)}$2`);
  h = h.replace(/(<link rel="canonical" id="canon" href=")[^"]*(")/, `$1${pageOf(lang)}$2`);
  h = h.replace(/(<meta property="og:locale" content=")[^"]*(")/, `$1${OGL[lang]}$2`);
  h = h.replace(/(<input[^>]*id="nick"[^>]*placeholder=")[^"]*(")/, `$1${esc(g("nickPh"))}$2`);
  h = h.replace(/(<div id="faqList">)[\s\S]*?(<\/div>\s*<\/section>)/, `$1${g("faq").map(([q, a]) => `<details><summary>${q}</summary><p>${a}</p></details>`).join("")}</div>\n</section>`);
  const ld = [
    { "@context": "https://schema.org", "@type": "WebApplication", name: "Two Strangers", alternateName: ["Two Strangers 匿名聊天", "匿名相遇，隨心暢聊"],
      url: pageOf(lang), description: g("seoD"), applicationCategory: "SocialNetworkingApplication", operatingSystem: "Any (web browser)",
      browserRequirements: "Requires JavaScript and WebSocket", isAccessibleForFree: true, inLanguage: lang,
      offers: { "@type": "Offer", price: "0", priceCurrency: "TWD" },
      image: URL0 + "og.jpg", logo: URL0 + "icon512.png", screenshot: URL0 + "og.jpg",
      publisher: { "@type": "Organization", name: "窩Woo！", url: "https://wootw.com/", logo: "https://wootw.com/icon-512.png" } },
    { "@context": "https://schema.org", "@type": "FAQPage", inLanguage: lang,
      mainEntity: g("faq").map(([q, a]) => ({ "@type": "Question", name: q, acceptedAnswer: { "@type": "Answer", text: a } })) },
    { "@context": "https://schema.org", "@type": "BreadcrumbList", itemListElement: [
      { "@type": "ListItem", position: 1, name: "窩Woo！", item: "https://wootw.com/" },
      { "@type": "ListItem", position: 2, name: "Two Strangers", item: pageOf(lang) }] },
  ];
  const block = `<!--ld--><script type="application/ld+json">${JSON.stringify(ld).replace(/</g, "\\u003c")}</script><!--/ld-->`;
  h = /<!--ld-->[\s\S]*?<!--\/ld-->/.test(h) ? h.replace(/<!--ld-->[\s\S]*?<!--\/ld-->/, block) : h.replace("</head>", block + "\n</head>");
  return h;
}
for (const [lang] of L) {
  const out = lang === "zh-Hant" ? new URL("index.html", dir) : new URL(lang.toLowerCase() + "/index.html", dir);
  if (lang !== "zh-Hant") fs.mkdirSync(new URL(lang.toLowerCase() + "/", dir), { recursive: true });
  fs.writeFileSync(out, render(lang));
}
console.log("two-strangers prerendered", L.length, "languages");
