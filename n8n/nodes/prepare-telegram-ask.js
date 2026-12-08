const j = { ...$json };

function loadScriptLines() {
  let script = '';
  try {
    script = String($('Get Content Info').first().json.Text || '');
  } catch (e) {}
  if (!script) {
    try {
      script = String($('Select Random One').first().json.Text || '');
    } catch (e2) {}
  }
  script = String(script || '').replace(/\r/g, '').trim();
  const byPara = script.split(/\n+/).map((s) => s.trim()).filter(Boolean);
  if (byPara.length > 1) return byPara;
  const bySent = script.match(/[^.!?]+[.!?]+/g);
  if (bySent && bySent.length > 1) {
    return bySent.map((s) => s.trim()).filter(Boolean);
  }
  return script ? [script] : [];
}

function scriptLineForBeat(segmentIndex, total) {
  const lines = loadScriptLines();
  const n = Math.max(1, Number(total) || 1);
  const idx = Math.max(0, Number(segmentIndex) || 0);
  if (!lines.length) return '';
  if (lines.length === n) return lines[idx] || lines[lines.length - 1];
  if (lines.length > n) {
    const chunk = Math.ceil(lines.length / n);
    return lines.slice(idx * chunk, (idx + 1) * chunk).join(' ').trim();
  }
  // More visual beats than script lines: map idx -> line (beats may share a line).
  // Never dump every overflow index onto the final paragraph.
  const mapped = Math.min(lines.length - 1, Math.floor((idx * lines.length) / n));
  return lines[mapped] || '';
}

function scriptLineMatchingNeedles(needles) {
  const lines = loadScriptLines();
  if (!lines.length) return '';
  const cleaned = (needles || [])
    .map((raw) =>
      String(raw || '')
        .toLowerCase()
        .replace(/\b(logo|crest|wordmark|portrait|photo|image)\b/g, ' ')
        .replace(/\s+/g, ' ')
        .trim(),
    )
    .filter((n) => n.length >= 3);
  if (!cleaned.length) return '';
  let best = '';
  let bestScore = 0;
  for (const line of lines) {
    const hay = line.toLowerCase();
    let score = 0;
    for (const n of cleaned) {
      if (hay.includes(n)) score += 10 + Math.min(n.length, 24);
      else {
        for (const w of n.split(/\s+/)) {
          if (w.length >= 4 && hay.includes(w)) score += w.length;
        }
      }
    }
    if (score > bestScore) {
      bestScore = score;
      best = line;
    }
  }
  return bestScore > 0 ? best : '';
}



function repairSpokenAsr(text) {
  let out = String(text || '');
  // and / are
  out = out.replace(/\b([A-Za-z][A-Za-z']+)\s+Land\s+([A-Za-z][A-Za-z']+)/gi, '$1 and $2');
  out = out.replace(/\b(\d+)\s+Land\b/gi, '$1 and');
  out = out.replace(/\bLand\s+([A-Za-z][A-Za-z']+)/gi, 'and $1');
  out = out.replace(/\s+Land\s+/gi, ' and ');
  out = out.replace(/\bLand\b/gi, 'and');
  out = out.replace(/\bRare\b/gi, 'are');
  // identity
  out = out.replace(/\bRoberto\s+Deserb(?:ao|a|o)?\b/gi, 'Roberto De Zerbi');
  out = out.replace(/\bRoberto\s+Desurbi\b/gi, 'Roberto De Zerbi');
  out = out.replace(/\bDeserb(?:ao|a|o)?\b/gi, 'De Zerbi');
  out = out.replace(/\bDesurbi\b/gi, 'De Zerbi');
  out = out.replace(/\bZurbay\b/gi, 'De Zerbi');
  out = out.replace(/\bCody\s+Gac(?:bo|opo|po)\b/gi, 'Cody Gakpo');
  out = out.replace(/\bGac(?:bo|opo)\b/gi, 'Gakpo');
  out = out.replace(/\bAyo\s+Bwadi\b/gi, 'Ayyoub Bouaddi');
  out = out.replace(/\bAyyoub\s+Bwadi\b/gi, 'Ayyoub Bouaddi');
  out = out.replace(/\bBwadi\b/gi, 'Bouaddi');
  return out.replace(/\s+/g, ' ').trim();
}

function spokenClean(text) {
  return String(text || '').replace(/\(SEG\d+ HERE\)/gi, '').replace(/\s+/g, ' ').trim();
}

function titleCaseLabel(s) {
  return String(s || '')
    .split(/\s+/)
    .map((w) => (w.length <= 2 && /^[a-z]/.test(w) ? w : w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()))
    .join(' ')
    .replace(/\bDe\s+/g, 'de ')
    .replace(/\bDe\s+Zerbi\b/g, 'De Zerbi');
}

const GENERIC_SHOW = new Set([
  'netherlands', 'england', 'spain', 'france', 'germany', 'italy', 'world cup',
  'premier league', 'transfer', 'rumor', 'rumour', 'news', 'scene', 'other',
]);

function showInSpoken(label, spokenHay) {
  const t = String(label || '').toLowerCase().trim();
  if (!t || t.length < 3) return false;
  if (spokenHay.includes(t)) return true;
  for (const w of t.split(/\s+/)) {
    if (w.length >= 4 && spokenHay.includes(w)) return true;
    // ASR near-miss: Hilal/Hillel, Martinelli/Martineli
    if (w.length >= 5 && softTokenInHay(w, spokenHay)) return true;
  }
  return false;
}

function softTokenInHay(token, hay) {
  const tok = String(token || '').toLowerCase();
  if (!tok || tok.length < 5) return false;
  for (const w of String(hay || '').toLowerCase().split(/[^a-z0-9]+/)) {
    if (!w || w.length < 4) continue;
    if (tok === w) return true;
    if (tok.slice(0, 3) === w.slice(0, 3) && Math.abs(tok.length - w.length) <= 2) return true;
    if (editDistanceAtMost(tok, w, 2)) return true;
  }
  return false;
}

function editDistanceAtMost(a, b, max) {
  if (a === b) return true;
  if (Math.abs(a.length - b.length) > max) return false;
  const prev = new Array(b.length + 1);
  const cur = new Array(b.length + 1);
  for (let j = 0; j <= b.length; j++) prev[j] = j;
  for (let i = 1; i <= a.length; i++) {
    cur[0] = i;
    let rowMin = cur[0];
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      cur[j] = Math.min(cur[j - 1] + 1, prev[j] + 1, prev[j - 1] + cost);
      if (cur[j] < rowMin) rowMin = cur[j];
    }
    if (rowMin > max) return false;
    for (let j = 0; j <= b.length; j++) prev[j] = cur[j];
  }
  return prev[b.length] <= max;
}

function editDistance1(a, b) {
  return editDistanceAtMost(a, b, 1);
}

function primaryPortraitFromSpoken(spoken) {
  const clean = spokenClean(spoken);
  const sign = clean.match(/\bwants(?:\s+\w+){0,8}?\s+sign\s+([A-Z][a-zA-Z'.-]+(?:\s+[A-Z][a-zA-Z'.-]+)*)/i);
  if (sign) return titleCaseLabel(sign[1]);
  const wantsPlayer = clean.match(/\bwants\s+([A-Z][a-zA-Z'.-]+(?:\s+[A-Z][a-zA-Z'.-]+)*)\s+from\b/i);
  if (wantsPlayer) return titleCaseLabel(wantsPlayer[1]);
  const tracking = clean.match(/\btracking\s+([A-Z][a-zA-Z'.-]+(?:\s+[A-Z][a-zA-Z'.-]+)*)/i);
  if (tracking) return titleCaseLabel(tracking[1]);
  const offerFor = clean.match(/\boffer(?:\s+\w+){0,12}?\s+for\s+([A-Z][a-zA-Z'.-]+(?:\s+[A-Z][a-zA-Z'.-]+)*)/i);
  if (offerFor) return titleCaseLabel(offerFor[1]);
  return '';
}

