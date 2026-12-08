/**
 * Dict Grower — Phase 1 + Phase 2 (portraits)
 * Schedule 06:30 Europe/Istanbul. All WeeklyDump rows → extract → wiki → host persist → DELETE dump row.
 */
import {
  workflow,
  node,
  trigger,
  sticky,
  newCredential,
  ifElse,
  splitInBatches,
  nextBatch,
  expr,
} from '@n8n/workflow-sdk';

const DUMP = 'TABLE_DUMP';
const CHAT_ID = '1448568675';

const extractSchema = {
  type: 'object',
  properties: {
    identities: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          name: { type: 'string' },
          role: { type: 'string', enum: ['brand', 'logo', 'product_logo', 'key_art', 'portrait'] },
          category: { type: 'string', enum: ['sport', 'game', 'tech'] },
          wiki_query: { type: 'string' },
          identity_keys: { type: 'array', items: { type: 'string' } },
          priority: { type: 'number' },
        },
        required: ['name', 'role', 'category', 'wiki_query', 'identity_keys', 'priority'],
        additionalProperties: false,
      },
    },
  },
  required: ['identities'],
  additionalProperties: false,
};

const manualTrigger = trigger({
  type: 'n8n-nodes-base.manualTrigger',
  version: 1,
  config: { name: 'Manual Trigger', output: [{}] },
});

const scheduleTrigger = trigger({
  type: 'n8n-nodes-base.scheduleTrigger',
  version: 1.3,
  config: {
    name: 'Daily 06:30 Istanbul',
    parameters: { rule: { interval: [{ triggerAtHour: 6, triggerAtMinute: 30 }] } },
    output: [{}],
  },
});

const webhookTrigger = trigger({
  type: 'n8n-nodes-base.webhook',
  version: 2.1,
  config: {
    name: 'Webhook',
    parameters: {
      httpMethod: 'POST',
      path: 'dict-grower',
      responseMode: 'onReceived',
    },
    output: [{ headers: {}, params: {}, query: {}, body: {} }],
  },
});

const loadSelected = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Load Dump',
    parameters: {
      mode: 'runOnceForAllItems',
      jsCode: `
const nocodbUrl = 'http://nocodb:8080';
const token = String($env.NOCODB_TOKEN || '').trim();
if (!token) throw new Error('NOCODB_TOKEN env is not set on n8n');
const DUMP = 'TABLE_DUMP';
async function fetchAll() {
const rows = [];
let offset = 0;
const limit = 100;
while (true) {
const res = await this.helpers.httpRequest({
method: 'GET',
url: nocodbUrl + '/api/v2/tables/' + DUMP + '/records',
headers: { 'xc-token': token },
qs: {
limit, offset,
fields: 'Id,Title,Content,Category,Vertical,Selected,RankedAt',
},
});
rows.push(...(res.list || []));
if (!res.pageInfo || res.pageInfo.isLastPage) break;
offset += limit;
}
return rows;
}
const fs = require('fs');
let manifest = { assets: [], identity: [] };
try {
manifest = JSON.parse(fs.readFileSync('/data/image_dictionary/manifest.json', 'utf8'));
} catch (e) {}
const existingKeys = new Set();
for (const e of [...(manifest.identity || []), ...(manifest.assets || [])]) {
for (const k of e.identity_keys || []) {
const kk = String(k || '').trim().toLowerCase();
if (kk) existingKeys.add(kk);
}
}
const rows = await fetchAll.call(this);
if (!rows.length) {
return [{ json: { _empty: true, existing_keys: [...existingKeys], dump_count: 0 } }];
}
// Selected winners first, then the rest of the dump.
rows.sort((a, b) => Number(!!b.Selected) - Number(!!a.Selected));
return rows.map((r) => ({
json: {
dump_id: r.Id ?? r.id,
title: String(r.Title || ''),
content: String(r.Content || ''),
category: String(r.Category || ''),
vertical: String(r.Vertical || ''),
ranked_at: r.RankedAt || '',
selected: !!r.Selected,
existing_keys: [...existingKeys],
_empty: false,
},
}));
`,
    },
    output: [{
      dump_id: 1,
      title: 'Crystal Palace signed a forward',
      content: 'Crystal Palace FC confirmed a deal.',
      category: 'goodnews_sportnews',
      vertical: 'sport',
      existing_keys: ['arsenal'],
      _empty: false,
    }],
  },
});

