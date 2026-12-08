'use strict';

// Commons SVG raster thumbs: many files 400 on 800px now; 500/330 still served.
const THUMB_WIDTH = 500;
const UA = 'GoodNewsContentAgent/1.0 (https://github.com/goodnews-n8n; identity-image-resolver)';

function isPlaceVisual(vtype) {
  const t = String(vtype || '');
  return t === 'map' || t === 'landmark';
}

function wikiShouldSearch(vtype, identityRequired, preferredSource) {
  if (identityRequired) return true;
  if (isPlaceVisual(vtype)) return true;
  return String(preferredSource || '') === 'wikimedia';
}

function foldMatchKey(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/ø/g, 'o')
    .replace(/æ/g, 'ae')
    .replace(/å/g, 'a')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function softTokenMatch(token, hay) {
  const tok = String(token || '').toLowerCase();
  const h = String(hay || '').toLowerCase();
  if (!tok || !h) return false;
  if (h.includes(tok)) return true;
  if (tok.length < 5) return false;
  for (const w of h.split(/[^a-z0-9]+/)) {
    if (!w || w.length < 4) continue;
    if (tok === w) return true;
    // ASR near-miss (Hilal/Hillel): shared prefix + small length drift, or edit≤2.
    if (tok.slice(0, 3) === w.slice(0, 3) && Math.abs(tok.length - w.length) <= 2) return true;
    if (levenshtein(tok, w) <= 2) return true;
  }
  return false;
}

// Initials of an expanded official name: "National Highway Traffic Safety Administration" → nhtsa.
// Keep content words (including "national"); only drop pure grammar particles.
function titleInitialism(title) {
  const particle = new Set(['of', 'the', 'and', 'for', 'a', 'an', 'in', 'on', 'to', 'de', 'la', 'le', 'el', 'da', 'do', 'du', 'van', 'von']);
  const noise = new Set([
    'file', 'logo', 'crest', 'wordmark', 'emblem', 'seal', 'badge', 'svg', 'png', 'jpg', 'jpeg', 'webp',
  ]);
  let raw = String(title || '').replace(/^File:/i, ' ');
  return foldMatchKey(raw)
    .split(/\s+/)
    .filter((t) => t && !particle.has(t) && !noise.has(t))
    .map((t) => t[0])
    .join('');
}

function acronymMatchesExpandedTitle(query, pageTitle) {
  const q = foldMatchKey(query).replace(/\s+/g, '');
  // Agency/org acronyms only (NHTSA, NASA, FIFA). Skip long ordinary words.
  if (!/^[a-z]{3,8}$/.test(q)) return false;
  if (!/^[a-z]+$/i.test(String(query || '').trim())) return false;
  const initials = titleInitialism(pageTitle);
  if (!initials || initials.length < 3) return false;
  if (initials === q) return true;
  // Allow minor article drift: "US NHTSA" pages vs query NHTSA.
  if (initials.endsWith(q) && initials.length - q.length <= 2) return true;
  if (q.endsWith(initials) && q.length - initials.length <= 1) return true;
  return false;
}

// Bare acronyms collide (CWA = Communications Workers of America AND Crime Writers'
// Association). Prefer the expansion that shares content words with sibling queries.
function acronymContextBoost(title, contextBlob) {
  const ctx = foldMatchKey(contextBlob);
  if (!ctx) return 0;
  const stop = new Set([
    'the', 'and', 'of', 'for', 'a', 'an', 'in', 'on', 'to', 'logo', 'crest', 'union',
    'association', 'workers', 'writers', // workers/writers alone too weak; need stem family
  ]);
  // Strong disambiguators for labor vs literary CWA collision (u4n3idw1).
  let boost = 0;
  const t = foldMatchKey(title);
  const ctxFold = foldMatchKey(contextBlob);
  if (/\bcommunications?\b/.test(ctx) && /\bcommunications?\b/.test(t)) boost += 6;
  // Bare CWA: prefer labor Communications Workers over Crime Writers and over the
  // singular misspelling "Communication Workers…".
  if (/\bcwa\b/.test(ctxFold)) {
    if (/\bcommunications\b/.test(t) && /\bworkers\b/.test(t)) boost += 5;
    if (/\bcommunication\b/.test(t) && !/\bcommunications\b/.test(t)) boost -= 3;
  }
  if (/\b(crime|writers?|author|literary|novel)\b/.test(t) && !/\b(crime|writers?|author)\b/.test(ctx)) {
    boost -= 8;
  }
  if (/\b(labor|labour|bargain|collective|cwa)\b/.test(ctx) && /\bworkers\b/.test(t)) boost += 3;
  const titleToks = t.split(/\s+/).filter((w) => w.length >= 5 && !stop.has(w));
  boost += titleToks.filter((w) => ctx.includes(w)).length * 2;
  return boost;
}

function levenshtein(a, b) {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  if (Math.abs(a.length - b.length) > 2) return 99;
  const prev = new Array(b.length + 1);
  const cur = new Array(b.length + 1);
  for (let j = 0; j <= b.length; j++) prev[j] = j;
  for (let i = 1; i <= a.length; i++) {
    cur[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      cur[j] = Math.min(cur[j - 1] + 1, prev[j] + 1, prev[j - 1] + cost);
    }
    for (let j = 0; j <= b.length; j++) prev[j] = cur[j];
  }
  return prev[b.length];
}