function primaryBrandFromSpoken(spoken) {
  const clean = spokenClean(spoken);
  const fromClub = clean.match(/\bfrom\s+([A-Z][a-zA-Z'.-]+(?:\s+[A-Z][a-zA-Z'.-]+)*)/i);
  if (fromClub) return titleCaseLabel(fromClub[1]);
  const clubList = clean.match(
    /\b(Paris Saint[- ]Germain|Manchester United|Manchester City|Real Madrid|Tottenham|Liverpool|Arsenal|Chelsea|Barcelona|Bayern Munich|Inter Milan|AC Milan|Juventus|PSG)\b/gi,
  );
  if (clubList && clubList.length) return titleCaseLabel(clubList[0]);
  return '';
}

function entitiesFromSpoken(spoken, visualType) {
  const clean = spokenClean(spoken);
  const hay = clean.toLowerCase();
  const vt = visualType === 'logo' ? 'brand' : visualType;
  const hits = [];

  const re = /\b([A-Z][a-zA-Z'.-]+(?:\s+(?:de|van|di|del|la|le|St\.?)\s+)?[A-Z][a-zA-Z'.-]+(?:\s+[A-Z][a-zA-Z'.-]+)?)\b/g;
  let m;
  while ((m = re.exec(clean)) !== null) {
    const phrase = m[1].trim();
    const pl = phrase.toLowerCase();
    if (phrase.length < 5 || isGarbageShowLabel(phrase) || GENERIC_SHOW.has(pl)) continue;
    if (vt === 'portrait' && /\b(united|city|liverpool|tottenham|madrid|germain|psg|chelsea|arsenal|barcelona|milan|juventus|bayern)\b/i.test(phrase)) {
      continue;
    }
    hits.push({ label: titleCaseLabel(phrase), score: phrase.length, source: 'phrase' });
  }

  if (vt === 'portrait') {
    const primary = primaryPortraitFromSpoken(clean);
    if (primary) hits.push({ label: primary, score: 80, source: 'primary' });
  }
  if (vt === 'brand' || vt === 'logo') {
    const primary = primaryBrandFromSpoken(clean);
    if (primary) hits.push({ label: primary, score: 75, source: 'primary' });
  }

  hits.sort((a, b) => b.score - a.score);
  const seen = new Set();
  return hits.filter((h) => {
    const k = h.label.toLowerCase();
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

function reconcileShowWithSpoken(plannerShow, spoken, visualType) {
  const clean = spokenClean(spoken);
  const hay = clean.toLowerCase();
  const planner = String(plannerShow || '').trim();
  const vt = visualType === 'logo' ? 'brand' : visualType;
  const identityVt = vt === 'portrait' || vt === 'brand';

  // Identity beats: keep planner SHOW when it is a real label. Spoken extraction
  // invents sentence scraps ("Ituano. Al Hillel Had") and must not overwrite.
  if (planner && !isGarbageShowLabel(planner)) {
    if (showInSpoken(planner, hay)) return planner;
    if (identityVt) return planner;
  }

  const fromSpoken = entitiesFromSpoken(clean, vt);
  if (fromSpoken.length && !isGarbageShowLabel(fromSpoken[0].label)) {
    return fromSpoken[0].label;
  }

  if (planner && !isGarbageShowLabel(planner)) return planner;
  return planner || 'scene for this beat';
}

function isGarbageShowLabel(s) {
  const t = String(s || '').trim();
  if (!t) return true;
  // Sentence scraps / clause glue are not mute-test identity labels.
  if (/[.!?;:]/.test(t)) return true;
  if (t.split(/\s+/).length > 6) return true;
  if (/\b(?:Land|Rare|Gacbo|Zurbay|Harris)\b/.test(t)) return true;
  if (/\bSt\.?\s*Germain\b/i.test(t) && !/\bParis\b/i.test(t)) return true;
  return false;
}

const fileId = String(j.fileId || $('Set').first().json.fileId);
const segment_index = Number(j.segment_index ?? 0);
let start = Number(j.start);
let end = Number(j.end);
if (!Number.isFinite(start)) start = 0;
if (!Number.isFinite(end)) end = 0;
const visual_type = String(j.visual_type || 'other');
const queries = Array.isArray(j.queries)
  ? j.queries.map((q) => String(q || '').trim()).filter(Boolean)
  : [];
const junk = new Set([
  'other', 'news', 'image', 'photo', 'visual', 'b-roll', 'broll', 'none', 'n/a', 'na',
]);

function useful(s) {
  const t = String(s || '').trim();
  if (!t) return false;
  if (junk.has(t.toLowerCase())) return false;
  return true;
}

const candidates = [
  j.entity_term,
  j.search_keyword,
  j.brief,
  j.generic_term,
  ...queries,
]
  .map((x) => String(x || '').trim())
  .filter(useful);

let title = '';
try {
  title = String($('Get Content Info').first().json.Name || '');
} catch (e) {}
if (!title) {
  try {
    title = String($('Get Content Info').first().json.name || '');
  } catch (e) {}
}

let asrSegs = [];
try {
  const asr = $('Correct ASR Names').first().json;
  asrSegs = Array.isArray(asr.segments) ? asr.segments : [];
} catch (e) {
  try {
    const asr = $('Faster Whisper ASR').first().json;
    asrSegs = Array.isArray(asr.segments) ? asr.segments : [];
  } catch (e2) {}
}

function asrTextInRange(ss, ee) {
  const bits = [];
  for (const s of asrSegs) {
    const a = Number(s.start) || 0;
    const b = Number(s.end) || 0;
    if (ee > ss && (b < ss - 0.15 || a > ee + 0.15)) continue;
    const t = String(s.text || '').trim();
    if (t) bits.push(t);
  }
  return bits.join(' ').replace(/\s+/g, ' ').trim();
}

function fullTranscript() {
  return asrSegs
    .map((s) => String(s.text || '').trim())
    .filter(Boolean)
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
}

let plannerShow =
  candidates.find((c) => !isGarbageShowLabel(c)) ||
  (useful(j.claim_split) && !isGarbageShowLabel(j.claim_split) ? String(j.claim_split) : '') ||
  (useful(j.brief) && !isGarbageShowLabel(j.brief) ? String(j.brief) : '') ||
  (useful(j.search_keyword) && !isGarbageShowLabel(j.search_keyword) ? String(j.search_keyword) : '') ||
  '';

// spoken resolved below; placeholder show until then
let show = plannerShow || 'scene for this beat';

function findNeedleIndex(text, needles) {
  const hay = String(text || '');
  const lower = hay.toLowerCase();
  for (const raw of needles) {
    const n = String(raw || '').trim();
    if (n.length < 3) continue;
    const variants = [
      n,
      n.replace(/\b(logo|crest|wordmark|portrait|photo|image)\b/gi, '').trim(),
      ...n
        .split(/\s+/)
        .filter((w) => w.length >= 4 && !/^(logo|crest|the|and|for)$/i.test(w)),
    ].filter(Boolean);
    for (const v of variants) {
      const i = lower.indexOf(v.toLowerCase());
      if (i >= 0) return i;
    }
  }
  return -1;
}

const totalEarly = Math.max(
  1,
  Number(j._manual_total || $('Expand Visual Segments').all().length || 1),
);
// SAID must describe THIS beat. Prefer ASR under the visual window, then the
// script sentence that names SHOW, then a stable index->line map (no last-line pileup).
let spoken = '';
if (end > start) {
  spoken = asrTextInRange(start, end);
}
if (!spoken) {
  spoken = scriptLineMatchingNeedles([
    plannerShow,
    j.entity_term,
    j.search_keyword,
    j.claim_split,
    j.brief,
    ...queries,
  ]);
}
if (!spoken) {
  spoken = scriptLineForBeat(segment_index, totalEarly);
}
if (!spoken) {
  const full = fullTranscript();
  if (full) {
    const slot = Math.max(1, Math.ceil(asrSegs.length / totalEarly));
    const from = segment_index * slot;
    spoken = asrSegs
      .slice(from, from + slot)
      .map((s) => String(s.text || '').trim())
      .filter(Boolean)
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (!spoken) spoken = full;
  }
}
spoken = repairSpokenAsr(spoken);
if (spoken.length > 320) spoken = spoken.slice(0, 317) + '...';

show = reconcileShowWithSpoken(plannerShow, spoken, visual_type);
// Never overwrite identity search keys with spoken scraps. Wiki/dict need the
// planner queries (Al Hilal crest), not ASR glue ("Ituano. Al Hillel Had").
if (
  show
  && show !== plannerShow
  && visual_type !== 'brand'
  && visual_type !== 'logo'
  && visual_type !== 'portrait'
) {
  j.search_keyword = show;
  if (!j.entity_term || !showInSpoken(j.entity_term, spokenClean(spoken).toLowerCase())) {
    j.entity_term = show;
  }
}

const marker = `(SEG${segment_index + 1} HERE)`;
const needles = [show, j.entity_term, j.search_keyword, ...queries].filter(useful);
let insertAt = findNeedleIndex(spoken, needles);
if (insertAt < 0 && spoken) {
  // SAID is already scoped to this beat (ASR window / matched line). Mark at start.
  insertAt = 0;
}
if (spoken && !spoken.includes(marker)) {
  if (insertAt <= 0) {
    spoken = `${marker} ${spoken}`;
  } else if (insertAt >= spoken.length) {
    spoken = `${spoken} ${marker}`;
  } else {
    spoken = `${spoken.slice(0, insertAt)}${marker} ${spoken.slice(insertAt)}`;
  }
}

const qLines = [...new Set(candidates)].slice(0, 3);
const total = Number(
  j._manual_total || $('Expand Visual Segments').all().length || 1,
);
const attempt = Number(j._ask_attempt || 0);
const role =
  visual_type === 'brand' || visual_type === 'logo'
    ? 'logo'
    : visual_type === 'portrait'
      ? 'portrait'
      : 'scene';

const roleHint =
  role === 'logo'
    ? 'clear LOGO / crest / wordmark'
    : role === 'portrait'
      ? 'clear face/portrait of the named person'
      : 'photo of the scene / object / place in [SHOW]';











function loadDictIndex() {
  try {
    const m = JSON.parse(require('fs').readFileSync('/data/image_dictionary/manifest.json', 'utf8'));
    const toEntry = (a) => ({
      asset_id: a.asset_id,
      tier: a.tier || 'generic',
      category: a.category || '',
      visual_types: Array.isArray(a.visual_types) ? a.visual_types : [],
      identity_keys: Array.isArray(a.identity_keys) ? a.identity_keys : [],
      tags: Array.isArray(a.tags) ? a.tags : [],
      runtime_path: a.runtime_path || '',
    });
    return [...(m.assets || []).map(toEntry), ...(m.identity || []).map(toEntry)];
  } catch (e) {
    return [];
  }
}
const DICT_INDEX = loadDictIndex();

let categoryId = 'goodnews_technews';
try { categoryId = String($('Resolve Category').first().json.category_id || categoryId); } catch (e) {}

const CAT_MAP = {
  goodnews_beautynews: 'beauty',
  goodnews_stylenews: 'style',
  goodnews_gamenews: 'game',
  goodnews_technews: 'tech',
};
const CATCHALL = {
  beauty: '/data/image_dictionary/images/wellness_red_light_mask.png',
  style: '/data/image_dictionary/images/society_walking.png',
  game: '/data/image_dictionary/images/open-plan_game_studio.png',
  tech: '/data/image_dictionary/images/society_walking.png',
};
const STOP = new Set([
  'the','and','for','with','from','that','this','logo','crest','photo','image',
  'news','game','games','other','scene','beat','show',
]);

function dictTokens(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !STOP.has(w));
}

function safeDictPath(p) {
  const s = String(p || '');
  if (!s.startsWith('/data/image_dictionary/images/')) return '';
  const leaf = s.slice('/data/image_dictionary/images/'.length);
  if (!/^[\w.\-]+$/.test(leaf) || leaf.includes('/')) return '';
  return s;
}


function loadScriptText() {
  const lines = loadScriptLines();
  return lines.join(' ').trim();
}

function normalizeShowKey(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/\b(logo|crest|wordmark|badge|portrait|photo|image|fc|coach|footballer|manager)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// Product-form tokens that make a SHOW more specific than a parent pin.
// "foldable iPhone" / "iPhone Duo unfolded" must not bind plain "iphone";
// "Mac mini" must not bind plain "mac".
// Version / edition leftovers: "Windows 10" must not bind bare "windows" → Microsoft.
const SHOW_SPECIFICITY = new Set([
  'foldable', 'fold', 'folded', 'unfolded', 'flip', 'duo', 'hinge', 'clamshell',
  'trifold', 'mini', 'studio', 'ultra', 'max', 'plus', 'air', 'se',
  'watch', 'vision', 'pencil', 'ipad', 'macbook', 'imac', 'homepod', 'carplay', 'homekit',
  'nano', 'lite', 'classic', 'slim', 'pro',
  // OS / product edition markers (hlizxl9n: windows→microsoft logo leak).
  'server', 'vista', 'xp', 'phone', 'mobile', 'embedded', 'iot', 'home', 'enterprise',
  'education', 'kernel', 'update',
  // Browser / app product forms (wmw3fhcd: microsoft→Microsoft Edge logo leak).
  'edge', 'chrome', 'chromium', 'firefox', 'safari', 'opera', 'brave', 'browser',
  'outlook', 'teams', 'office', 'xbox', 'azure', 'bing',
]);

function leftoverShowSpecificity(key, show) {
  const k = String(key || '').toLowerCase().trim();
  const s = normalizeShowKey(show);
  if (!s) return [];
  const keyToks = new Set(k.split(/\s+/).filter(Boolean));
  return s
    .split(/\s+/)
    .filter((t) => t.length >= 1)
    .filter((t) => {
      if (keyToks.has(t)) return false;
      if (SHOW_SPECIFICITY.has(t)) return true;
      // Version numbers: Windows 10 / 11 / 2019 / 2022.
      if (/^\d{1,4}$/.test(t)) return true;
      return false;
    });
}

// Obscure wiki/forum/message-board SHOW — not a real crest identity. Never HITL for these.
function isSoftSiteBrandShow(label) {
  const s = normalizeShowKey(label);
  if (!s) return false;
  if (/\b(wikipedia|wikimedia|wikidata)\b/i.test(s)) return false;
  return /\b(wiki|website|web site|forum|blog|message ?board|prowiki)\b/i.test(s);
}

function keyMatchesShow(key, show) {
  const k = String(key || '').toLowerCase().trim();
  const s = normalizeShowKey(show);
  if (!k || k.length < 3 || !s) return 0;
  if (s === k) return 50;
  // Full identity key must appear in SHOW. Never let a longer sibling key
  // ("apple carplay" / "apple homekit") bind a shorter parent SHOW ("apple").
  // SEGMENTATION: no sibling substitution.
  if (s.includes(k)) {
    // Parent pin must not bind a more-specific SHOW (foldable/mini/ultra/…).
    if (leftoverShowSpecificity(k, s).length) return 0;
    return 40 + Math.min(k.length, 24);
  }
  const showToks = s.split(/\s+/).filter((t) => t.length >= 3);
  const keyToks = k.split(/\s+/).filter((t) => t.length >= 3);
  if (!showToks.length || !keyToks.length) return 0;
  const showSet = new Set(showToks);
  // Every key token must be in SHOW (key ⊆ show). Blocks parent→product leaks.
  if (!keyToks.every((t) => showSet.has(t))) return 0;
  if (overlapTooWeak(keyToks, showToks)) return 0;
  if (leftoverShowSpecificity(k, s).length) return 0;
  return 25 + keyToks.join('').length;
}

function overlapTooWeak(keyToks, showToks) {
  // Keep old short-token guard: single tiny overlap is not enough.
  const overlap = keyToks.filter((t) => showToks.includes(t));
  if (!overlap.length) return true;
  if (overlap.join(' ').length < 4 && overlap.length < 2) return true;
  return false;
}

function matchIdentityInScript(spokenLine, vtype, showLabel) {
  const sd = $getWorkflowStaticData('global');
  const cat = CAT_MAP[categoryId] || 'tech';
  const used = new Set(sd.usedDictAssets || []);
  const spoken = String(spokenLine || '').toLowerCase();
  const show = normalizeShowKey(showLabel);
  const vt = vtype === 'logo' ? 'brand' : vtype;
  const fallback = CATCHALL[cat] || CATCHALL.tech;
  let best = null;
  let bestScore = 0;

  for (const a of DICT_INDEX) {
    if (!a || a.tier !== 'identity') continue;
    // Identity brand/logo pins are global (Microsoft on a game story, etc.).
    // Portraits stay category-scoped so sport faces don't leak into tech.
    if (a.category && a.category !== cat) {
      const crossBrand = (vt === 'brand' || vt === 'logo');
      if (!crossBrand) continue;
    }
    const path = safeDictPath(a.runtime_path);
    if (!path) continue;
    const types = a.visual_types || [];
    if (vt === 'portrait' && !types.includes('portrait')) continue;
    if ((vt === 'brand' || vt === 'logo') && !types.includes('brand') && !types.includes('logo')) continue;

    for (const rawKey of a.identity_keys || []) {
      const k = String(rawKey || '').toLowerCase().trim();
      if (k.length < 3) continue;
      let score = 0;
      if (show) {
        score = keyMatchesShow(k, show);
        if (!score) continue; // never steal another entity from the full script
      } else {
        if (!spoken.includes(k)) continue;
        score = 12 + Math.min(k.length, 24);
      }
      if (spoken.includes(k)) score += 6;
      // Prefer unused assets, but allow reuse when SHOW uniquely binds.
      if (used.has(a.asset_id)) score -= 5;
      if (score > bestScore) {
        bestScore = score;
        best = { ...a, runtime_path: path, score };
      }
    }
  }
  const need = (vt === 'brand' || vt === 'logo') ? 35 : 12;
  if (best && bestScore >= need) {
    return { hit: true, path: best.runtime_path, id: best.asset_id, score: bestScore, fallback };
  }
  return { hit: false, path: '', id: '', score: bestScore, fallback };
}

function matchDictionary(blob, vtype, identityRequired, showLabel) {
  const cat = CAT_MAP[categoryId] || 'tech';
  const used = new Set(staticData.usedDictAssets || []);
  const hay = String(blob || '').toLowerCase();
  const toks = dictTokens(hay);
  const vt = vtype === 'logo' ? 'brand' : vtype;
  const show = normalizeShowKey(showLabel);
  let best = null;
  let bestScore = 0;
  let bestKeyHits = 0;
  for (const a of DICT_INDEX) {
    if (!a || used.has(a.asset_id)) continue;
    if (a.category && a.category !== cat) {
      const crossBrand = identityRequired && a.tier === 'identity'
        && (vt === 'brand' || vt === 'logo');
      if (!crossBrand) continue;
    }
    const path = safeDictPath(a.runtime_path);
    if (!path) continue;
    const types = a.visual_types || [];
    if (identityRequired && a.tier === 'identity') {
      if (vt === 'portrait' && !types.includes('portrait')) continue;
      if ((vt === 'brand' || vt === 'logo') && !types.includes('brand') && !types.includes('logo')) continue;
      if (vt === 'product' && !types.includes('product') && !types.includes('brand')) continue;
    }
    const isBrandIdentity = a.tier === 'identity'
      && (types.includes('brand') || types.includes('logo'));
    // Form-specific SHOW (foldable / Duo / unfolded / mini…): parent brand pins
    // must not win on tags alone ("phone" in hay → brand_iphone).
    if (
      show
      && isBrandIdentity
      && leftoverShowSpecificity('', show).length
    ) {
      const anyShowBoundKey = (a.identity_keys || []).some(
        (raw) => keyMatchesShow(String(raw || '').toLowerCase().trim(), show) > 0,
      );
      if (!anyShowBoundKey) continue;
    }
    let score = 0;
    let keyHits = 0;
    for (const k of a.identity_keys || []) {
      const key = String(k || '').toLowerCase().trim();
      if (key.length < 3) continue;
      let ok = false;
      if (key.includes(' ')) {
        ok = hay.includes(key);
      } else {
        // whole-word only - prevents 'inter' matching 'interest'/'international'
        const re = new RegExp('(?:^|[^a-z0-9])' + key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?:[^a-z0-9]|$)');
        ok = re.test(hay);
      }
      if (!ok) continue;
      // When SHOW is known, brand identity keys must bind SHOW — never a spoken-only
      // ASR token (e.g. misheard "Steam" on a product beat about another title).
      if (show && isBrandIdentity && !keyMatchesShow(key, show)) continue;
      score += 10;
      keyHits += 1;
    }
    if (types.includes(vt)) score += 2;
    if (vt === 'logo' && types.includes('brand')) score += 2;
    // Phrase-safe tag scoring: multi-word = hay phrase; single-word = exact token only.
    // No substring matching (prevents 'pro'->'vision pro', 'phone'->'headphones', 'ar' in any word).
    const hitTags = new Set();
    for (const rawTag of a.tags || []) {
      const tag = String(rawTag || '').toLowerCase().trim();
      if (!tag || hitTags.has(tag)) continue;
      let ok = false;
      if (tag.includes(' ')) {
        ok = hay.includes(tag);
      } else if (tag.length <= 2) {
        ok = false; // ignore ultra-short tags like 'ar'/'vr'
      } else {
        ok = toks.includes(tag);
      }
      if (ok) {
        hitTags.add(tag);
        score += 1;
      }
    }

    if (!identityRequired && /\b(banknote|banknotes|currency|pound|euro|dollar|fee|valuation|worth)\b/i.test(hay)) {
      if (a.tier === 'identity') score -= 20;
    }

    if (score > bestScore) {
      bestScore = score;
      bestKeyHits = keyHits;
      best = { ...a, runtime_path: path, score, keyHits };
    }
  }
  const fallback = CATCHALL[cat] || CATCHALL.tech;
  const identityHit = !!(best && best.tier === 'identity' && bestScore >= 10);
  if (identityRequired) {
    if (identityHit) return { hit: true, path: best.runtime_path, id: best.asset_id, score: bestScore, fallback, keyHits: bestKeyHits };
    // Product SHOW with no exact identity pin may still use a strong generic product
    // asset (foldable phone mock) — never a catchall silhouette.
    if (
      vt === 'product'
      && best
      && best.tier !== 'identity'
      && (best.visual_types || []).includes('product')
      && bestScore >= 5
      && !isCatchallPath(best.runtime_path)
    ) {
      return {
        hit: true,
        path: best.runtime_path,
        id: best.asset_id,
        score: bestScore,
        fallback,
        keyHits: bestKeyHits,
      };
    }
    return { hit: false, path: '', id: '', score: bestScore, fallback, keyHits: bestKeyHits };
  }
  // Ambient: identity key hit OR stronger tag-only score (bare tags alone need >= 5).
  const tagOnlyOk = !!(best && bestKeyHits === 0 && bestScore >= 5);
  const mixedOk = !!(best && bestKeyHits > 0 && bestScore >= 3);
  if (identityHit || mixedOk || tagOnlyOk) {
    return { hit: true, path: best.runtime_path, id: best.asset_id, score: bestScore, fallback, keyHits: bestKeyHits };
  }
  return { hit: false, path: '', id: '', score: bestScore, fallback, keyHits: bestKeyHits };
}

const staticData = $getWorkflowStaticData('global');
if (!staticData.askSent) staticData.askSent = {};
if (!staticData.completedManualSegs) staticData.completedManualSegs = {};
const askKey = `${fileId}_${segment_index}`;
const completedPath = staticData.completedManualSegs[askKey];
const alreadySent = !!staticData.askSent[askKey];
const alreadyReady = typeof completedPath === 'string'
  && completedPath.length > 0
  && /^\/data\/images\/.+_seg_\d+\.(png|jpe?g)$/i.test(completedPath);
const alreadySkipped = completedPath === '__skip__';

staticData.activeManualAsk = {
  fileId,
  segment_index,
  start,
  end,
  visual_type,
  brief: show,
  role,
  title,
  spoken,
  total,
  _manual_total: total,
  _ask_attempt: attempt,
};

const ask = {
  fileId,
  segment_index,
  start,
  end,
  visual_type,
  brief: show,
  chatId: '1448568675',
  total,
  attempt,
  role,
  title,
  spoken,
};

const ask_json = JSON.stringify(ask);

function buildAskText(whyLine) {
  // Legacy helper kept for early placeholder; miss path uses buildMissNoticeText.
  return buildMissNoticeText(whyLine, 'SKIP');
}

function buildMissNoticeText(whyLine, action) {
  const act =
    action === 'AUTOFIT'
      ? 'ACTION: no image found — autofit catchall (cook continues, no wait)'
      : 'ACTION: no image found — skip beat (cook continues, no wait)';
  return [
    `IMAGE miss - ${fileId}`,
    ``,
    `SEG ${segment_index + 1} of ${total}`,
    ``,
    `STORY`,
    title || '(no title)',
    ``,
    `SAID`,
    spoken || '(no spoken line for this beat)',
    ``,
    `SUGGESTION ${role} - ${roleHint}`,
    ``,
    `SHOW`,
    show,
    qLines.length > 1 ? `` : null,
    qLines.length > 1 ? `ALTS` : null,
    qLines.length > 1 ? qLines.slice(1).join('\n') : null,
    whyLine ? `` : null,
    whyLine || null,
    ``,
    act,
  ]
    .filter((x) => x != null)
    .join('\n')
    .replace(/[\[\]*_`]/g, '');
}

// Placeholder until HITL path knows dict/wiki outcomes; auto-resolve paths do not send.
let text = buildAskText('');
let hitl_why = '';

const identityRequired =
  visual_type === 'portrait' ||
  visual_type === 'brand' ||
  visual_type === 'logo' ||
  visual_type === 'product' ||
  !!j.identity_required;

const identityRequiredEarly =
  visual_type === 'portrait' ||
  visual_type === 'brand' ||
  visual_type === 'logo' ||
  visual_type === 'product' ||
  !!j.identity_required;

const scriptTextEarly = loadScriptText();
// Identity beats must match THIS SHOW - do not score against the full script
// (that greedily assigns the longest unused club/person and burns the library).
const beatBlob = [
  spoken,
  show,
  j.entity_term,
  j.search_keyword,
  j.brief,
  j.generic_term,
  j.claim_split,
  ...(queries || []),
].join(' ');
const dictBlobEarly = identityRequiredEarly
  ? beatBlob
  : [scriptTextEarly, beatBlob].join(' ');
let dictMatchEarly = matchIdentityInScript(
  spoken,
  visual_type === 'logo' ? 'brand' : visual_type,
  show,
);
if (!dictMatchEarly.hit) {
  dictMatchEarly = matchDictionary(
    dictBlobEarly,
    visual_type === 'logo' ? 'brand' : visual_type,
    identityRequiredEarly,
    show,
  );
}

// Transferable identity policy (not story-specific):
// - brand|logo  -> dictionary crest/wordmark first, then wikipedia
// - portrait    -> dictionary identity pin when show-bound, else wikipedia
// - product     -> dictionary identity/product pin, never catchall
// - map|landmark -> wikipedia place photo first (narrator talking about the site)
// - other       -> dictionary ambient, then HITL
// - other + wikimedia + identity (sport-transfer squad) -> wikipedia first, then HITL
const isBrandLogo = visual_type === 'brand' || visual_type === 'logo';
const isPortrait = visual_type === 'portrait';
const isProduct = visual_type === 'product';
const isPlace = visual_type === 'map' || visual_type === 'landmark';
const wikiFirstOther = visual_type === 'other'
  && String(j.preferred_source || '') === 'wikimedia'
  && (!!j.identity_required || !!j.sport_transfer_squad || !!j.hard_wiki);
const blockCatchallFallback = isBrandLogo || isPortrait || isProduct
  || (!!identityRequired && visual_type !== 'other')
  || wikiFirstOther;
const showBoundIdentity = !!(normalizeShowKey(show) && dictMatchEarly.hit && (dictMatchEarly.score || 0) >= 12);
// Product SHOW with form modifiers (Duo / foldable / unfolded): wiki product art
// beats a parent phone pin when dictionary missed the form.
const showHasProductForm = leftoverShowSpecificity('', show).length > 0;
const preferDictFirst = !wikiFirstOther
  && !(isProduct && showHasProductForm && j.wiki_hit && j.wiki_image_url)
  && (isBrandLogo || isProduct || (!isPortrait && !isPlace) || showBoundIdentity);


function isCatchallPath(p) {
  const s = String(p || '').toLowerCase();
  return s.includes('silhouette_of_an_athlete')
    || s.includes('open-plan_game_studio')
    || s.includes('society_walking');
}

// Brand dict pins: reject mislabeled HQ/tower JPGs named "*logo.jpg".
function looksLikeCrestFile(pathOrTitle) {
  const s = String(pathOrTitle || '').toLowerCase();
  if (!s) return false;
  if (/aerial|campus|headquarters|\bhq\b|building|skyline|facade|tower|skyscraper|exterior|kafd|financial.?district|patron|crowd|spectator/.test(s)) {
    return false;
  }
  if (/\.svg(\.|$)/i.test(s)) return true;
  if (/\.png$/i.test(s) && /logo|wordmark|crest|emblem|badge|seal/.test(s)) return true;
  if (/\.jpe?g$/i.test(s)) return false;
  return /logo|wordmark|crest|emblem|badge|seal/.test(s);
}

// Court/filing/doc ambient must not autofit athlete silhouette.
function isDocOrFilingAmbient(showLabel, queries, brief) {
  const blob = [showLabel, brief]
    .concat(Array.isArray(queries) ? queries : [])
    .map((x) => String(x || ''))
    .join(' ');
  return /\b(filing|filings|petition|chapter\s*11|bankruptcy|court\s*doc|court\s*filing|document|documents|lawsuit|complaint|affidavit|sec\s*filing|legal\s*paper)\b/i.test(blob);
}

function safeFallback(path) {
  const p = safeDictPath(path);
  if (!p) return '';
  if (blockCatchallFallback && isCatchallPath(p)) return '';
  return p;
}

function acceptDictionary(match) {
  if (!(match && match.hit && match.path)) return null;
  if (isCatchallPath(match.path) && blockCatchallFallback) return null;
  if (isBrandLogo && !looksLikeCrestFile(match.path)) return null;
  if (j.hard_wiki && isPortrait && isCatchallPath(match.path)) return null;
  if (j.hard_wiki && isPortrait) {
    const minScore = showBoundIdentity ? 12 : 35;
    if ((match.score || 0) < minScore) return null;
  }
  if (!Array.isArray(staticData.usedDictAssets)) staticData.usedDictAssets = [];
  if (match.id) staticData.usedDictAssets.push(match.id);
  staticData.askSent[askKey] = true;
  staticData.activeManualAsk = {
    fileId,
    segment_index,
    start,
    end,
    visual_type,
    brief: show,
    role,
    title,
    spoken,
    total,
    dict_src: match.path,
    dict_fallback_src: safeFallback(match.fallback),
    dict_asset_id: match.id,
    _manual_total: total,
    _ask_attempt: attempt,
  };
  return [{
    json: {
      ...j,
      ...ask,
      telegram_text: text,
      ask_json,
      _ask_attempt: attempt,
      _manual_total: total,
      _skip_send: true,
      _already_ready: true,
      manual_status: 'DICTIONARY',
      manual_path: match.path,
      dict_src: match.path,
      dict_fallback_src: safeFallback(match.fallback),
      dict_asset_id: match.id,
      dict_score: match.score,
      dict_index_count: DICT_INDEX.length,
      resolve_order: preferDictFirst ? 'dict_first' : 'wiki_first',
      manual_ready: true,
    },
  }];
}

function acceptWikipedia() {
  if (!(j.wiki_hit && j.wiki_image_url)) return null;
  // Never let wiki beat a show-bound identity dictionary pin.
  if (isPortrait && showBoundIdentity) return null;
  // Brand/logo: caller only reaches here after acceptDictionary missed/rejected.
  // Do NOT re-check dictMatchEarly.hit — a weak/spurious dict score must not
  // block a real Wikipedia crest (e.g. Al Hilal SFC).
  staticData.askSent[askKey] = true;
  staticData.activeManualAsk = {
    fileId,
    segment_index,
    start,
    end,
    visual_type,
    brief: show,
    role,
    title,
    spoken,
    total,
    wiki_src: j.wiki_image_url,
    wiki_page_title: j.wiki_page_title,
    _manual_total: total,
    _ask_attempt: attempt,
  };
  return [{
    json: {
      ...j,
      ...ask,
      telegram_text: text,
      ask_json,
      _ask_attempt: attempt,
      _manual_total: total,
      _skip_send: true,
      _already_ready: true,
      manual_status: 'WIKIPEDIA',
      manual_path: j.wiki_image_url,
      wiki_src: j.wiki_image_url,
      wiki_page_title: j.wiki_page_title || '',
      wiki_query: j.wiki_query || '',
      wiki_ext: j.wiki_ext || (() => {
        const u = String(j.wiki_image_url || '');
        if (/\.svg\.png/i.test(u) || /\.png/i.test(u)) return 'png';
        if (/\.jpe?g/i.test(u)) return 'jpg';
        if (/\.webp/i.test(u)) return 'webp';
        if (/\.gif/i.test(u)) return 'gif';
        if (/\.svg/i.test(u)) return 'svg';
        return 'png';
      })(),
      dict_index_count: DICT_INDEX.length,
      resolve_order: preferDictFirst ? 'dict_first' : 'wiki_first',
      manual_ready: true,
    },
  }];
}

function acceptIgn() {
  if (!(j.ign_hit && j.ign_image_url)) return null;
  if (isPortrait && showBoundIdentity) return null;
  // Game-only gate (also enforced in Resolve IGN Game Image).
  if (String(categoryId || '').toLowerCase() !== 'goodnews_gamenews') return null;
  if (!(isBrandLogo || isProduct)) return null;
  staticData.askSent[askKey] = true;
  staticData.activeManualAsk = {
    fileId,
    segment_index,
    start,
    end,
    visual_type,
    brief: show,
    role,
    title,
    spoken,
    total,
    ign_src: j.ign_image_url,
    ign_page_url: j.ign_page_url,
    _manual_total: total,
    _ask_attempt: attempt,
  };
  return [{
    json: {
      ...j,
      ...ask,
      telegram_text: text,
      ask_json,
      _ask_attempt: attempt,
      _manual_total: total,
      _skip_send: true,
      _already_ready: true,
      manual_status: 'IGN',
      manual_path: j.ign_image_url,
      ign_src: j.ign_image_url,
      ign_page_url: j.ign_page_url || '',
      ign_query: j.ign_query || '',
      ign_ext: j.ign_ext || (() => {
        const u = String(j.ign_image_url || '');
        if (/\.png/i.test(u)) return 'png';
        if (/\.jpe?g/i.test(u)) return 'jpg';
        if (/\.webp/i.test(u)) return 'webp';
        return 'jpg';
      })(),
      // Reuse wiki_ext slot so normalize SSH templates stay simple.
      wiki_ext: j.ign_ext || 'jpg',
      dict_index_count: DICT_INDEX.length,
      resolve_order: 'ign_after_wiki',
      manual_ready: true,
    },
  }];
}

function isIncidentalRegionMapBlob(blob) {
  const s = String(blob || '').toLowerCase();
  if (!/\bmaps?\b/.test(s)) return false;
  if (/\b(spaceport|launch.?site|campus|headquarters|\bhq\b|building|factory|plant|stadium|airport|seaport|harbour|harbor|facility|route|border|range)\b/.test(s)) {
    return false;
  }
  return true;
}

const incidentalMapAsk = visual_type === 'map' && isIncidentalRegionMapBlob(
  [show, j.entity_term, j.search_keyword, j.brief, ...(Array.isArray(j.queries) ? j.queries : [])].join(' '),
);
if (incidentalMapAsk) {
  return [{
    json: {
      ...j,
      ...ask,
      telegram_text: text,
      ask_json,
      _ask_attempt: attempt,
      _manual_total: total,
      _skip_send: true,
      _already_ready: true,
      manual_status: 'SKIP',
      manual_path: '',
      manual_ready: true,
      register_ok: true,
      omit_reason: 'incidental_region_map',
    },
  }];
}

if (preferDictFirst) {
  const d = acceptDictionary(dictMatchEarly);
  if (d) return d;
  const w = acceptWikipedia();
  if (w) return w;
  const ig = acceptIgn();
  if (ig) return ig;
} else {
  const w = acceptWikipedia();
  if (w) return w;
  const d = acceptDictionary(dictMatchEarly);
  if (d) return d;
  const ig = acceptIgn();
  if (ig) return ig;
}

const dictBlob = identityRequired
  ? beatBlob
  : [scriptTextEarly || loadScriptText(), beatBlob].join(' ');
let dictMatch = matchIdentityInScript(
  spoken,
  visual_type === 'logo' ? 'brand' : visual_type,
  show,
);
if (!dictMatch.hit) {
  dictMatch = matchDictionary(
    dictBlob,
    visual_type === 'logo' ? 'brand' : visual_type,
    identityRequired,
    show,
  );
}
const dictSrcRaw = safeDictPath(dictMatch.hit ? dictMatch.path : dictMatch.fallback);
const dictSrc = safeFallback(dictMatch.hit && !isCatchallPath(dictMatch.path) ? dictMatch.path : '')
  || (blockCatchallFallback ? '' : safeFallback(dictSrcRaw));

if (dictMatch.hit && dictMatch.path && !(isCatchallPath(dictMatch.path) && blockCatchallFallback) && !(j.hard_wiki && isPortrait && isCatchallPath(dictMatch.path))) {
  if (!Array.isArray(staticData.usedDictAssets)) staticData.usedDictAssets = [];
  if (dictMatch.id) staticData.usedDictAssets.push(dictMatch.id);
  staticData.askSent[askKey] = true;
  staticData.activeManualAsk = {
    fileId,
    segment_index,
    start,
    end,
    visual_type,
    brief: show,
    role,
    title,
    spoken,
    total,
    dict_src: dictMatch.path,
    dict_fallback_src: safeFallback(dictMatch.fallback),
    dict_asset_id: dictMatch.id,
    _manual_total: total,
    _ask_attempt: attempt,
  };
  return [{
    json: {
      ...j,
      ...ask,
      telegram_text: text,
      ask_json,
      _ask_attempt: attempt,
      _manual_total: total,
      _skip_send: true,
      _already_ready: true,
      manual_status: 'DICTIONARY',
      manual_path: dictMatch.path,
      dict_src: dictMatch.path,
      dict_fallback_src: safeFallback(dictMatch.fallback),
      dict_asset_id: dictMatch.id,
      dict_score: dictMatch.score,
      manual_ready: true,
    },
  }];
}

const identityHardMiss = !!(blockCatchallFallback && !dictMatch.hit);
j.dict_src = identityHardMiss ? '' : dictSrc;
j.dict_fallback_src = identityHardMiss ? '' : safeFallback(dictMatch.fallback);
j.dict_asset_id = dictMatch.id || '';
j.dict_score = dictMatch.score;
staticData.activeManualAsk = {
  ...(staticData.activeManualAsk || {}),
  dict_src: j.dict_src,
  dict_fallback_src: j.dict_fallback_src,
};

const wikiHit = !!(j.wiki_hit && j.wiki_image_url);
const ignHit = !!(j.ign_hit && j.ign_image_url);
const dictHit = !!(dictMatch.hit && dictMatch.path && !(isCatchallPath(dictMatch.path) && blockCatchallFallback));
const wikiTried = !!(
  identityRequired
  || isPlace
  || String(j.preferred_source || '') === 'wikimedia'
);
const ignTried = !!(
  String(categoryId || '').toLowerCase() === 'goodnews_gamenews'
  && (isBrandLogo || isProduct)
  && !wikiHit
);
const dictTried = !!(preferDictFirst || isBrandLogo || isPortrait || isProduct || visual_type === 'other');
const kindLabel =
  isBrandLogo ? 'logo'
    : isPortrait ? 'portrait'
      : isProduct ? 'product image'
        : isPlace ? 'place photo'
          : 'image';

function explainHitlWhy() {
  if (j.wiki_fallback_hitl) {
    const reason = String(j.wiki_reject_reason || j.normalize_reason || 'download_or_normalize').trim();
    return `WHY: Wikipedia/Commons hit failed after fetch (${reason})`;
  }
  if (j.ign_fallback_hitl) {
    const reason = String(j.ign_reject_reason || j.normalize_reason || 'download_or_normalize').trim();
    return `WHY: IGN hit failed after fetch (${reason})`;
  }
  const miss = String(j.wiki_miss_reason || j.wiki_last_error || j.ign_miss_reason || '').trim();
  if (dictTried && wikiTried && ignTried && !dictHit && !wikiHit && !ignHit) {
    return miss
      ? `WHY: ${kindLabel} not found in dictionary, Wikipedia/Commons, or IGN (${miss})`
      : `WHY: ${kindLabel} not found in dictionary, Wikipedia/Commons, or IGN`;
  }
  if (dictTried && wikiTried && !dictHit && !wikiHit) {
    return miss
      ? `WHY: ${kindLabel} not found in image dictionary or Wikipedia/Commons (${miss})`
      : `WHY: ${kindLabel} not found in image dictionary or Wikipedia/Commons`;
  }
  if (wikiTried && !wikiHit && !dictTried) {
    return miss
      ? `WHY: ${kindLabel} not found on Wikipedia/Commons (${miss})`
      : `WHY: ${kindLabel} not found on Wikipedia/Commons`;
  }
  if (dictTried && !dictHit && !wikiTried) {
    return `WHY: ${kindLabel} not found in image dictionary`;
  }
  if (dictTried && !dictHit && wikiTried && wikiHit) {
    return `WHY: ${kindLabel} not accepted from auto sources`;
  }
  if (!dictHit && !wikiHit && !ignHit) {
    return miss
      ? `WHY: ${kindLabel} not found in auto sources (${miss})`
      : `WHY: ${kindLabel} not found in auto sources`;
  }
  return `WHY: auto sources did not resolve this beat`;
}

hitl_why = explainHitlWhy();
text = buildAskText(hitl_why);
ask.hitl_why = hitl_why;
j.hitl_why = hitl_why;

if (alreadySkipped) {
  return [{
    json: {
      ...j,
      ...ask,
      telegram_text: text,
      ask_json,
      _ask_attempt: attempt,
      _manual_total: total,
      _skip_send: true,
      _already_ready: true,
      manual_status: 'SKIP',
      manual_path: '',
      manual_ready: true,
      register_ok: true,
    },
  }];
}

if (alreadyReady) {
  return [{
    json: {
      ...j,
      ...ask,
      telegram_text: text,
      ask_json,
      _ask_attempt: attempt,
      _manual_total: total,
      _skip_send: true,
      _already_ready: true,
      manual_status: 'READY',
      manual_path: completedPath,
      manual_ready: true,
    },
  }];
}

// SEGMENTATION §8.1: non-identity never escalates to HITL.
// Ambient / place filler uses vertical catchall, else skip the beat.
// Filing/doc ambient: omit — never athlete silhouette / studio catchall.
if (!blockCatchallFallback) {
  if (isDocOrFilingAmbient(show, queries, j.brief || j.spoken || '')) {
    staticData.askSent[askKey] = true;
    return [{
      json: {
        ...j,
        ...ask,
        telegram_text: text,
        ask_json,
        hitl_why: 'WHY: filing/document ambient has no crest — skip (no catchall)',
        _ask_attempt: attempt,
        _manual_total: total,
        _skip_send: true,
        _already_ready: true,
        manual_status: 'SKIP',
        manual_path: '',
        manual_ready: true,
        register_ok: true,
        omit_reason: 'doc_filing_no_catchall',
      },
    }];
  }
  const cat = CAT_MAP[categoryId] || 'tech';
  const autoPath = safeFallback(j.dict_src)
    || safeFallback(safeDictPath(CATCHALL[cat] || CATCHALL.tech));
  if (autoPath) {
    if (!Array.isArray(staticData.usedDictAssets)) staticData.usedDictAssets = [];
    staticData.askSent[askKey] = true;
    return [{
      json: {
        ...j,
        ...ask,
        telegram_text: text,
        ask_json,
        hitl_why,
        _ask_attempt: attempt,
        _manual_total: total,
        _skip_send: true,
        _already_ready: true,
        manual_status: 'AUTOFIT',
        manual_path: autoPath,
        dict_src: autoPath,
        dict_fallback_src: autoPath,
        auto_resolve: 'ambient_catchall',
        manual_ready: true,
      },
    }];
  }
  staticData.askSent[askKey] = true;
  return [{
    json: {
      ...j,
      ...ask,
      telegram_text: text,
      ask_json,
      hitl_why,
      _ask_attempt: attempt,
      _manual_total: total,
      _skip_send: true,
      _already_ready: true,
      manual_status: 'SKIP',
      manual_path: '',
      manual_ready: true,
      register_ok: true,
      omit_reason: 'ambient_no_source',
    },
  }];
}

if (identityRequired && !j.wiki_hit) {
  const plannerGarbage =
    !candidates.length || candidates.every((c) => isGarbageShowLabel(c));
  const cat = CAT_MAP[categoryId] || 'tech';
  const softSite = isBrandLogo && isSoftSiteBrandShow(show);
  const autoPath = (blockCatchallFallback && !softSite)
    ? ''
    : safeFallback(safeDictPath(CATCHALL[cat] || CATCHALL.tech));
  if ((plannerGarbage || softSite) && autoPath && (dictMatch.score || 0) < 10) {
    if (!Array.isArray(staticData.usedDictAssets)) staticData.usedDictAssets = [];
    staticData.askSent[askKey] = true;
    return [{
      json: {
        ...j,
        ...ask,
        telegram_text: text,
        ask_json,
        hitl_why: softSite
          ? 'WHY: obscure wiki/forum site has no crest — autofit (not historical same-acronym badge)'
          : hitl_why,
        _ask_attempt: attempt,
        _manual_total: total,
        _skip_send: true,
        _already_ready: true,
        manual_status: 'AUTOFIT',
        manual_path: autoPath,
        dict_src: autoPath,
        dict_fallback_src: autoPath,
        auto_resolve: softSite ? 'soft_site_autofit' : 'garbage_planner_autofit',
        manual_ready: true,
      },
    }];
  }
  if (softSite) {
    // No catchall available — omit rather than HITL for a non-crest site.
    staticData.askSent[askKey] = true;
    return [{
      json: {
        ...j,
        ...ask,
        telegram_text: text,
        ask_json,
        hitl_why: 'WHY: obscure wiki/forum site has no crest — skip',
        _ask_attempt: attempt,
        _manual_total: total,
        _skip_send: true,
        _already_ready: true,
        manual_status: 'SKIP',
        manual_path: '',
        manual_ready: true,
        register_ok: true,
        omit_reason: 'soft_site_no_crest',
      },
    }];
  }
}

// Identity/hard miss: Telegram notice only, then skip/autofit — never Wait for a reply.
if (alreadySent) {
  staticData.askSent[askKey] = true;
  return [{
    json: {
      ...j,
      ...ask,
      telegram_text: text,
      ask_json,
      hitl_why,
      _ask_attempt: attempt,
      _manual_total: total,
      _skip_send: true,
      _already_ready: true,
      manual_status: 'SKIP',
      manual_path: '',
      manual_ready: true,
      register_ok: true,
      omit_reason: 'image_miss_notice_already_sent',
    },
  }];
}

staticData.askSent[askKey] = true;

const cat = CAT_MAP[categoryId] || 'tech';
let missStatus = identityRequired ? 'SKIP' : 'AUTOFIT';
let missPath = '';
if (missStatus === 'AUTOFIT') {
  missPath =
    safeFallback(j.dict_src) ||
    safeFallback(safeDictPath(CATCHALL[cat] || CATCHALL.tech)) ||
    '';
  if (!missPath) missStatus = 'SKIP';
}
text = buildMissNoticeText(hitl_why, missStatus);
ask.hitl_why = hitl_why;
ask.miss_action = missStatus;

return [
  {
    json: {
      ...j,
      ...ask,
      telegram_text: text,
      ask_json: JSON.stringify(ask),
      hitl_why,
      _ask_attempt: attempt,
      _manual_total: total,
      _notice_skip: true,
      manual_status: missStatus,
      manual_path: missPath,
      dict_src: missPath || j.dict_src || '',
      dict_fallback_src: missPath || j.dict_fallback_src || '',
      manual_ready: true,
      register_ok: missStatus === 'SKIP',
      omit_reason: missStatus === 'SKIP' ? 'image_miss_notice_skip' : '',
      auto_resolve: missStatus === 'AUTOFIT' ? 'miss_notice_autofit' : '',
    },
    binary: {
      data: await this.helpers.prepareBinaryData(
        Buffer.from(JSON.stringify(ask), 'utf8'),
        'current.json',
        'application/json',
      ),
    },
  },
];