// True = empty dump (skip). False = has dump articles (loop).
// Do NOT use boolean notTrue: n8n routed _empty:false to the false branch and
// spammed Telegram once per row (~126) without ever entering the loop.
const ifHasArticles = ifElse({
  version: 2.2,
  config: {
    name: 'IF Has Articles',
    parameters: {
      conditions: {
        options: { caseSensitive: true, leftValue: '', typeValidation: 'loose' },
        conditions: [{
          leftValue: expr('{{ $json._empty }}'),
          operator: { type: 'boolean', operation: 'true' },
          rightValue: '',
        }],
        combinator: 'and',
      },
    },
    output: [
      [{ _empty: true, dump_count: 0 }],
      [{ dump_id: 1, title: 'x', _empty: false, existing_keys: [] }],
    ],
  },
});

const emptyTelegram = node({
  type: 'n8n-nodes-base.telegram',
  version: 1.2,
  config: {
    name: 'Telegram Empty',
    parameters: {
      resource: 'message',
      operation: 'sendMessage',
      chatId: CHAT_ID,
      text: 'Dict Grower: 0 WeeklyDump rows. Skip.',
      additionalFields: { appendAttribution: false },
    },
    credentials: { telegramApi: newCredential('Telegram HITL') },
    executeOnce: true,
    output: [{ ok: true }],
  },
});

const articleLoop = splitInBatches({
  version: 3,
  config: {
    name: 'Loop Articles',
    parameters: { batchSize: 1 },
    output: [[{ dump_id: 1, title: 'x', content: 'y', existing_keys: [] }], []],
  },
});

const extractIdentities = node({
  type: '@n8n/n8n-nodes-langchain.openAi',
  version: 2.3,
  config: {
    name: 'Extract Identities',
    parameters: {
      resource: 'text',
      operation: 'response',
      modelId: { __rl: true, mode: 'list', value: 'gpt-4.1-mini', cachedResultName: 'GPT-4.1-MINI' },
      responses: {
        values: [
          {
            type: 'text',
            role: 'system',
            content:
              'Extract named visual identities for an image dictionary. Roles allowed: brand, logo, product_logo, key_art, portrait. Portrait = named people only (athletes, coaches, CEOs, founders, creators) clearly named in the article. Prefer full legal/common names for wiki_query and identity_keys. Never invent Wikimedia URLs, licenses, or file paths. Reject bare ambiguous tokens like united, forest, city, cod, ai, panic.',
          },
          {
            type: 'text',
            role: 'user',
            content: expr(
              'Category: {{ $json.category }}\\nVertical: {{ $json.vertical }}\\nTitle: {{ $json.title }}\\n\\nArticle:\\n{{ $json.content }}\\n\\nReturn JSON identities for clubs/brands/products/IPs (logo/crest/key art) AND clearly named people (portrait). Max 6 total. priority 1=highest.'
            ),
          },
        ],
      },
      simplify: true,
      options: {
        temperature: 0.2,
        maxTokens: 1200,
        textFormat: {
          textOptions: {
            type: 'json_schema',
            name: 'dict_identities',
            schema: JSON.stringify(extractSchema),
            strict: true,
          },
        },
      },
    },
    credentials: { openAiApi: newCredential('OpenAi account') },
    output: [{ output: '{"identities":[]}' }],
  },
});

