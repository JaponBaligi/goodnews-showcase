const article = $('Loop Articles').item.json;
const openai = $input.first().json;
function parseMaybeJson(v) {
  if (v == null) return null;
  if (typeof v === 'object') return v;
  if (typeof v !== 'string') return null;
  try {
    return JSON.parse(v);
  } catch (e) {
    const m = String(v).match(/\{[\s\S]*\}/);
    if (!m) return null;
    try {
      return JSON.parse(m[0]);
    } catch (e2) {
      return null;
    }
  }
}
function unwrapIdentities(payload) {
  if (!payload || typeof payload !== 'object') return [];
  if (Array.isArray(payload.identities)) return payload.identities;
  if (Array.isArray(payload.output)) {
    for (const msg of payload.output) {
      const parts = Array.isArray(msg?.content) ? msg.content : [];
      for (const part of parts) {
        const parsed = parseMaybeJson(part?.text ?? part?.output_text);
        if (parsed && Array.isArray(parsed.identities)) return parsed.identities;
      }
    }
  }
  const legacy = parseMaybeJson(payload.text ?? payload.message?.content ?? null);
  if (legacy && Array.isArray(legacy.identities)) return legacy.identities;
  return [];
}
const identities = unwrapIdentities(openai);
const existing = new Set((article.existing_keys || []).map((k) => String(k).toLowerCase()));
const BARE = new Set([
  'united', 'forest', 'city', 'cod', 'ai', 'panic', 'milan', 'inter', 'wolves', 'arsenal', 'chelsea',
  'liverpool', 'tottenham', 'spurs', 'barca', 'bayern', 'juve', 'real', 'man', 'fc', 'club', 'logo',
  'brand', 'game', 'sport', 'tech', 'news', 'the', 'and', 'inc', 'ltd', 'llc',
]);
const GIVEN = new Set([
  'john', 'alex', 'james', 'david', 'michael', 'chris', 'mark', 'paul', 'tom', 'sam', 'ben', 'dan',
  'joe', 'jack', 'ryan', 'luke', 'matt', 'adam', 'will', 'max', 'leo', 'noah', 'liam', 'owen', 'kyle',
  'anna', 'emma', 'sara', 'sarah', 'lisa', 'kate', 'amy', 'lucy', 'mary', 'jane', 'kim', 'lee', 'jay',
]);
const text = (String(article.title || '') + ' \n ' + String(article.content || '')).toLowerCase();
function wordBoundary(hay, key) {
  const k = key.toLowerCase();
  if (!k) return false;
  const escaped = k.replace(/[.*+?^$()|[\]\\]/g, '\\$&').replace(/[{}]/g, (ch) => '\\' + ch);
  const re = new RegExp('(?:^|[^a-z0-9])' + escaped + '(?:[^a-z0-9]|$)', 'i');
  return re.test(hay);
}
function mapVertical(cat, vert) {
  const v = String(vert || '').toLowerCase();
  if (v === 'beauty' || v === 'style' || v === 'game' || v === 'tech') return v;
  const c = String(cat || '').toLowerCase();
  if (c.includes('beauty')) return 'beauty';
  if (c.includes('style')) return 'style';
  if (c.includes('game')) return 'game';
  if (c.includes('tech')) return 'tech';
  return 'tech';
}
const UA = 'GoodNewsDictGrower/1.0 (identity-grower)';
const THUMB_WIDTH = 800;
async function wikiGet(url) {
  return await this.helpers.httpRequest({
    method: 'GET', url, headers: { 'User-Agent': UA }, json: true, timeout: 15000,
  });
}
async function restSummary(title) {
  const slug = encodeURIComponent(String(title).trim().replace(/ /g, '_'));
  try {
    return await wikiGet.call(this, 'https://en.wikipedia.org/api/rest_v1/page/summary/' + slug);
  } catch (e) {
    return null;
  }
}
async function searchTitle(q) {
  try {
    const params = new URLSearchParams({ action: 'query', list: 'search', srsearch: q, srlimit: '3', format: 'json' });
    const data = await wikiGet.call(this, 'https://en.wikipedia.org/w/api.php?' + params);
    const rows = data?.query?.search || [];
    return rows.map((r) => String(r.title || '').trim()).filter(Boolean);
  } catch (e) {
    return [];
  }
}
function isRejectedFormat(url) {
  return /\.(pdf|tiff?|eps|psd|bmp)(\?|#|$)/i.test(String(url || ''));
}
function isRasterUrl(url) {
  const u = String(url || '').toLowerCase();
  if (/\.svg\.png(\?|#|$)/.test(u)) return true;
  return /\.(png|jpe?g|webp|gif)(\?|#|$)/.test(u);
}
function isRawVectorUrl(url) {
  const u = String(url || '').toLowerCase();
  if (/\.svg\.png(\?|#|$)/.test(u)) return false;
  return /\.svg(\?|#|$)/.test(u);
}
function toRasterThumbUrl(url, width = THUMB_WIDTH) {
  const raw = String(url || '').trim();
  if (!raw || isRejectedFormat(raw)) return '';
  if (isRasterUrl(raw)) return raw;
  if (!/^https:\/\/upload\.wikimedia\.org\//i.test(raw)) return '';
  if (!isRawVectorUrl(raw)) return '';
  if (raw.includes('/thumb/')) {
    let out = raw.replace(/\/(\d+)px-([^/?#]+)(?:\.svg)?(\?.*)?$/i, '/' + width + 'px-$2.svg.png');
    if (!/\.svg\.png/i.test(out)) out = out.replace(/\/(\d+)px-([^/?#]+)(\?.*)?$/i, '/' + width + 'px-$2.png');
    return out.split('#')[0];
  }
  const m = raw.match(/^https:\/\/upload\.wikimedia\.org\/wikipedia\/(commons|en)\/(.+?)(?:\?|#|$)/i);
  if (!m) return '';
  const file = m[2].split('/').pop() || '';
  return 'https://upload.wikimedia.org/wikipedia/' + m[1] + '/thumb/' + m[2] + '/' + width + 'px-' + file + '.png';
}
function normalizeFetchUrl(url) {
  const raw = String(url || '').trim();
  if (!raw || isRejectedFormat(raw)) return '';
  if (isRasterUrl(raw)) return raw.split('#')[0];
  return toRasterThumbUrl(raw);
}
function pickThumbUrl(summary) {
  const thumb = String(summary?.thumbnail?.source || '').trim();
  if (thumb) return normalizeFetchUrl(thumb) || '';
  const orig = String(summary?.originalimage?.source || '').trim();
  if (!orig || isRejectedFormat(orig)) return '';
  return normalizeFetchUrl(orig) || '';
}
function isBadgeOrLogoAsset(url, pageTitle) {
  const u = String(url || '').toLowerCase();
  const p = String(pageTitle || '').toLowerCase();
  if (/badge|crest|logo|wordmark|emblem|fc_badge|_fc\.|_afc\.|_cfc\.|shield|escudo/.test(u)) return true;
  if (/\b(f\.c\.|fc|afc|cfc|football club)\b/.test(p) && !/\b(player|footballer|born)\b/.test(p)) return true;
  return false;
}
function looksLikePerson(summary) {
  if (!summary || typeof summary !== 'object') return false;
  if (String(summary.type || '') === 'disambiguation') return false;
  const desc = String(summary.description || '').toLowerCase();
  const extract = String(summary.extract || '').toLowerCase();
  const blob = desc + ' ' + extract;
  const orgish = /\b(football club|association football club|video game|company|organization|organisation|stadium|brand|software|console)\b/.test(blob);
  const personish = /\b(born|player|footballer|coach|manager|ceo|founder|actress|actor|singer|director|athlete|politician|entrepreneur|developer|designer|streamer|youtuber|musician|presenter)\b/.test(blob)
    || /\bis an? (american|british|english|scottish|welsh|irish|dutch|german|french|spanish|italian|brazilian|argentinian|portuguese|japanese|korean|chinese|australian|canadian|nigerian|ghanaian)\b/.test(extract);
  if (orgish && !personish) return false;
  return personish;
}
function validateImage(thumbUrl, role, pageTitle) {
  const url = normalizeFetchUrl(thumbUrl);
  if (!url || !/^https:\/\/upload\.wikimedia\.org\//i.test(url)) return null;
  if (role === 'portrait') {
    if (isBadgeOrLogoAsset(url, pageTitle)) return null;
    const isEn = url.includes('/wikipedia/en/');
    const isCommons = url.includes('/wikipedia/commons/');
    if (!isCommons && !isEn) return null;
    return { url };
  }
  return { url };
}
function filterKeys(rawKeys, name, role) {
  let keys = (Array.isArray(rawKeys) ? rawKeys : [])
    .map((k) => String(k || '').trim().toLowerCase()).filter(Boolean);
  keys = [...new Set(keys)];
  keys = keys.filter((k) => {
    if (k.length < 4) return false;
    const parts = k.split(/\s+/);
    if (parts.length === 1) {
      if (BARE.has(k) || GIVEN.has(k)) return false;
      if (role === 'portrait') {
        if (k.length < 5) return false;
        return wordBoundary(text, k);
      }
      if (k.length < 5) return false;
    }
    return true;
  });
  keys = keys.filter((k) => wordBoundary(text, k) || wordBoundary(text, name.toLowerCase()));
  if (role === 'portrait') {
    const multi = keys.filter((k) => k.includes(' '));
    const surname = keys.filter((k) => !k.includes(' ') && k.length >= 5 && !GIVEN.has(k) && !BARE.has(k));
    if (multi.length) return [...multi, ...surname.slice(0, 1)];
    if (surname.length && wordBoundary(text, name.toLowerCase()) && name.trim().includes(' ')) {
      return [name.toLowerCase().trim(), surname[0]];
    }
    return multi.length ? multi : [];
  }
  return keys;
}
async function resolveWiki(wiki_query, name, role) {
  const queries = [wiki_query, name].filter(Boolean);
  for (const query of queries) {
    let titles = [query];
    const found = await searchTitle.call(this, query);
    for (const t of found) if (!titles.includes(t)) titles.push(t);
    for (const title of titles.slice(0, 4)) {
      const summary = await restSummary.call(this, title);
      if (!summary) continue;
      if (role === 'portrait' && !looksLikePerson(summary)) continue;
      const thumb = pickThumbUrl(summary);
      if (!thumb) continue;
      const pageTitle = String(summary?.title || title || query);
      const validated = validateImage(thumb, role, pageTitle);
      if (!validated) continue;
      return {
        wiki_hit: true,
        wiki_image_url: validated.url,
        wiki_page_title: pageTitle,
      };
    }
  }
  return { wiki_hit: false, wiki_image_url: '', wiki_page_title: '' };
}

function ignSlugify(s) {
  return String(s || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 80);
}
function ignTitleMatch(query, title) {
  const stop = new Set(['the', 'a', 'an', 'of', 'and', 'game', 'games', 'logo', 'ign', 'review', 'franchise']);
  const qToks = String(query || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().split(/\s+/).filter((t) => t.length >= 3 && !stop.has(t));
  const t = String(title || '').toLowerCase();
  if (!qToks.length || !t) return false;
  let hits = 0;
  for (const tok of qToks) if (t.includes(tok)) hits += 1;
  if (qToks.length === 1) return hits >= 1;
  return hits >= Math.ceil(qToks.length * 0.6);
}
function ignExtractOg(html) {
  const body = String(html || '');
  const m = body.match(/property=["']og:image["'][^>]*content=["']([^"']+)["']/i)
    || body.match(/content=["']([^"']+)["'][^>]*property=["']og:image["']/i);
  const url = m && m[1] ? m[1].replace(/&amp;/g, '&') : '';
  if (!/^https:\/\/(?:assets(?:-prd)?\.ignimgs\.com|media\.ign\.com)\//i.test(url)) return '';
  if (/favicon|sprite|icon|logo-ign|avatar/i.test(url)) return '';
  return url;
}
async function ignGetHtml(url) {
  try {
    return await this.helpers.httpRequest({
      method: 'GET',
      url,
      headers: { 'User-Agent': UA, Accept: 'text/html' },
      returnFullResponse: true,
      ignoreHttpStatusErrors: true,
      timeout: 20000,
    });
  } catch (e) {
    return null;
  }
}
async function resolveIgn(wiki_query, name, category, role) {
  if (String(category || '').toLowerCase() !== 'game') return null;
  if (!['brand', 'logo', 'product_logo', 'key_art'].includes(String(role || '').toLowerCase())) return null;
  const queries = [wiki_query, name].map((x) => String(x || '').trim()).filter(Boolean);
  const tried = new Set();
  for (const query of queries) {
    const slugs = [ignSlugify(query)];
    const noYear = slugs[0].replace(/-\d{4}$/, '');
    if (noYear && noYear !== slugs[0]) slugs.push(noYear);
    for (const slug of slugs) {
      if (!slug || tried.has(slug)) continue;
      tried.add(slug);
      const pageUrl = 'https://www.ign.com/games/' + slug;
      const res = await ignGetHtml.call(this, pageUrl);
      if (!res || Number(res.statusCode || res.status || 0) !== 200) continue;
      let body = res.body;
      if (Buffer.isBuffer(body)) body = body.toString('utf8');
      else body = String(body || '');
      const titleM = body.match(/<title[^>]*>([^<]+)/i);
      const title = String(titleM && titleM[1] || '');
      if (/error 404|not found/i.test(title)) continue;
      if (!ignTitleMatch(query, title)) continue;
      const image = ignExtractOg(body);
      if (!image) continue;
      return {
        wiki_hit: true,
        wiki_image_url: image,
        wiki_page_title: title.replace(/\s+-\s*IGN\s*$/i, '').trim() || query,
        source: 'ign',
        ign_page: pageUrl,
      };
    }
  }
  // DuckDuckGo site search fallback
  const primary = queries[0];
  if (!primary) return null;
  try {
    const ddgUrl = 'https://html.duckduckgo.com/html/?q=' + encodeURIComponent('site:ign.com/games ' + primary);
    const res = await ignGetHtml.call(this, ddgUrl);
    if (!res || Number(res.statusCode || res.status || 0) !== 200) return null;
    let body = res.body;
    if (Buffer.isBuffer(body)) body = body.toString('utf8');
    else body = String(body || '');
    const raw = [...body.matchAll(/uddg=([^&"]+)/g)].map((m) => {
      try { return decodeURIComponent(m[1]); } catch (e) { return m[1]; }
    });
    for (const u of raw) {
      const m = String(u).match(/ign\.com\/games\/(?!franchise\/|platform\/|producer\/)([a-z0-9-]+)/i);
      if (!m) continue;
      const slug = m[1].toLowerCase();
      if (tried.has(slug)) continue;
      tried.add(slug);
      const pageUrl = 'https://www.ign.com/games/' + slug;
      const pageRes = await ignGetHtml.call(this, pageUrl);
      if (!pageRes || Number(pageRes.statusCode || pageRes.status || 0) !== 200) continue;
      let html = pageRes.body;
      if (Buffer.isBuffer(html)) html = html.toString('utf8');
      else html = String(html || '');
      const titleM = html.match(/<title[^>]*>([^<]+)/i);
      const title = String(titleM && titleM[1] || '');
      if (!ignTitleMatch(primary, title)) continue;
      const image = ignExtractOg(html);
      if (!image) continue;
      return {
        wiki_hit: true,
        wiki_image_url: image,
        wiki_page_title: title.replace(/\s+-\s*IGN\s*$/i, '').trim() || primary,
        source: 'ign',
        ign_page: pageUrl,
      };
    }
  } catch (e) {
    return null;
  }
  return null;
}

const BRAND_ROLES = new Set(['brand', 'logo', 'product_logo', 'key_art']);
const sorted = identities.slice().sort((a, b) => (Number(a.priority) || 99) - (Number(b.priority) || 99));
const seenLocal = new Set();
const toPersist = [];
let brandCount = 0;
let portraitCount = 0;
for (const id of sorted) {
  if (brandCount + portraitCount >= 6) break;
  const role = String(id.role || '').toLowerCase();
  if (!BRAND_ROLES.has(role) && role !== 'portrait') continue;
  if (role === 'portrait' && portraitCount >= 3) continue;
  if (BRAND_ROLES.has(role) && brandCount >= 3) continue;
  let category = String(id.category || '').toLowerCase();
  if (!['beauty', 'style', 'game', 'tech'].includes(category)) {
    category = mapVertical(article.category, article.vertical);
  }
  const name = String(id.name || '').trim();
  const wiki_query = String(id.wiki_query || name).trim();
  if (!name || !wiki_query) continue;
  const keys = filterKeys(id.identity_keys, name, role);
  if (!keys.length) continue;
  if (keys.some((k) => existing.has(k) || seenLocal.has(k))) continue;
  keys.forEach((k) => seenLocal.add(k));
  let wiki = await resolveWiki.call(this, wiki_query, name, role);
  if (!wiki.wiki_hit) {
    const ign = await resolveIgn.call(this, wiki_query, name, category, role);
    if (ign && ign.wiki_hit) wiki = ign;
  }
  if (!wiki.wiki_hit) continue;
  const safe = name.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 60) || 'identity';
  let asset_id;
  let safe_name;
  if (role === 'portrait') {
    asset_id = 'id_' + safe;
    safe_name = safe;
  } else if (role === 'key_art') {
    asset_id = 'product_' + safe;
    safe_name = safe + '_key';
  } else {
    asset_id = 'brand_' + safe;
    safe_name = safe + '_logo';
  }
  toPersist.push({
    dump_id: article.dump_id,
    article_title: article.title,
    name, role, category, wiki_query, identity_keys: keys,
    tags: keys.slice(0, 2),
    asset_id,
    safe_name,
    ...wiki,
    source: wiki.source || 'wikimedia',
    ign_page: wiki.ign_page || '',
    needs_persist: true,
  });
  if (role === 'portrait') portraitCount += 1;
  else brandCount += 1;
}
if (!toPersist.length) {
  return [{
    json: {
      dump_id: article.dump_id,
      article_title: article.title,
      needs_persist: false,
      added: 0,
      wiki_resolved: 0,
    },
  }];
}
return toPersist.map((c) => ({ json: c }));