function queryMatchParts(query, pageTitle, opts) {
  const q = foldMatchKey(query);
  const p = foldMatchKey(pageTitle);
  if (!q || !p) return { ok: false, score: 0 };
  // NHTSA ↔ National Highway Traffic Safety Administration (REST redirect / Commons file).
  if (acronymMatchesExpandedTitle(query, pageTitle)) {
    return { ok: true, score: 8 };
  }
  const stop = new Set([
    'footballer', 'player', 'team', 'national', 'world', 'cup', 'the', 'and', 'for',
    'from', 'northern', 'southern', 'eastern', 'western',
    'driver', 'racer', 'racing', 'coach', 'manager', 'podium', 'athlete',
    'logo', 'crest', 'wordmark', 'emblem',
    // Sport-role filler — alone these must not bind FIFA / Play-action pass.
    'action', 'match', 'game', 'play', 'pass', 'sport', 'sports',
    // Org descriptors — must not force 2-token match away from the real page
    // ("Al Hilal" football club must still bind Al Hilal SFC, not only "… Club").
    'football', 'soccer', 'club', 'fc', 'sc', 'sfc', 'afc', 'cfc', 'association',
  ]);
  const generic = new Set([
    'spaceport', 'airport', 'stadium', 'campus', 'building', 'headquarters', 'city',
    'museum', 'park', 'site', 'base', 'centre', 'center', 'facility', 'norway',
    // Geo fillers — "PIF Saudi Arabia" must not bind "Saudi Arabia Railways".
    'saudi', 'arabia', 'united', 'states', 'america', 'kingdom', 'republic',
    'emirates', 'qatar', 'china', 'japan', 'france', 'germany', 'england',
    'britain', 'uk', 'usa', 'europe', 'asia', 'africa',
  ]);
  const tokens = q.split(/\s+/).filter((t) => {
    if (stop.has(t)) return false;
    // OS version codes (10, 11, 2004, 2019) are length 2–4 — must not drop them.
    // Else "Windows 11 desktop" keeps only windows+desktop and binds Desktop Window
    // Manager while rejecting Windows 11 (9fgyb2gu).
    if (/^\d{1,4}$/.test(t)) return true;
    return t.length >= 3;
  });
  // Stop-only / tiny-token queries: "football player" must not bind every page,
  // but short brands ("Z AI" ↔ "Z.ai" / Commons File:Z.ai (company logo).svg)
  // still need an exact/compact bind.
  if (!tokens.length) {
    const qCompact = q.replace(/\s+/g, '');
    const pCore = p
      .replace(/^(file)\s+/i, '')
      .replace(/\b(svg|png|jpe?g|webp|gif|logo|wordmark|crest|emblem|badge|company|icon)\b/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    const pCompact = p.replace(/\s+/g, '');
    const pCoreCompact = pCore.replace(/\s+/g, '');
    if (
      qCompact.length >= 2
      && (
        p === q
        || p.startsWith(`${q} `)
        || pCore === q
        || pCore.startsWith(`${q} `)
        || pCompact === qCompact
        || pCompact.startsWith(qCompact)
        || pCoreCompact === qCompact
        || pCoreCompact.startsWith(qCompact)
      )
    ) {
      return { ok: true, score: (p === q || pCore === q || pCompact === qCompact || pCoreCompact === qCompact) ? 8 : 5 };
    }
    return { ok: false, score: 0 };
  }
  let distinctive = tokens.filter((t) => !generic.has(t));
  if (!distinctive.length) {
    // Geo-only queries ("Saudi Arabia") still need place binding.
    // Commons logo search stays strict: country-only must not bind a crest.
    if (opts && opts.strictDistinctive) return { ok: false, score: 0 };
    distinctive = tokens;
  }
  let score = distinctive.filter((t) => softTokenMatch(t, p)).length;
  // Commons logo search: every distinctive token must hit (no country-only binds).
  // Short acronym + geo ("Saudi PIF") must keep geo required — else "Pif" comic binds.
  if (opts && opts.strictDistinctive) {
    const hasShortAcronym = distinctive.some((t) => t.length <= 4);
    const required = hasShortAcronym
      ? tokens.filter((t) => !stop.has(t))
      : distinctive;
    const hitCount = required.filter((t) => softTokenMatch(t, p)).length;
    if (hitCount < required.length) return { ok: false, score: hitCount };
    score = hitCount;
  } else {
    const need = distinctive.length >= 2 ? 2 : 1;
    if (score < need) return { ok: false, score };
  }
  // Prefer pages whose title is the query (or query + qualifier), not a weak
  // same-token cousin.
  if (p === q || p.startsWith(`${q} `)) score += 3;
  return { ok: true, score };
}

function queryMatchesPage(query, pageTitle) {
  return queryMatchParts(query, pageTitle).ok;
}

function titleSpecificityRank(title) {
  const t = String(title || '');
  let rank = 0;
  if (!/\(/.test(t)) rank += 2; // bare club page over "Name (City)"
  if (!/\b(season|list of)\b/i.test(t)) rank += 1;
  // Crest/emblem/seal pages beat vague country disambiguation ("China National").
  if (/\b(emblem|crest|seal|coat of arms|logo|wordmark)\b/i.test(t)) rank += 3;
  // Party / ideology emblems are a social-platform ban risk when used for "China".
  if (isPoliticalIdeologyIdentity(t, '')) rank -= 8;
  if (/\b(sanctions|demographics|football team|basketball team|highways)\b/i.test(t)) rank -= 2;
  // Shorter primary titles win ties (SFC over long cousin names).
  rank += Math.max(0, 40 - t.length) / 40;
  return rank;
}

// Hammer-and-sickle / party emblems (e.g. CCP Danghui) must not stand in for a
// country or "Chinese government" beat — platforms treat them as political symbols.
function isAcronymFalseFriendPage(query, pageTitle, contextQueries) {
  const ctx = [query, ...(Array.isArray(contextQueries) ? contextQueries : [])]
    .join(' ')
    .toLowerCase();
  const t = String(pageTitle || '').toLowerCase();
  // CWA: Crime Writers' Association must not win a labor/union Communications query.
  if (/\bcrime\s+writers?'?\s+association\b/.test(t)) {
    if (/\b(union|communications?|bargain|labor|labour|workers?\s+of\s+america)\b/.test(ctx)) {
      return true;
    }
    if (/\bcwa\b/.test(ctx) && !/\b(crime|writer|author|novel|literary)\b/.test(ctx)) {
      return true;
    }
  }
  return false;
}

function queryRequestsPoliticalIdeology(query) {
  return /\b(communist|communism|marxist|marxism|bolshevik|ccp|cpc|danghui|hammer and sickle|sickle and hammer|nazi|swastika|fasces|kuomintang|kmt|political party)\b/i.test(
    String(query || ''),
  );
}

function isPoliticalIdeologyIdentity(title, url) {
  const blob = `${String(title || '')} ${String(url || '')}`.toLowerCase();
  if (!blob.trim()) return false;
  return /communist\s+party|chinese\s+communist|communism\b|danghui|hammer[_\s-]?and[_\s-]?sickle|sickle[_\s-]?and[_\s-]?hammer|marxist|marxism|party\s+emblem|emblem\s+of\s+the\s+.+party|flag\s+of\s+the\s+.+party|nazi\b|swastika|fasces\b|kuomintang/.test(
    blob,
  );
}

// "Chromium browser" must not bind the chemical-element article (crystal cube photo).
function queryWantsChromiumBrowser(query) {
  const q = String(query || '');
  return /\bchromium\b/i.test(q) && /\b(browser|chrome|logo|webkit|blink|electron|chromium os)\b/i.test(q);
}

function isChromiumChemicalElementHit(query, title, url) {
  if (!queryWantsChromiumBrowser(query) && !/^chromium$/i.test(String(query || '').trim())) {
    // Even bare "Chromium" logo/product queries should avoid the element page when
    // visual type is brand/logo/product — handled by caller passing browserish query.
    if (!/\bchromium\b/i.test(String(query || ''))) return false;
  }
  if (!/\bchromium\b/i.test(String(query || ''))) return false;
  const t = String(title || '').trim();
  const u = String(url || '');
  const blob = `${t} ${u}`.toLowerCase();
  if (/\(web browser\)|chromiumos|chromium os|google chrome|blink engine/i.test(blob)) return false;
  if (/^chromium$/i.test(t)) return true;
  if (/chromium_crystals|1cm3_cube|periodic|chemical element|atomic number|chromium\(iii\)|chromium metal/i.test(blob)) {
    return true;
  }
  return false;
}

function pickSearchHit(searchRows, query, opts) {
  const rows = Array.isArray(searchRows) ? searchRows : [];
  const allowIdeology = queryRequestsPoliticalIdeology(query);
  const contextBlob = [
    query,
    ...(Array.isArray(opts && opts.contextQueries) ? opts.contextQueries : []),
  ].join(' ');
  let best = '';
  let bestScore = 0;
  let bestRank = -1;
  for (const row of rows) {
    const title = String(row && row.title ? row.title : '').trim();
    if (!title) continue;
    if (/\(disambiguation\)$/i.test(title)) continue;
    if (!allowIdeology && isPoliticalIdeologyIdentity(title, '')) continue;
    if (isChromiumChemicalElementHit(query, title, '')) continue;
    if (isAcronymFalseFriendPage(query, title, opts && opts.contextQueries)) continue;
    if (opts && opts.portraitOnly && !looksLikePersonSearchTitle(title)) continue;
    const parts = queryMatchParts(query, title);
    if (!parts.ok) continue;
    let score = parts.score;
    if (acronymMatchesExpandedTitle(query, title)) {
      score += acronymContextBoost(title, contextBlob);
    }
    // Query asked for emblem/seal — prefer titles that still say so after cleanQuery.
    if (
      /\b(emblem|seal|crest|coat of arms)\b/i.test(query)
      && /\b(emblem|seal|crest|coat of arms)\b/i.test(title)
    ) {
      score += 4;
    }
    // National / state emblem beats party emblem cousins ("China national emblem").
    if (
      /\b(national|state)\s+emblem\b/i.test(query)
      && /\b(national|state)\s+emblem\b/i.test(title)
    ) {
      score += 5;
    }
    // Prefer Chromium (web browser) over bare Chromium (element).
    if (queryWantsChromiumBrowser(query) && /\(web browser\)/i.test(title)) {
      score += 6;
    }
    const rank = titleSpecificityRank(title);
    if (
      score > bestScore
      || (score === bestScore && rank > bestRank)
    ) {
      bestScore = score;
      bestRank = rank;
      best = title;
    }
  }
  // Sport-role portrait queries are stop-only after token filter — pick first person-like hit.
  if (!best && opts && opts.portraitSoft) {
    for (const row of rows) {
      const title = String(row && row.title ? row.title : '').trim();
      if (looksLikePersonSearchTitle(title)) return title;
    }
  }
  return best;
}

const SPORT_NOUNS = new Set([
  'football', 'soccer', 'cricket', 'rugby', 'hockey', 'tennis', 'golf', 'athletics',
  'basketball', 'baseball', 'volleyball', 'handball', 'netball', 'badminton',
  'cycling', 'boxing', 'mma', 'wrestling', 'swimming', 'formula', 'motorsport',
]);

const SPORT_ROLE_FILLER = new Set([
  'player', 'players', 'footballer', 'footballers', 'athlete', 'athletes',
  'action', 'match', 'game', 'team', 'teams', 'sport', 'sports',
]);

function isBareSportishQuery(s) {
  const toks = foldMatchKey(s).split(/\s+/).filter(Boolean);
  if (!toks.length) return true;
  return toks.every((t) => SPORT_NOUNS.has(t) || SPORT_ROLE_FILLER.has(t));
}

function cleanQuery(s) {
  const original = String(s || '').trim();
  // Keep phrases where emblem/arms IS the identity ("national emblem of China"),
  // then strip leftover visual meta (logo/crest alone).
  const kept = [];
  let t = original.replace(
    /\b((?:national|state|government|royal|imperial|official)\s+emblem|coat\s+of\s+arms)\b/gi,
    (m) => {
      kept.push(m);
      return ` __KEEP${kept.length - 1}__ `;
    },
  );
  t = t
    .replace(/\b(logo|crest|wordmark|badge|emblem|portrait|photo|image|official|picture|desktop|screen|screenshot|wallpaper|release|version history)\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  for (let i = 0; i < kept.length; i++) {
    t = t.replace(`__KEEP${i}__`, kept[i]);
  }
  t = t.replace(/\s+/g, ' ').trim();
  // Role words strip only when a real identity remains (Kimi Antonelli driver → Kimi Antonelli).
  // Keep "football player" — stripping to bare "football" binds FIFA / US football plays.
  const roleStrip = /\b(driver|racer|racing|footballer|player|bowler|batter|batsman|coach|manager|podium|athlete)\b/gi;
  const afterRole = t.replace(roleStrip, ' ').replace(/\s+/g, ' ').trim();
  if (afterRole && !isBareSportishQuery(afterRole)) {
    t = afterRole;
  }
  // Sentence scraps: keep the best multi-word Capitalized identity phrase.
  if (/[.!?;:]/.test(t) || t.split(/\s+/).length > 6) {
    const parts = t.split(/[.!?;:]+/).map((p) => p.trim()).filter(Boolean);
    let best = '';
    for (const part of parts) {
      const words = part.split(/\s+/).filter(Boolean);
      // Prefer spans of 2–4 capitalized / name-like tokens.
      for (let i = 0; i < words.length; i++) {
        for (let n = Math.min(4, words.length - i); n >= 2; n--) {
          const slice = words.slice(i, i + n);
          if (!slice.every((w) => /^[A-Z][A-Za-z'-]*$/.test(w))) continue;
          const joined = slice.join(' ');
          if (joined.length > best.length) best = joined;
        }
      }
    }
    if (best) t = best;
    else if (parts[0]) t = parts[0].replace(/\s+/g, ' ').trim();
  }
  return t;
}

// Script cues only — never ban bare "football". NFL story stays American; Ballon d'Or → soccer.
function footballSenseFromScript(scriptBlob) {
  const s = String(scriptBlob || '').toLowerCase();
  const american = /\b(nfl|super\s*bowl|touchdown|quarterback|gridiron|ncaa\s+football|american\s+football)\b/.test(s);
  const soccer = /\b(ballon\s*d['’]?or|france\s+football|premier\s+league|la\s*liga|serie\s*a|bundesliga|champions\s+league|uefa|fifa\s+world\s+cup|association\s+football|footballer|goalkeeper|striker|midfielder|stanley\s+matthews)\b/.test(s)
    || /\bworld\s+cup\b/.test(s);
  if (american && !soccer) return 'american';
  if (soccer && !american) return 'soccer';
  return 'unknown';
}

function rewriteSportQuery(query, sense) {
  const q = String(query || '').trim();
  if (!q || !/\bfootball\b/i.test(q)) return q;
  if (/\b(soccer|association\s+football|american\s+football|nfl)\b/i.test(q)) return q;
  if (sense === 'soccer') {
    return q.replace(/\bfootball\b/gi, 'soccer');
  }
  if (sense === 'american') {
    return q.replace(/\bfootball\b/gi, 'American football');
  }
  return q;
}

function placeScriptPhraseFits(phrase, placeAnchor) {
  const placeStop = new Set([
    'the', 'and', 'for', 'from', 'with', 'first', 'historic', 'exterior', 'theatre',
    'theater', 'stage', 'building', 'venue', 'other', 'image', 'photo',
  ]);
  const placeToks = foldMatchKey(placeAnchor)
    .split(/\s+/)
    .filter((t) => t.length >= 3 && !placeStop.has(t));
  if (!placeToks.length) return false;
  const p = foldMatchKey(phrase);
  if (!p) return false;
  // At least one place token must appear in the script phrase.
  return placeToks.some((t) => softTokenMatch(t, p) || p.includes(t));
}

// Portrait beats need a person page, not FIFA HQ / a named football play / "Size".
function portraitPageAcceptable(summary, pageTitle) {
  const title = String(pageTitle || (summary && summary.title) || '').trim();
  const desc = String((summary && summary.description) || '');
  const extract = String((summary && summary.extract) || '').slice(0, 320);
  const blob = `${desc} ${extract}`.toLowerCase();
  const titleFold = foldMatchKey(title);

  if (!title) return false;
  if (/^(fifa|uefa|ioc|nfl|nba|mlb|nhl|ncaa)$/i.test(titleFold)) return false;
  if (/^(football|soccer|association football|american football)$/i.test(titleFold)) return false;
  // Abstract concept articles (Size, Color, Scale) — mute-test fail for portraits.
  if (ABSTRACT_CONCEPT_NOUNS.has(titleFold) || isAbstractConceptQuery(titleFold)) return false;
  if (/\b(play-action|play action|forward pass|touchdown pass)\b/i.test(title) && !/\b(born|player|footballer)\b/i.test(blob)) {
    return false;
  }
  if (/\b(governing body|sports organis?ation|international federation|headquarters of|home of fifa)\b/i.test(blob)) {
    return false;
  }
  if (
    /\b(federation|confederation|association|committee)\b/i.test(title)
    && !/\b(born|footballer|player|athlete|coach)\b/i.test(blob)
  ) {
    return false;
  }
  if (/\bis an? (american )?football play\b/i.test(blob) || /\bfootball play\b/i.test(desc.toLowerCase())) {
    return false;
  }
  if (/\b(is a (quantity|property|dimension|measure|concept|unit|scale)|measurement of)\b/i.test(blob)
    && !/\b(born|player|footballer|athlete)\b/i.test(blob)) {
    return false;
  }
  // Clear person signal.
  if (/\b(born \d{4}|footballer|soccer player|athlete|striker|midfielder|goalkeeper|is a .+ player)\b/i.test(blob)) {
    return true;
  }
  // Multi-word person-like title (First Last), not Cup/League/Stadium.
  if (
    /^[A-Z][A-Za-z'-]+(?:\s+[A-Z][A-Za-z'-]+){1,3}$/.test(title)
    && !/\b(Cup|League|Stadium|Association|Federation|Pass|Football|Soccer|Size|Color|Scale)\b/.test(title)
  ) {
    return true;
  }
  // Single-token titles without person signal are almost never portraits.
  if (!/\s/.test(title.trim()) && !/\b(born|footballer|player|athlete|singer|actor)\b/i.test(blob)) {
    return false;
  }
  // Unknown: allow only if not an obvious org/HQ title.
  if (/\b(headquarters|home of|federation|association)\b/i.test(title)) return false;
  return true;
}

function looksLikePersonSearchTitle(title) {
  const t = String(title || '').trim();
  if (!t || /\(disambiguation\)$/i.test(t)) return false;
  if (/^(List of|Association football|American football|Football|Soccer|FIFA|UEFA)\b/i.test(t)) return false;
  if (/\b(play-action|Play-action|forward pass)\b/i.test(t)) return false;
  return portraitPageAcceptable({ description: '', extract: '' }, t)
    || /^[A-Z][A-Za-z'-]+(?:\s+[A-Z][A-Za-z'-]+){1,3}/.test(t);
}

// National / club pages often need a suffix or sport-board reorder while SHOW is bare.
// "Al Hilal" -> "Al Hilal SFC"; "Ireland cricket" -> "Ireland cricket team" / "Cricket Ireland".
function clubTitleCandidates(query) {
  const q = String(query || '').trim();
  if (!q) return [];
  const out = [];
  const push = (t) => {
    const s = String(t || '').trim();
    if (s && !out.includes(s)) out.push(s);
  };
  // Browser product: bare "Chromium" is the chemical element on Wikipedia.
  if (/\bchromium\b/i.test(q) && /\b(browser|chrome|logo|webkit|blink|electron)\b/i.test(q)) {
    push('Chromium (web browser)');
    push('Chromium');
  }
  // CWA bare acronym collides with Crime Writers' Association (u4n3idw1).
  if (/\bcwa\b/i.test(q) || /^cwa\b/i.test(foldMatchKey(q))) {
    push('Communications Workers of America');
  }
  // "Communications Workers America" → official "… of America" page title.
  if (/\bworkers\b/i.test(q) && !/\bof\b/i.test(q)) {
    const m = q.match(/^(.+?\bworkers)\s+(.+)$/i);
    if (m) push(`${m[1]} of ${m[2]}`.replace(/\s+/g, ' ').trim());
  }
  const sportRe = /\b(cricket|rugby|football|soccer|hockey|tennis|golf|athletics|basketball|baseball|volleyball|handball|netball|badminton|cycling|boxing|mma|wrestling|swimming|formula|motorsport)\b/i;
  push(q);
  push(q.replace(/\s+/g, '-'));
  push(`${q} team`);

  // Women side often needs apostrophe: "Ireland women cricket" -> Ireland women's cricket team
  if (/\bwomen\b/i.test(q) && !/women'?s/i.test(q)) {
    const womenQ = q.replace(/\bwomen\b/i, "women's");
    push(womenQ);
    push(`${womenQ} team`);
  }

  const parts = q.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) {
    const last = parts[parts.length - 1];
    const head = parts.slice(0, -1).join(' ');
    if (sportRe.test(last)) {
      const sportTitle = last.charAt(0).toUpperCase() + last.slice(1).toLowerCase();
      push(`${sportTitle} ${head}`); // Ireland cricket -> Cricket Ireland
      push(`${head} ${last} team`);
      push(`${sportTitle} ${head} team`);
    }
  }

  // Football club suffixes only when query looks football-ish or has no sport word.
  // Never for government / national-emblem identity queries.
  const hasSport = sportRe.test(q);
  const footballish = /\b(football|soccer|fc|sfc|afc|cfc)\b/i.test(q);
  const govOrEmblem = /\b(government|ministry|parliament|congress|emblem|seal|coat of arms|national emblem)\b/i.test(q);
  if (!govOrEmblem && (!hasSport || footballish)) {
    if (!/\b(sfc|fc|sc|afc|cfc)\b/i.test(q)) {
      push(`${q} SFC`);
      push(`${q} FC`);
      push(`${q} SC`);
    }
  }
  return out;
}

// Portrait SHOW often has role/sport filler ("Issy Wong cricket"). Prefer bare person page.
function personTitleCandidates(query) {
  const q = String(query || '').trim();
  if (!q) return [];
  const sportRe = /\b(cricket|rugby|football|soccer|hockey|tennis|golf|athletics|basketball|baseball|volleyball|handball|netball|badminton|cycling|boxing|mma|wrestling|swimming|formula|motorsport|england|ireland|australia|india|wales|scotland)\b/gi;
  const stripped = q.replace(sportRe, ' ').replace(/\s+/g, ' ').trim();
  const out = [];
  const push = (t) => {
    const s = String(t || '').trim();
    if (s && s.split(/\s+/).length >= 2 && !out.includes(s)) out.push(s);
  };
  push(stripped);
  push(q);
  return out;
}

function needsQueryTitleMatch(vtype) {
  return vtype === 'portrait' || isPlaceVisual(vtype);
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

function isWikimediaFileHost(url) {
  return /^https:\/\/(upload|thumb)\.wikimedia\.org\//i.test(String(url || ''));
}

function toRasterThumbUrl(url, width) {
  const raw = String(url || '').trim();
  if (!raw || isRejectedFormat(raw)) return '';
  if (isRasterUrl(raw)) return raw;
  if (!isWikimediaFileHost(raw)) return '';
  if (!isRawVectorUrl(raw)) return '';

  if (raw.includes('/thumb/')) {
    let out = raw.replace(/\/(\d+)px-([^/?#]+)(?:\.svg)?(\?.*)?$/i, `/${width}px-$2.svg.png`);
    if (!/\.svg\.png/i.test(out)) {
      out = out.replace(/\/(\d+)px-([^/?#]+)(\?.*)?$/i, `/${width}px-$2.png`);
    }
    return out.split('#')[0];
  }

  const m = raw.match(/^https:\/\/upload\.wikimedia\.org\/wikipedia\/(commons|en)\/(.+?)(?:\?|#|$)/i);
  if (!m) return '';
  const wiki = m[1];
  const path = m[2];
  const file = path.split('/').pop() || '';
  return `https://upload.wikimedia.org/wikipedia/${wiki}/thumb/${path}/${width}px-${file}.png`;
}

function stripUrlJunk(url) {
  return String(url || '').trim().split('#')[0].split('?')[0];
}

function normalizeFetchUrl(url) {
  const raw = stripUrlJunk(url);
  if (!raw || isRejectedFormat(raw)) return '';
  if (isRasterUrl(raw)) return raw;
  return toRasterThumbUrl(raw, THUMB_WIDTH);
}

function isDisambiguationSummary(summary) {
  return String(summary && summary.type || '').toLowerCase() === 'disambiguation';
}

function extFromUrl(url) {
  const u = String(url || '').toLowerCase().split('#')[0].split('?')[0];
  if (/\.svg\.png$/.test(u) || /\.png$/.test(u)) return 'png';
  if (/\.jpe?g$/.test(u) || /\.jfif$/.test(u)) return 'jpg';
  if (/\.webp$/.test(u)) return 'webp';
  if (/\.avif$/.test(u)) return 'avif';
  if (/\.heic$/.test(u)) return 'heic';
  if (/\.heif$/.test(u)) return 'heif';
  if (/\.bmp$/.test(u)) return 'bmp';
  if (/\.svg$/.test(u)) return 'svg';
  return 'png';
}

function imageUrlCandidates(summary) {
  const thumb = String(summary && summary.thumbnail && summary.thumbnail.source || '').trim();
  const orig = String(summary && summary.originalimage && summary.originalimage.source || '').trim();
  const out = [];
  if (thumb) out.push(thumb);
  if (orig && orig !== thumb) out.push(orig);
  return out;
}

function pickValidatedImage(summary, vtype, pageTitle, query) {
  for (const raw of imageUrlCandidates(summary)) {
    const hit = validateImage(raw, vtype, pageTitle, query);
    if (hit) return hit;
  }
  return null;
}

function isBadgeOrLogoAsset(url, pageTitle) {
  const u = String(url || '').toLowerCase();
  const p = String(pageTitle || '').toLowerCase();
  if (/badge|crest|logo|wordmark|emblem|seal|fc_badge|_fc\.|_afc\.|_cfc\.|shield|escudo|coat.of.arms/.test(u)) return true;
  // Country / state flags are valid government-identity marks (hlizxl9n HITL on Flag of China).
  if (/\bflag[_\s-]?of\b|\bnational[_\s-]?flag\b|flag_of_/.test(`${u} ${p}`)) return true;
  if (/\b(f\.c\.|fc|afc|cfc|football club)\b/.test(p) && !/\b(player|footballer|born)\b/.test(p)) return true;
  if (/\b(national emblem|state emblem|coat of arms|government seal)\b/.test(p)) return true;
  return false;
}

// Wikipedia company pages often lead with campus/HQ aerials. Those are wrong for logo beats.
function isBuildingOrCampusAsset(url) {
  const u = String(url || '').toLowerCase();
  return /aerial|campus|headquarters|\bhq\b|building|skyline|facade|office.?park|west.?campus|east.?campus|tower|skyscraper|exterior|head.?office|newsroom|kafd|financial.?district|home.?of.?fifa|home_of_/.test(u);
}

// Event/crowd photos are not crests (LIV Adelaide patrons for "LIV Golf logo").
function isCrowdOrEventPhotoAsset(url, pageTitle) {
  const blob = `${String(url || '')} ${String(pageTitle || '')}`.toLowerCase();
  return /patron|crowd|spectator|audience|fans?(?:_|$)|gallery|selfie|collage|tribune|grandstand|fairway|spectators|people_at|fans_watch|tournament_day|gallery_day/.test(blob);
}

function fileNameFromUrl(url) {
  try {
    const path = String(url || '').split('?')[0];
    const leaf = decodeURIComponent(path.split('/').pop() || '');
    // thumb URLs end with 330px-Foo.svg.png — keep the meaningful middle.
    return leaf.replace(/^\d+px-/i, '');
  } catch (e) {
    return String(url || '');
  }
}

function p154FileNames(claimsJson) {
  return wikidataFileNames(claimsJson, 'P154');
}

function wikidataFileNames(claimsJson, prop) {
  const key = String(prop || 'P154');
  const stmts = Array.isArray(claimsJson && claimsJson.claims && claimsJson.claims[key])
    ? claimsJson.claims[key]
    : [];
  const preferred = [];
  const rest = [];
  for (const s of stmts) {
    if (!s || s.rank === 'deprecated') continue;
    const name = String(
      s.mainsnak && s.mainsnak.datavalue && s.mainsnak.datavalue.value || '',
    ).trim();
    if (!name) continue;
    if (s.rank === 'preferred') preferred.push(name);
    else rest.push(name);
  }
  return preferred.concat(rest);
}

function isLogoishFileTitle(title) {
  const t = String(title || '').toLowerCase();
  if (!/logo|wordmark|crest|emblem|seal|badge|coat.of.arms|flag[_\s-]?of|national[_\s-]?flag|flag_of_/.test(t)) {
    return false;
  }
  if (isBuildingOrCampusAsset(t)) return false;
  return true;
}

// Dict/wiki crest pins: svg/png wordmarks OK; bare .jpg "…logo.jpg" often a photo.
function looksLikeCrestFile(pathOrTitle) {
  const s = String(pathOrTitle || '').toLowerCase();
  if (!s) return false;
  if (isBuildingOrCampusAsset(s) || isCrowdOrEventPhotoAsset(s, '')) return false;
  if (/\.svg(\.|$)/i.test(s)) return true;
  if (/\.png$/i.test(s) && /logo|wordmark|crest|emblem|badge|seal/.test(s)) return true;
  // jpeg brand pins are frequently HQ/tower photos mislabeled as logo.
  if (/\.jpe?g$/i.test(s)) return false;
  return isLogoishFileTitle(s);
}

function isIncidentalRegionMapBlob(blob) {
  const s = String(blob || '').toLowerCase();
  if (!/\bmaps?\b/.test(s)) return false;
  if (/\b(spaceport|launch.?site|campus|headquarters|\bhq\b|building|factory|plant|stadium|airport|seaport|harbour|harbor|facility|route|border|range)\b/.test(s)) {
    return false;
  }
  return true;
}

function validateImage(thumbUrl, vtype, pageTitle, query) {
  const url = normalizeFetchUrl(thumbUrl);
  if (!url || !isWikimediaFileHost(url)) {
    return null;
  }
  // Reject party / ideology marks unless the spoken query names that ideology.
  if (
    isPoliticalIdeologyIdentity(pageTitle, url)
    && !queryRequestsPoliticalIdeology(query || pageTitle)
  ) {
    return null;
  }
  if (isChromiumChemicalElementHit(query || '', pageTitle, url)) {
    return null;
  }
  if (vtype === 'portrait' && isBadgeOrLogoAsset(url, pageTitle)) return null;
  if (vtype === 'portrait' && isBuildingOrCampusAsset(url)) return null;
  if ((vtype === 'brand' || vtype === 'logo') && isBuildingOrCampusAsset(url)) return null;
  if ((vtype === 'brand' || vtype === 'logo') && isCrowdOrEventPhotoAsset(url, pageTitle)) return null;
  // Brand/logo: require crest-ish file/title tokens. Bare Commons photos fail mute test.
  if (vtype === 'brand' || vtype === 'logo') {
    const leaf = fileNameFromUrl(url);
    if (
      !isBadgeOrLogoAsset(url, pageTitle)
      && !isLogoishFileTitle(leaf)
      && !isLogoishFileTitle(pageTitle)
    ) {
      return null;
    }
  }
  const isCommons = url.includes('/wikipedia/commons/');
  const isEnWiki = url.includes('/wikipedia/en/');
  // Brand/logo crests may live on en.wiki; product OS pages almost always do
  // (Windows Server 2019 desktop screenshot is en-local, not Commons — 2fvmibbu HITL).
  const isEnIdentity = isEnWiki && (
    vtype === 'brand' || vtype === 'logo' || vtype === 'product'
  );
  if (isCommons || isEnIdentity) {
    return { url, wiki_ext: extFromUrl(url) };
  }
  if (vtype === 'portrait' && isEnWiki) {
    return { url, wiki_ext: extFromUrl(url) };
  }
  return null;
}

function isGarbageWikiQuery(s) {
  const t = String(s || '').trim();
  if (!t) return true;
  if (t.length < 2) return true;
  if (/^(seg\d+|n\/?a|none|null|undefined|other|image|photo)$/i.test(t)) return true;
  // Bare abstracts ("size", "size portrait") bind concept pages (Wikipedia "Size" → megalodon chart).
  if (isAbstractConceptQuery(t)) return true;
  return false;
}

// Planner sometimes emits property nouns as SHOW/queries. Those are not wiki identities.
const ABSTRACT_CONCEPT_NOUNS = new Set([
  'size', 'sizes', 'scale', 'color', 'colour', 'weight', 'quality', 'strength', 'focus',
  'feature', 'features', 'display', 'screen', 'screens', 'portrait', 'landscape',
  'comparison', 'chart', 'diagram', 'concept', 'idea', 'thing', 'object', 'property',
  'attribute', 'dimension', 'dimensions', 'width', 'height', 'length', 'depth', 'volume',
  'mass', 'speed', 'power', 'performance', 'design', 'style', 'look', 'appearance',
  'shape', 'form', 'control', 'controls', 'closure', 'portability', 'construction',
]);

function isAbstractConceptQuery(s) {
  const toks = foldMatchKey(s).split(/\s+/).filter(Boolean);
  if (!toks.length) return true;
  const filler = new Set([
    'portrait', 'photo', 'image', 'picture', 'visual', 'view', 'shot', 'of', 'the', 'a', 'an',
  ]);
  const core = toks.filter((t) => !filler.has(t));
  if (!core.length) return true;
  return core.every((t) => ABSTRACT_CONCEPT_NOUNS.has(t));
}

async function runWikiNode() {
  const j = { ...$json };

  function loadScriptText() {
    try {
      const t = String($('Get Content Info').first().json.Text || '').replace(/\r/g, '').trim();
      if (t) return t;
    } catch (e) {}
    try {
      return String($('Select Random One').first().json.Text || '').replace(/\r/g, '').trim();
    } catch (e2) {}
    return '';
  }

  function loadAltTextKeywords() {
    const keys = ['Alt Text', 'Alt_Text', 'alt_text', 'altText'];
    for (const src of ['Get Content Info', 'Select Random One']) {
      try {
        const row = $(src).first().json || {};
        for (const k of keys) {
          const raw = String(row[k] || '').trim();
          if (!raw) continue;
          return raw
            .split(/[,;\n|]+/)
            .map((s) => s.trim())
            .filter((s) => s.length >= 2)
            .slice(0, 24);
        }
      } catch (e) {}
    }
    return [];
  }

  function altKeywordsMatchingShow(alts, showBlob) {
    const hay = foldMatchKey(showBlob);
    if (!hay || !alts.length) return [];
    const hits = [];
    for (const a of alts) {
      const t = foldMatchKey(a);
      if (!t) continue;
      if (hay.includes(t) || t.includes(hay)) {
        hits.push(a);
        continue;
      }
      const aToks = t.split(/\s+/).filter((x) => x.length >= 3);
      const hToks = hay.split(/\s+/).filter((x) => x.length >= 3);
      if (aToks.length && aToks.every((tok) => hay.includes(tok))) hits.push(a);
      else if (hToks.length && hToks.every((tok) => t.includes(tok))) hits.push(a);
    }
    return hits;
  }

  function loadScriptLinesWiki() {
    const script = loadScriptText();
    if (!script) return [];
    const byPara = script.split(/\n+/).map((s) => s.trim()).filter(Boolean);
    if (byPara.length > 1) return byPara;
    const bySent = script.match(/[^.!?]+[.!?]+/g);
    if (bySent && bySent.length > 1) {
      return bySent.map((s) => s.trim()).filter(Boolean);
    }
    return [script];
  }

  function scriptLineForBeatWiki(segmentIndex, total) {
    const lines = loadScriptLinesWiki();
    const n = Math.max(1, Number(total) || 1);
    const idx = Math.max(0, Number(segmentIndex) || 0);
    if (!lines.length) return '';
    if (lines.length === n) return lines[idx] || lines[lines.length - 1];
    if (lines.length > n) {
      const chunk = Math.ceil(lines.length / n);
      return lines.slice(idx * chunk, (idx + 1) * chunk).join(' ').trim();
    }
    const slot = Math.max(1, Math.ceil(lines.length / n));
    return lines.slice(idx * slot, (idx + 1) * slot).join(' ').trim() || lines[lines.length - 1];
  }

  function scriptWikiCandidates(item, opts) {
    const total = Math.max(
      1,
      Number(item._manual_total || $('Expand Visual Segments').all().length || 1),
    );
    const idx = Number(item.segment_index ?? 0);
    const line = scriptLineForBeatWiki(idx, total);
    const full = loadScriptText();
    const out = [];
    // Full line as a candidate is fine for ambient; for landmarks it lets an
    // unrelated Capitalized place from a wrong beat (or whole-script bleed) win.
    if (line && !(opts && opts.phrasesOnly)) out.push(line);
    const blob = (opts && opts.phrasesOnly) ? (line || '') : (line || full);
    const re = /\b([A-Z][a-zA-Z'.-]+(?:\s+[A-Z][a-zA-Z'.-]+)+)\b/g;
    let m;
    while ((m = re.exec(blob)) !== null) {
      const phrase = m[1].trim();
      if (phrase.length >= 4 && !isGarbageWikiQuery(phrase)) out.push(phrase);
    }
    return out;
  }

  const visual_type = String(j.visual_type || 'other');
  const identityRequired =
    visual_type === 'portrait' ||
    visual_type === 'brand' ||
    visual_type === 'logo' ||
    !!j.identity_required;

  const out = {
    ...j,
    wiki_hit: false,
    wiki_image_url: '',
    wiki_page_title: '',
    wiki_query: '',
    wiki_ext: 'png',
  };

  if (!wikiShouldSearch(visual_type, identityRequired, j.preferred_source)) {
    return [{ json: out }];
  }

  const junk = new Set([
    'other', 'news', 'image', 'photo', 'visual', 'b-roll', 'broll', 'none', 'n/a', 'na',
    'logo', 'crest', 'wordmark', 'portrait', 'official', 'photo', 'picture',
  ]);

  function useful(s) {
    const t = String(s || '').trim();
    if (!t || junk.has(t.toLowerCase())) return false;
    return true;
  }

  // Script phrase fill is ambient-only. Brand/logo identity must stay on SHOW queries —
  // spoken lines (and ASR junk) burn the 10-query budget and hammer Wikipedia.
  // Landmarks: only Capitalized phrases that share tokens with the place SHOW —
  // else "London Palladium" from the script steals a Blackpool beat.
  const sportSense = footballSenseFromScript(loadScriptText());
  const placeAnchor = [
    j.entity_term,
    j.search_keyword,
    ...(Array.isArray(j.queries) ? j.queries : []),
    j.brief,
  ].filter(useful).join(' ');

  let scriptFill = [];
  if (visual_type === 'portrait' || visual_type === 'brand' || visual_type === 'logo') {
    scriptFill = [];
  } else if (isPlaceVisual(visual_type)) {
    scriptFill = scriptWikiCandidates(j, { phrasesOnly: true })
      .map(cleanQuery)
      .filter((q) => q.length >= 2 && !isGarbageWikiQuery(q))
      .filter((q) => placeScriptPhraseFits(q, placeAnchor));
  } else {
    scriptFill = scriptWikiCandidates(j)
      .map(cleanQuery)
      .filter((q) => q.length >= 2 && !isGarbageWikiQuery(q));
  }

  const primaryRaw = [
    j.entity_term,
    j.search_keyword,
    ...(Array.isArray(j.queries) ? j.queries : []),
    j.brief,
    j.generic_term,
  ]
    .map(cleanQuery)
    .map((q) => rewriteSportQuery(q, sportSense))
    .filter((q) => q.length >= 2 && !isGarbageWikiQuery(q))
    .filter(useful);

  const altBoost = altKeywordsMatchingShow(
    loadAltTextKeywords(),
    [j.entity_term, j.search_keyword, ...(Array.isArray(j.queries) ? j.queries : [])].join(' '),
  )
    .map(cleanQuery)
    .map((q) => rewriteSportQuery(q, sportSense))
    .filter((q) => q.length >= 2 && !isGarbageWikiQuery(q))
    .filter(useful);

  scriptFill = scriptFill
    .map((q) => rewriteSportQuery(q, sportSense))
    .filter((q) => q.length >= 2 && !isGarbageWikiQuery(q));

  // Prefer short identity queries for brand. Places keep planner order so
  // short alien script phrases cannot outrank the SHOW place.
  // Portraits: longer identity first — bare leftovers must not beat "iPhone Duo size".
  // Alt Text keywords that match this beat go first as editor-intent overrides.
  // Versioned OS/product queries (Windows Server 2019) must beat parent logos
  // (Windows Server logo / Microsoft Windows) — wmw3fhcd collapsed both Server years.
  function queryVersionScore(q) {
    const s = String(q || '');
    const digits = (s.match(/\d{2,4}/g) || []).join('').length;
    const edition = /\b(server|update|release|version)\b/i.test(s) ? 2 : 0;
    return digits + edition;
  }
  let queryList;
  if (isPlaceVisual(visual_type)) {
    queryList = [...new Set([...altBoost, ...primaryRaw, ...scriptFill])].slice(0, 8);
  } else if (visual_type === 'portrait') {
    queryList = [...new Set([...altBoost, ...primaryRaw, ...scriptFill])]
      .sort((a, b) => {
        const aAlt = altBoost.includes(a) ? 1 : 0;
        const bAlt = altBoost.includes(b) ? 1 : 0;
        if (aAlt !== bAlt) return bAlt - aAlt;
        return b.length - a.length;
      })
      .slice(0, 8);
  } else {
    queryList = [...new Set([...altBoost, ...primaryRaw, ...scriptFill])]
      .sort((a, b) => {
        const aAlt = altBoost.includes(a) ? 1 : 0;
        const bAlt = altBoost.includes(b) ? 1 : 0;
        if (aAlt !== bAlt) return bAlt - aAlt;
        const aVer = queryVersionScore(a);
        const bVer = queryVersionScore(b);
        if (aVer !== bVer) return bVer - aVer;
        if (visual_type === 'product') return b.length - a.length;
        return a.length - b.length;
      })
      .slice(0, 8);
  }
  if (!queryList.length) {
    out.wiki_miss_reason = 'empty_query_list';
    return [{ json: out }];
  }
  if (isPlaceVisual(visual_type) && isIncidentalRegionMapBlob(queryList.join(' '))) {
    out.wiki_miss_reason = 'incidental_region_map';
    return [{ json: out }];
  }

  const staticData = $getWorkflowStaticData('global');
  if (!staticData.wikiCache) staticData.wikiCache = {};

  async function wikiGet(url) {
    const headers = { 'User-Agent': UA, Accept: 'application/json' };
    let fetchErr = '';
    const isRestSummary = /\/api\/rest_v1\/page\/summary\//i.test(url);
    const isApiPhp = /\/w\/api\.php/i.test(url);

    // helpers.httpRequest first — task-runner fetch often cannot reach Wikipedia
    // (stub/404/network) and must not short-circuit the real helper path.
    try {
      if (this.helpers && typeof this.helpers.httpRequest === 'function') {
        try {
          const body = await this.helpers.httpRequest({
            method: 'GET',
            url,
            headers,
            json: true,
            timeout: 15000,
          });
          if (body != null) return body;
        } catch (e) {
          const msg = String(e && e.message ? e.message : e);
          // Only treat 404 as "missing title" for REST page summaries.
          // MediaWiki search/api.php returns 200 with empty rows — a 404 there is a
          // transport/proxy failure and must not look like "no search hits".
          if (isRestSummary && /\b404\b/.test(msg)) return null;
          fetchErr = msg.slice(0, 160);
        }
      }
    } catch (e0) {
      fetchErr = String(e0 && e0.message ? e0.message : e0).slice(0, 160);
    }

    try {
      if (typeof fetch === 'function') {
        const r = await fetch(url, { headers });
        if (r.status === 404 && isRestSummary) return null;
        if (r.status === 404 && isApiPhp) {
          out.wiki_last_error = fetchErr || `fetch_404_api`;
          return null;
        }
        if (r.status === 429 || r.status >= 500) {
          await new Promise((res) => setTimeout(res, 500));
          const r2 = await fetch(url, { headers });
          if (r2.status === 404 && isRestSummary) return null;
          if (!r2.ok) {
            out.wiki_last_error = fetchErr || `fetch_${r2.status}`;
            return null;
          }
          return await r2.json();
        }
        if (!r.ok) {
          out.wiki_last_error = fetchErr || `fetch_${r.status}`;
          return null;
        }
        return await r.json();
      }
    } catch (e2) {
      out.wiki_last_error = fetchErr || String(e2 && e2.message ? e2.message : e2).slice(0, 160);
      return null;
    }

    if (fetchErr) out.wiki_last_error = fetchErr;
    return null;
  }

  async function restSummary(title) {
    const slug = encodeURIComponent(String(title).trim().replace(/ /g, '_'));
    try {
      return await wikiGet.call(this, `https://en.wikipedia.org/api/rest_v1/page/summary/${slug}`);
    } catch (e) {
      return null;
    }
  }

  async function searchTitle(q) {
    try {
      // Use encodeURIComponent (not URLSearchParams '+') — n8n helpers.httpRequest
      // has returned empty search rows with '+' space encoding.
      const url = 'https://en.wikipedia.org/w/api.php'
        + `?action=query&list=search&srsearch=${encodeURIComponent(q)}`
        + '&srlimit=8&format=json';
      const data = await wikiGet.call(this, url);
      const rows = (data && data.query && data.query.search) || [];
      const portraitOpts = visual_type === 'portrait'
        ? { portraitOnly: false, portraitSoft: isBareSportishQuery(q) || /\b(soccer|football|player)\b/i.test(q) }
        : {};
      const found = pickSearchHit(rows, q, {
        ...portraitOpts,
        contextQueries: queryList,
      });
      return {
        found,
        titles: rows.map((r) => String(r && r.title ? r.title : '').trim()).filter(Boolean).slice(0, 8),
      };
    } catch (e) {
      return { found: '', titles: [] };
    }
  }

  async function commonsFileSummary(fileName) {
    const raw = String(fileName || '').replace(/^File:/i, '').trim();
    if (!raw) return null;
    const slug = encodeURIComponent(raw.replace(/ /g, '_'));
    try {
      return await wikiGet.call(this, `https://commons.wikimedia.org/api/rest_v1/page/summary/File:${slug}`);
    } catch (e) {
      return null;
    }
  }

  async function logoFromWikidata(pageSummary, vtype, query) {
    const qid = String(pageSummary && pageSummary.wikibase_item || '').trim();
    if (!/^Q\d+$/i.test(qid)) return null;
    try {
      const data = await wikiGet.call(this, `https://www.wikidata.org/w/api.php?action=wbgetclaims&entity=${encodeURIComponent(qid)}&property=P154&format=json`);
      for (const file of p154FileNames(data).slice(0, 4)) {
        const fileSummary = await commonsFileSummary.call(this, file);
        const hit = pickValidatedImage(fileSummary, vtype, file, query);
        if (hit) return { validated: hit, pageTitle: `File:${file}` };
      }
    } catch (e) {}
    return null;
  }

  // Person pages often have no REST thumbnail; Wikidata P18 still has a Commons portrait.
  async function portraitFromWikidata(pageSummary, vtype, query) {
    const qid = String(pageSummary && pageSummary.wikibase_item || '').trim();
    if (!/^Q\d+$/i.test(qid)) return null;
    try {
      const data = await wikiGet.call(this, `https://www.wikidata.org/w/api.php?action=wbgetclaims&entity=${encodeURIComponent(qid)}&property=P18&format=json`);
      for (const file of wikidataFileNames(data, 'P18').slice(0, 4)) {
        const fileSummary = await commonsFileSummary.call(this, file);
        const hit = pickValidatedImage(fileSummary, vtype, file, query);
        if (hit) return { validated: hit, pageTitle: `File:${file}` };
      }
    } catch (e) {}
    return null;
  }

  async function logoFromCommonsSearch(q, vtype) {
    try {
      // Prefer logo-ish Commons hits. cleanQuery often strips "logo" from SHOW.
      const searches = [q];
      if (!/\b(logo|crest|wordmark|emblem|seal|badge)\b/i.test(q)) {
        searches.push(`${q} logo`);
      }
      let bestTitle = '';
      let bestScore = 0;
      for (const term of searches) {
        const url = 'https://commons.wikimedia.org/w/api.php'
          + '?action=query&list=search&srnamespace=6'
          + `&srsearch=${encodeURIComponent(term)}&srlimit=8&format=json`;
        const data = await wikiGet.call(this, url);
        const rows = (data && data.query && data.query.search) || [];
        for (const row of rows) {
          const fileTitle = String(row && row.title ? row.title : '').trim();
          if (!isLogoishFileTitle(fileTitle)) continue;
          if (
            isPoliticalIdeologyIdentity(fileTitle, fileTitle)
            && !queryRequestsPoliticalIdeology(q)
          ) {
            continue;
          }
          const parts = queryMatchParts(q, fileTitle, { strictDistinctive: true });
          if (!parts.ok || parts.score <= bestScore) continue;
          bestScore = parts.score;
          bestTitle = fileTitle;
        }
        if (bestTitle) break;
      }
      if (!bestTitle) return null;
      const fileSummary = await commonsFileSummary.call(this, bestTitle);
      const hit = pickValidatedImage(fileSummary, vtype, bestTitle, q);
      if (!hit) return null;
      return { validated: hit, pageTitle: bestTitle };
    } catch (e) {
      return null;
    }
  }

  const attemptLog = [];

  async function trySummaryTitle(title, query, vtype) {
    const summary = await restSummary.call(this, title);
    if (!summary) {
      attemptLog.push({ title, step: 'rest', ok: false });
      return null;
    }
    if (isDisambiguationSummary(summary)) {
      attemptLog.push({ title, step: 'rest_disambiguation', page: summary.title });
      return null;
    }
    const pageTitle = String(summary.title || title || query);
    // Brand/logo must match the query too — "Al Hilal" must not keep page "Hilal".
    if (!queryMatchesPage(query, pageTitle)) {
      // Sport-role portrait queries ("football player") are stop-only in
      // queryMatchParts — allow a person page when SHOW is bare sport+role.
      if (!(visual_type === 'portrait' && isBareSportishQuery(query) && portraitPageAcceptable(summary, pageTitle))) {
        attemptLog.push({ title, step: 'rest_title_mismatch', page: pageTitle });
        return null;
      }
    }
    if (
      isPoliticalIdeologyIdentity(pageTitle, '')
      && !queryRequestsPoliticalIdeology(query)
    ) {
      attemptLog.push({ title, step: 'rest_political_ideology', page: pageTitle });
      return null;
    }
    if (isChromiumChemicalElementHit(query, pageTitle, '')) {
      attemptLog.push({ title, step: 'rest_chromium_element', page: pageTitle });
      return null;
    }
    if (isAcronymFalseFriendPage(query, pageTitle, queryList)) {
      attemptLog.push({ title, step: 'rest_acronym_false_friend', page: pageTitle });
      return null;
    }
    if (visual_type === 'portrait' && !portraitPageAcceptable(summary, pageTitle)) {
      attemptLog.push({ title, step: 'rest_org_not_person', page: pageTitle });
      return null;
    }
    let validated = pickValidatedImage(summary, vtype, pageTitle, query);
    let usedTitle = pageTitle;
    if (!validated && (vtype === 'brand' || vtype === 'logo')) {
      const wd = await logoFromWikidata.call(this, summary, vtype, query);
      if (wd) {
        validated = wd.validated;
        usedTitle = wd.pageTitle;
        attemptLog.push({ title, step: 'wikidata_p154', page: usedTitle, ok: !!validated });
      }
    }
    if (!validated && vtype === 'portrait') {
      const wd = await portraitFromWikidata.call(this, summary, vtype, query);
      if (wd) {
        validated = wd.validated;
        usedTitle = wd.pageTitle;
        attemptLog.push({ title, step: 'wikidata_p18', page: usedTitle, ok: !!validated });
      }
    }
    attemptLog.push({
      title,
      step: 'rest_image',
      page: pageTitle,
      ok: !!validated,
      thumb: !!(summary.thumbnail && summary.thumbnail.source),
    });
    if (!validated) return null;
    return { summary, validated, pageTitle: usedTitle };
  }

  for (const queryRaw of queryList) {
    const query = cleanQuery(queryRaw);
    if (!query || isGarbageWikiQuery(query)) continue;

    const cacheKey = `${visual_type}|${foldMatchKey(query)}|${foldMatchKey(queryList.slice(0, 3).join(' ')).slice(0, 48)}`;
    const cached = staticData.wikiCache[cacheKey];
    if (cached && cached.wiki_hit && cached.wiki_image_url) {
      if (!isAcronymFalseFriendPage(query, cached.wiki_page_title || '', queryList)) {
        return [{ json: { ...j, ...cached, wiki_query: query } }];
      }
    }

    let hit = null;

    // 1) Direct REST + aliases before search.
    const titleTries = visual_type === 'portrait'
      ? personTitleCandidates(query)
      : clubTitleCandidates(query);
    for (const candTitle of titleTries) {
      hit = await trySummaryTitle.call(this, candTitle, query, visual_type);
      if (hit) break;
    }

    // 2) Wikipedia search — try ranked hit, then other matching titles
    // (disambiguation "China National" must not block "National emblem of China").
    if (!hit) {
      const searched = await searchTitle.call(this, query);
      attemptLog.push({
        query,
        step: 'search',
        found: searched.found || '',
        titles: searched.titles || [],
      });
      const tryTitles = [];
      const pushTitle = (t) => {
        const s = String(t || '').trim();
        if (!s) return;
        if (
          isPoliticalIdeologyIdentity(s, '')
          && !queryRequestsPoliticalIdeology(query)
        ) {
          return;
        }
        if (!tryTitles.includes(s)) tryTitles.push(s);
      };
      pushTitle(searched.found);
      for (const t of searched.titles || []) {
        if (queryMatchesPage(query, t)) pushTitle(t);
      }
      for (const cand of tryTitles.slice(0, 6)) {
        hit = await trySummaryTitle.call(this, cand, query, visual_type);
        if (hit) break;
      }
    }

    // 3) Commons file search for brand/logo.
    if (!hit && (visual_type === 'brand' || visual_type === 'logo')) {
      const commonsHit = await logoFromCommonsSearch.call(this, query, visual_type);
      attemptLog.push({ query, step: 'commons_search', ok: !!commonsHit });
      if (commonsHit) {
        hit = {
          summary: null,
          validated: commonsHit.validated,
          pageTitle: commonsHit.pageTitle,
        };
      }
    }

    if (!hit) continue;
    const hitPayload = {
      wiki_hit: true,
      wiki_image_url: hit.validated.url,
      wiki_page_title: String((hit.summary && hit.summary.title) || hit.pageTitle || query),
      wiki_query: query,
      wiki_ext: hit.validated.wiki_ext || extFromUrl(hit.validated.url),
      wiki_miss_reason: '',
      wiki_last_error: '',
    };
    staticData.wikiCache[cacheKey] = hitPayload;
    return [{
      json: {
        ...j,
        ...hitPayload,
      },
    }];
  }

  out.wiki_miss_reason = out.wiki_last_error
    ? `http_fail:${out.wiki_last_error}`
    : `no_image_for_queries:${queryList.slice(0, 3).join('|')}`;
  try {
    const fs = require('fs');
    fs.writeFileSync(
      '/data/image_asks/last_wiki_debug.json',
      JSON.stringify({
        at: new Date().toISOString(),
        fileId: j.fileId,
        segment_index: j.segment_index,
        visual_type,
        queryList,
        attemptLog: attemptLog.slice(0, 40),
        wiki_last_error: out.wiki_last_error || '',
        wiki_miss_reason: out.wiki_miss_reason,
        search_keyword: j.search_keyword,
        entity_term: j.entity_term,
        queries: j.queries,
      }),
      'utf8',
    );
  } catch (eDbg) {}
  return [{ json: out }];
}

module.exports = {
  isPlaceVisual,
  wikiShouldSearch,
  foldMatchKey,
  queryMatchesPage,
  clubTitleCandidates,
  personTitleCandidates,
  pickSearchHit,
  cleanQuery,
  isBareSportishQuery,
  footballSenseFromScript,
  rewriteSportQuery,
  placeScriptPhraseFits,
  portraitPageAcceptable,
  looksLikePersonSearchTitle,
  isAbstractConceptQuery,
  isGarbageWikiQuery,
  needsQueryTitleMatch,
  isBuildingOrCampusAsset,
  isCrowdOrEventPhotoAsset,
  looksLikeCrestFile,
  p154FileNames,
  isLogoishFileTitle,
  isBadgeOrLogoAsset,
  isDisambiguationSummary,
  stripUrlJunk,
  validateImage,
  pickValidatedImage,
  isIncidentalRegionMapBlob,
  isChromiumChemicalElementHit,
  queryWantsChromiumBrowser,
  isPoliticalIdeologyIdentity,
  queryRequestsPoliticalIdeology,
  queryMatchParts,
  runWikiNode,
};