const growArticle = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Hygiene Wiki Diff',
    parameters: {
      mode: 'runOnceForAllItems',
      jsCode: `
const article = $('Loop Articles').item.json;
const openai = $input.first().json;
function parseMaybeJson(v) {
  if (v == null) return null;
  if (typeof v === 'object') return v;
  if (typeof v !== 'string') return null;
  try {
    return JSON.parse(v);
  } catch (e) {
    const m = String(v).match(/\\{[\\s\\S]*\\}/);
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
const text = (String(article.title || '') + ' \\n ' + String(article.content || '')).toLowerCase();
function wordBoundary(hay, key) {
  const k = key.toLowerCase();
  if (!k) return false;
  const escaped = k.replace(/[.*+?^$()|[\\]\\\\]/g, '\\\\$&').replace(/[{}]/g, (ch) => '\\\\' + ch);
  const re = new RegExp('(?:^|[^a-z0-9])' + escaped + '(?:[^a-z0-9]|$)', 'i');
  return re.test(hay);
}
function mapVertical(cat, vert) {
  const v = String(vert || '').toLowerCase();
  if (v === 'sport' || v === 'game' || v === 'tech') return v;
  const c = String(cat || '').toLowerCase();
  if (c.includes('sport')) return 'sport';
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
  return /\\.(pdf|tiff?|eps|psd|bmp)(\\?|#|$)/i.test(String(url || ''));
}
function isRasterUrl(url) {
  const u = String(url || '').toLowerCase();
  if (/\\.svg\\.png(\\?|#|$)/.test(u)) return true;
  return /\\.(png|jpe?g|webp|gif)(\\?|#|$)/.test(u);
}
function isRawVectorUrl(url) {
  const u = String(url || '').toLowerCase();
  if (/\\.svg\\.png(\\?|#|$)/.test(u)) return false;
  return /\\.svg(\\?|#|$)/.test(u);
}
function toRasterThumbUrl(url, width = THUMB_WIDTH) {
  const raw = String(url || '').trim();
  if (!raw || isRejectedFormat(raw)) return '';
  if (isRasterUrl(raw)) return raw;
  if (!/^https:\\/\\/upload\\.wikimedia\\.org\\//i.test(raw)) return '';
  if (!isRawVectorUrl(raw)) return '';
  if (raw.includes('/thumb/')) {
    let out = raw.replace(/\\/(\\d+)px-([^/?#]+)(?:\\.svg)?(\\?.*)?$/i, '/' + width + 'px-$2.svg.png');
    if (!/\\.svg\\.png/i.test(out)) out = out.replace(/\\/(\\d+)px-([^/?#]+)(\\?.*)?$/i, '/' + width + 'px-$2.png');
    return out.split('#')[0];
  }
  const m = raw.match(/^https:\\/\\/upload\\.wikimedia\\.org\\/wikipedia\\/(commons|en)\\/(.+?)(?:\\?|#|$)/i);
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
  if (/badge|crest|logo|wordmark|emblem|fc_badge|_fc\\.|_afc\\.|_cfc\\.|shield|escudo/.test(u)) return true;
  if (/\\b(f\\.c\\.|fc|afc|cfc|football club)\\b/.test(p) && !/\\b(player|footballer|born)\\b/.test(p)) return true;
  return false;
}
function looksLikePerson(summary) {
  if (!summary || typeof summary !== 'object') return false;
  if (String(summary.type || '') === 'disambiguation') return false;
  const desc = String(summary.description || '').toLowerCase();
  const extract = String(summary.extract || '').toLowerCase();
  const blob = desc + ' ' + extract;
  const orgish = /\\b(football club|association football club|video game|company|organization|organisation|stadium|brand|software|console)\\b/.test(blob);
  const personish = /\\b(born|player|footballer|coach|manager|ceo|founder|actress|actor|singer|director|athlete|politician|entrepreneur|developer|designer|streamer|youtuber|musician|presenter)\\b/.test(blob)
    || /\\bis an? (american|british|english|scottish|welsh|irish|dutch|german|french|spanish|italian|brazilian|argentinian|portuguese|japanese|korean|chinese|australian|canadian|nigerian|ghanaian)\\b/.test(extract);
  if (orgish && !personish) return false;
  return personish;
}
function validateImage(thumbUrl, role, pageTitle) {
  const url = normalizeFetchUrl(thumbUrl);
  if (!url || !/^https:\\/\\/upload\\.wikimedia\\.org\\//i.test(url)) return null;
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
    const parts = k.split(/\\s+/);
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
    .replace(/[\\u0300-\\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 80);
}
function ignTitleMatch(query, title) {
  const stop = new Set(['the', 'a', 'an', 'of', 'and', 'game', 'games', 'logo', 'ign', 'review', 'franchise']);
  const qToks = String(query || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().split(/\\s+/).filter((t) => t.length >= 3 && !stop.has(t));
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
  if (!/^https:\\/\\/(?:assets(?:-prd)?\\.ignimgs\\.com|media\\.ign\\.com)\\//i.test(url)) return '';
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
    const noYear = slugs[0].replace(/-\\d{4}$/, '');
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
        wiki_page_title: title.replace(/\\s+-\\s*IGN\\s*$/i, '').trim() || query,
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
      const m = String(u).match(/ign\\.com\\/games\\/(?!franchise\\/|platform\\/|producer\\/)([a-z0-9-]+)/i);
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
        wiki_page_title: title.replace(/\\s+-\\s*IGN\\s*$/i, '').trim() || primary,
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
  if (!['sport', 'game', 'tech'].includes(category)) {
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
`,
    },
    output: [{
      dump_id: 1,
      needs_persist: true,
      asset_id: 'brand_crystal_palace',
      safe_name: 'crystal_palace_logo',
      role: 'brand',
      category: 'sport',
      identity_keys: ['crystal palace'],
      tags: ['crystal palace'],
      wiki_image_url: 'https://upload.wikimedia.org/wikipedia/en/0/0c/Crystal_Palace_FC_logo.svg',
      wiki_page_title: 'Crystal Palace F.C.',
    }],
  },
});

