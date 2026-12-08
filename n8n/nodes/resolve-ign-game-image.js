'use strict';

/**
 * IGN game-page image resolve (slug + DuckDuckGo site search fallback).
 * n8n Code node: only helpers.httpRequest (no Node http/https require — sandbox bans them).
 * CLI copy lives in n8n/scripts/resolve-ign-game-image.js with lazy http for local smoke.
 *
 * Hosts allowed for images: assets-prd.ignimgs.com, assets.ignimgs.com, media.ign.com
 */

const UA = 'GoodNewsContentAgent/1.0 (https://github.com/goodnews-n8n; identity-image-resolver)';
const IGN_IMG_HOST = /^(?:assets(?:-prd)?\.ignimgs\.com|media\.ign\.com)$/i;

function foldMatchKey(s) {
  return String(s || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function significantTokens(s) {
  const stop = new Set([
    'the', 'a', 'an', 'of', 'and', 'or', 'for', 'to', 'in', 'on', 'at', 'by',
    'game', 'games', 'logo', 'cover', 'art', 'key', 'edition', 'remastered',
    'ign', 'review', 'wiki', 'franchise',
  ]);
  return foldMatchKey(s)
    .split(/\s+/)
    .filter((t) => t.length >= 3 && !stop.has(t));
}

function titleSoftMatch(query, title) {
  const qToks = significantTokens(query);
  const t = foldMatchKey(title);
  if (!qToks.length || !t) return false;
  let hits = 0;
  for (const tok of qToks) {
    if (t.includes(tok)) hits += 1;
  }
  if (qToks.length === 1) return hits >= 1;
  return hits >= Math.ceil(qToks.length * 0.6);
}

function slugify(s) {
  return foldMatchKey(s)
    .replace(/\s+/g, '-')
    .replace(/[^a-z0-9-]+/g, '')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 80);
}

function slugCandidates(query) {
  const base = slugify(query);
  if (!base) return [];
  const out = [base];
  const noYear = base.replace(/-\d{4}$/, '');
  if (noYear && noYear !== base) out.push(noYear);
  const stripped = base
    .replace(/-(deluxe|gold|ultimate|standard|definitive|complete|goty|remaster|remastered|edition)+$/g, '');
  if (stripped && stripped !== base) out.push(stripped);
  return [...new Set(out)];
}

function extFromUrl(url) {
  const u = String(url || '').split('?')[0].toLowerCase();
  if (/\.jpe?g$/i.test(u)) return 'jpg';
  if (/\.webp$/i.test(u)) return 'webp';
  if (/\.gif$/i.test(u)) return 'gif';
  if (/\.png$/i.test(u)) return 'png';
  return 'jpg';
}

function isAllowedIgnImage(url) {
  try {
    const u = new URL(String(url || ''));
    if (u.protocol !== 'https:') return false;
    if (!IGN_IMG_HOST.test(u.hostname)) return false;
    const path = u.pathname.toLowerCase();
    if (/favicon|sprite|icon|logo-ign|avatar|emoji|badge-sm/i.test(path)) return false;
    return true;
  } catch {
    return false;
  }
}

function extractOgImage(html) {
  const body = String(html || '');
  const patterns = [
    /property=["']og:image["'][^>]*content=["']([^"']+)["']/i,
    /content=["']([^"']+)["'][^>]*property=["']og:image["']/i,
    /property=["']og:image:url["'][^>]*content=["']([^"']+)["']/i,
    /"image"\s*:\s*"(https:[^"]+ignimgs[^"]+)"/i,
    /"image"\s*:\s*\[\s*"(https:[^"]+ignimgs[^"]+)"/i,
  ];
  for (const re of patterns) {
    const m = body.match(re);
    if (m && m[1] && isAllowedIgnImage(m[1])) return m[1].replace(/&amp;/g, '&');
  }
  // Largest ignimgs URL in page as weak fallback.
  const all = [...body.matchAll(/https:\/\/(?:assets(?:-prd)?\.ignimgs\.com|media\.ign\.com)\/[^"'\\\s>]+/gi)]
    .map((m) => m[0].replace(/&amp;/g, '&'))
    .filter(isAllowedIgnImage);
  if (!all.length) return '';
  all.sort((a, b) => b.length - a.length);
  return all[0];
}

function extractTitle(html) {
  const m = String(html || '').match(/<title[^>]*>([^<]+)/i);
  return String(m && m[1] || '').replace(/\s+/g, ' ').trim();
}

function cookEligible(j) {
  const cat = String(j.category_id || j.categoryId || '').toLowerCase();
  const vtype = String(j.visual_type || '').toLowerCase();
  if (cat !== 'goodnews_gamenews') return false;
  return vtype === 'brand' || vtype === 'logo' || vtype === 'product';
}

function growerEligible(category, role) {
  const cat = String(category || '').toLowerCase();
  const r = String(role || '').toLowerCase();
  if (cat !== 'game') return false;
  return ['brand', 'logo', 'product_logo', 'key_art'].includes(r);
}

function emptyIgn(extra = {}) {
  return {
    ign_hit: false,
    ign_image_url: '',
    ign_page_url: '',
    ign_ext: 'jpg',
    ign_query: '',
    ign_miss_reason: '',
    ...extra,
  };
}

function httpGet(url, httpRequest) {
  if (typeof httpRequest !== 'function') {
    return Promise.reject(new Error('httpRequest helper required in n8n Code node'));
  }
  return httpRequest({
    method: 'GET',
    url,
    headers: { 'User-Agent': UA, Accept: 'text/html,application/xhtml+xml' },
    returnFullResponse: true,
    ignoreHttpStatusErrors: true,
    timeout: 20000,
  }).then((res) => {
    const status = Number(res.statusCode || res.status || 0);
    let body = res.body;
    if (Buffer.isBuffer(body)) body = body.toString('utf8');
    else if (body && typeof body === 'object') body = JSON.stringify(body);
    else body = String(body || '');
    return { status, body, headers: res.headers || {} };
  });
}

async function fetchGamePage(slug, httpRequest) {
  const pageUrl = `https://www.ign.com/games/${slug}`;
  const res = await httpGet(pageUrl, httpRequest);
  if (res.status >= 300 && res.status < 400 && res.headers.location) {
    const loc = String(res.headers.location);
    const abs = loc.startsWith('http') ? loc : `https://www.ign.com${loc}`;
    if (/\/games\//i.test(abs) && !/\/franchise\//i.test(abs)) {
      return fetchGamePage(abs.replace(/^https?:\/\/www\.ign\.com\/games\//i, '').split(/[?#]/)[0], httpRequest);
    }
  }
  if (res.status !== 200) return null;
  const title = extractTitle(res.body);
  if (/error 404|not found/i.test(title)) return null;
  const image = extractOgImage(res.body);
  if (!image) return null;
  return { pageUrl, title, image };
}

async function searchViaDdg(query, httpRequest) {
  const q = encodeURIComponent(`site:ign.com/games ${query}`);
  const url = `https://html.duckduckgo.com/html/?q=${q}`;
  const res = await httpGet(url, httpRequest);
  if (res.status !== 200) return [];
  const raw = [
    ...res.body.matchAll(/uddg=([^&"]+)/g),
    ...res.body.matchAll(/href=["'](https?:\/\/www\.ign\.com\/games\/[^"'?#]+)/gi),
  ]
    .map((m) => {
      try {
        return decodeURIComponent(m[1]);
      } catch {
        return m[1];
      }
    })
    .map((u) => u.replace(/&amp;/g, '&'));
  const slugs = [];
  for (const u of raw) {
    const m = String(u).match(/ign\.com\/games\/(?!franchise\/|platform\/|producer\/|genre\/)([a-z0-9-]+)/i);
    if (!m) continue;
    const slug = m[1].toLowerCase();
    if (!slugs.includes(slug)) slugs.push(slug);
    if (slugs.length >= 6) break;
  }
  return slugs;
}

function pickQueries(j) {
  const junk = new Set(['other', 'news', 'image', 'photo', 'logo', 'product', 'game', 'none', 'n/a']);
  const raw = [
    j.entity_term,
    j.search_keyword,
    j.wiki_query,
    j.name,
    ...(Array.isArray(j.queries) ? j.queries : []),
    j.brief,
    j.generic_term,
  ]
    .map((x) => String(x || '').trim())
    .filter((t) => t.length >= 2 && !junk.has(t.toLowerCase()));
  return [...new Set(raw)].slice(0, 5);
}

async function resolveIgnGameImage(j, httpRequest) {
  const queries = pickQueries(j);
  if (!queries.length) return emptyIgn({ ign_miss_reason: 'no_query' });

  const tried = new Set();
  for (const query of queries) {
    for (const slug of slugCandidates(query)) {
      if (tried.has(slug)) continue;
      tried.add(slug);
      try {
        const page = await fetchGamePage(slug, httpRequest);
        if (!page) continue;
        if (!titleSoftMatch(query, page.title)) continue;
        return {
          ign_hit: true,
          ign_image_url: page.image,
          ign_page_url: page.pageUrl,
          ign_ext: extFromUrl(page.image),
          ign_query: query,
          ign_miss_reason: '',
          source: 'ign',
        };
      } catch (e) {
        /* try next */
      }
    }
  }

  // DDG site search once with best query.
  const primary = queries[0];
  try {
    const slugs = await searchViaDdg(primary, httpRequest);
    for (const slug of slugs) {
      if (tried.has(slug)) continue;
      tried.add(slug);
      try {
        const page = await fetchGamePage(slug, httpRequest);
        if (!page) continue;
        if (!titleSoftMatch(primary, page.title) && !queries.some((q) => titleSoftMatch(q, page.title))) {
          continue;
        }
        return {
          ign_hit: true,
          ign_image_url: page.image,
          ign_page_url: page.pageUrl,
          ign_ext: extFromUrl(page.image),
          ign_query: primary,
          ign_miss_reason: '',
          source: 'ign',
        };
      } catch (e) {
        /* next */
      }
    }
  } catch (e) {
    return emptyIgn({ ign_query: primary, ign_miss_reason: `ddg_fail:${e.message || e}` });
  }

  return emptyIgn({
    ign_query: primary,
    ign_miss_reason: `no_ign_page:${[...tried].slice(0, 4).join('|')}`,
  });
}

async function runIgnNode() {
  const j = { ...$input.first().json };
  let category_id = String(j.category_id || '');
  try {
    if (!category_id) {
      category_id = String($('Resolve Category').first().json.category_id || '');
    }
  } catch (e) {}
  const item = { ...j, category_id };

  const outBase = {
    ...item,
    ...emptyIgn(),
  };

  if (item.wiki_hit && item.wiki_image_url) {
    return [{ json: outBase }];
  }
  if (!cookEligible(item)) {
    outBase.ign_miss_reason = 'not_eligible';
    return [{ json: outBase }];
  }

  const httpRequest = this.helpers.httpRequest.bind(this);
  const hit = await resolveIgnGameImage(item, httpRequest);
  return [{ json: { ...item, ...hit } }];
}

module.exports = {
  UA,
  IGN_IMG_HOST,
  foldMatchKey,
  significantTokens,
  titleSoftMatch,
  slugify,
  slugCandidates,
  extFromUrl,
  isAllowedIgnImage,
  extractOgImage,
  extractTitle,
  cookEligible,
  growerEligible,
  emptyIgn,
  httpGet,
  fetchGamePage,
  searchViaDdg,
  pickQueries,
  resolveIgnGameImage,
  runIgnNode,
};