const ifNeedsPersist = ifElse({
  version: 2.2,
  config: {
    name: 'IF Needs Persist',
    parameters: {
      conditions: {
        options: { caseSensitive: true, leftValue: '', typeValidation: 'loose' },
        conditions: [{
          leftValue: expr('{{ $json.needs_persist }}'),
          operator: { type: 'boolean', operation: 'true' },
          rightValue: '',
        }],
        combinator: 'and',
      },
    },
    output: [[{ needs_persist: true, asset_id: 'brand_x' }], [{ needs_persist: false, dump_id: 1 }]],
  },
});

const buildPersistCmd = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Build Persist Command',
    parameters: {
      mode: 'runOnceForEachItem',
      jsCode: `
const j = $json;
const keys = JSON.stringify(j.identity_keys || []);
const tags = JSON.stringify(j.tags || []);
const q = (s) => "'" + String(s || '').replace(/'/g, "'\\\\''") + "'";
const command = [
'/home/tyger/n8n/data/scripts/persist-dict-identity-host.sh',
'url',
q(j.asset_id),
q(j.safe_name),
q(j.role),
q(j.category),
q(keys),
q(tags),
q(j.wiki_image_url),
q(j.wiki_page_title || ''),
q(j.source || (String(j.wiki_image_url || '').includes('ignimgs') ? 'ign' : 'wikimedia')),
q(j.ign_page || j.ign_page_url || ''),
].join(' ');
return { json: { ...j, command } };
`,
    },
    output: [{ command: '/home/tyger/n8n/data/scripts/persist-dict-identity-host.sh url ...', asset_id: 'brand_x' }],
  },
});

const persistSsh = node({
  type: 'n8n-nodes-base.ssh',
  version: 1,
  config: {
    name: 'Persist Identity SSH',
    parameters: {
      resource: 'command',
      operation: 'execute',
      command: expr('{{ $json.command }}'),
    },
    credentials: { sshPassword: newCredential('SSH Password account') },
    onError: 'continueErrorOutput',
    output: [{ stdout: '{"ok":true,"reason":"added","asset_id":"brand_x"}' }],
  },
});

const parsePersist = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Parse Persist',
    parameters: {
      mode: 'runOnceForEachItem',
      jsCode: `
const prev = $('Hygiene Wiki Diff').item.json;
const stdout = String($json.stdout || $json.data || '').trim();
let parsed = {};
try {
const line = stdout.split('\\n').filter(Boolean).slice(-1)[0] || '{}';
parsed = JSON.parse(line);
} catch (e) {
parsed = { ok: false, reason: 'parse_error' };
}
return {
json: {
dump_id: prev.dump_id,
article_title: prev.article_title,
asset_id: prev.asset_id,
persist_ok: !!parsed.ok,
persist_reason: parsed.reason || '',
runtime_path: parsed.runtime_path || '',
needs_persist: true,
},
};
`,
    },
    output: [{ dump_id: 1, persist_ok: true, asset_id: 'brand_x' }],
  },
});

const prepareDelete = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Prepare Delete',
    parameters: {
      mode: 'runOnceForAllItems',
      jsCode: `
const art = $('Loop Articles').item.json;
const results = $input.all().map((i) => i.json);
const added = results.filter((r) => r.persist_ok).length;
return [{
json: {
dump_id: art.dump_id,
article_title: art.title,
added,
processed: results.length,
},
}];
`,
    },
    output: [{ dump_id: 1, article_title: 'x', added: 1 }],
  },
});

const deleteDump = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Delete Audited Dump Row',
    parameters: {
      mode: 'runOnceForAllItems',
      jsCode: `
const j = $input.first().json;
const dumpId = j.dump_id;
const token = String($env.NOCODB_TOKEN || '').trim();
if (!token) throw new Error('NOCODB_TOKEN env is not set on n8n');
if (dumpId == null || dumpId === '') {
return [{ json: { ...j, dump_deleted: false, delete_reason: 'missing_id' } }];
}
await this.helpers.httpRequest({
method: 'DELETE',
url: 'http://nocodb:8080/api/v2/tables/TABLE_DUMP/records',
headers: { 'xc-token': token, 'Content-Type': 'application/json' },
body: { Id: dumpId },
});
return [{ json: { ...j, dump_deleted: true } }];
`,
    },
    output: [{ dump_id: 1, dump_deleted: true, added: 1 }],
  },
});

const summarizeRun = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Summarize Run',
    parameters: {
      mode: 'runOnceForAllItems',
      jsCode: `
const items = $input.all().map((i) => i.json);
const added = items.reduce((s, x) => s + (Number(x.added) || 0), 0);
const deleted = items.filter((x) => x.dump_deleted).length;
const titles = items.map((x) => x.article_title).filter(Boolean).slice(0, 12);
return [{
json: {
added_total: added,
dump_deleted: deleted,
articles: items.length,
telegram_text:
'Dict Grower done.\\nArticles: ' + items.length +
'\\nIdentities added: ' + added +
'\\nDump rows deleted: ' + deleted +
(titles.length ? '\\n\\n' + titles.map((t) => '- ' + t).join('\\n') : ''),
},
}];
`,
    },
    output: [{ telegram_text: 'Dict Grower done.', added_total: 1, dump_deleted: 1 }],
  },
});

const telegramSummary = node({
  type: 'n8n-nodes-base.telegram',
  version: 1.2,
  config: {
    name: 'Telegram Summary',
    parameters: {
      resource: 'message',
      operation: 'sendMessage',
      chatId: CHAT_ID,
      text: expr('{{ $json.telegram_text }}'),
      additionalFields: {},
    },
    credentials: { telegramApi: newCredential('Telegram HITL') },
    output: [{ ok: true }],
  },
});

const dayClockNote = sticky(
  '## Dict Grower\n06:30 Istanbul. Scan ALL WeeklyDump (Selected first). Persist host script. DELETE dump after audit. Create untouched. Phase1 brand/logo/key_art + Phase2 portrait.',
  undefined,
  { color: 5, width: 400, height: 200 },
);

export default workflow('dict-grower', 'Dict Grower')
  .add(dayClockNote)
  .add(manualTrigger)
  .to(loadSelected)
  .add(scheduleTrigger)
  .to(loadSelected)
  .add(webhookTrigger)
  .to(loadSelected)
  .add(loadSelected)
  .to(
    ifHasArticles
      .onTrue(emptyTelegram)
      .onFalse(
        articleLoop
          .onEachBatch(
            extractIdentities.to(
              growArticle.to(
                ifNeedsPersist
                  .onTrue(
                    buildPersistCmd
                      .to(persistSsh)
                      .to(parsePersist)
                      .to(prepareDelete)
                      .to(deleteDump)
                      .to(nextBatch(articleLoop))
                  )
                  .onFalse(
                    prepareDelete
                      .to(deleteDump)
                      .to(nextBatch(articleLoop))
                  )
              )
            )
          )
          .onDone(summarizeRun.to(telegramSummary))
      )
  );
