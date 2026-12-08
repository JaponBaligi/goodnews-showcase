// Parse Visual Segments - deterministic stages 8-13 of n8n/config/SEGMENTATION.md.
//
// Owns: consolidation, dedup pools, scoring, budget, diversity, word-anchored pacing,
// coverage, outcome reporting.
// Does NOT: classify, plan, invent claims, or name any entity.
//
// Source of truth is this file. It is injected into the workflow JSON by
// agent-notes/build-nodes.js. Do not hand-edit the copy inside content-agent.json.
//
// Structured as pure functions over an explicit context so the allocator is testable
// outside n8n (see agent-notes/test-allocator.js). The n8n wrapper is the last block.

'use strict';

// ---------------------------------------------------------------- asset class mapping

// Legacy field vocabulary the downstream sourcing tiers already understand.
// Keys are spec asset classes (SEGMENTATION.md section 1); values map onto the
// visual_type / preferred_source pair the image tiers branch on.
const ASSET_MAP = {
  LOGO: { visual_type: 'brand', preferred_source: 'logo', hard_wiki: false },
  MAP: { visual_type: 'map', preferred_source: 'wikimedia', hard_wiki: true },
  PHOTO_PERSON: { visual_type: 'portrait', preferred_source: 'wikimedia', hard_wiki: true },
  PHOTO_PLACE: { visual_type: 'landmark', preferred_source: 'wikimedia', hard_wiki: false },
  PHOTO_PRODUCT: { visual_type: 'product', preferred_source: 'dictionary', hard_wiki: false },
  PHOTO_GENERIC: { visual_type: 'other', preferred_source: 'dictionary', hard_wiki: false },
};

// Asset classes with no generator in this pipeline yet. Candidates are still produced
// and reported so the gap is visible; they resolve to NO_ELIGIBILITY.
const UNSUPPORTED_ASSET_CLASSES = new Set(['CHART', 'MOCKUP']);

const IDENTITY_SUBTYPES = new Set(['PERSON', 'ORG', 'PRODUCT']);

// SEGMENTATION.md section 13.
const OUTCOME = {
  SELECTED: 'SELECTED',
  SAFETY_BLOCKED: 'SAFETY_BLOCKED',
  NO_ELIGIBILITY: 'NO_ELIGIBILITY',
  BUDGET_REJECTED: 'BUDGET_REJECTED',
  HITL_PENDING: 'HITL_PENDING',
};

function assetProfile(candidate) {
  const assetClass = String(candidate.asset_class || '').toUpperCase();
  const subtype = String(candidate.subtype || '').toUpperCase();
  if (assetClass === 'LOGO') return ASSET_MAP.LOGO;
  if (assetClass === 'MAP') return ASSET_MAP.MAP;
  if (assetClass === 'PHOTO') {
    if (subtype === 'PERSON') return ASSET_MAP.PHOTO_PERSON;
    if (subtype === 'PLACE') return ASSET_MAP.PHOTO_PLACE;
    if (subtype === 'PRODUCT') return ASSET_MAP.PHOTO_PRODUCT;
    return ASSET_MAP.PHOTO_GENERIC;
  }
  return null;
}

function poolOf(candidate) {
  return String(candidate.asset_class || 'PHOTO').toUpperCase();
}

// ------------------------------------------------------------------------- plan input

function parsePlan(raw) {
  const text = String(raw || '').trim();
  if (!text) {
    throw new Error('Plan Visual Segments returned empty output');
  }
  const match = text.match(/\{[\s\S]*\}/);
  if (!match) {
    throw new Error('Plan Visual Segments output contains no JSON object');
  }
  let plan;
  try {
    plan = JSON.parse(match[0]);
  } catch (e) {
    throw new Error(`Plan Visual Segments output is not valid JSON: ${e.message}`);
  }
  if (!Array.isArray(plan.segments) || !plan.segments.length) {
    throw new Error('Plan Visual Segments output has no segments');
  }
  return plan;
}

// --------------------------------------------------------------------- word anchoring

// Flatten ASR segments into one ordered word list. faster-whisper is configured with
// word_timestamps=True, so words[] is present; segment edges are the fallback.
function flattenWords(asr) {
  const words = [];
  for (const seg of (asr && asr.segments) || []) {
    const segStart = Number(seg.start) || 0;
    const segEnd = Number(seg.end) || segStart;
    const list = Array.isArray(seg.words) ? seg.words : [];
    if (!list.length) {
      words.push({ word: String(seg.text || '').trim(), start: segStart, end: segEnd, synthetic: true });
      continue;
    }
    for (const w of list) {
      const start = Number(w.start);
      const end = Number(w.end);
      words.push({
        word: String(w.word || '').trim(),
        start: Number.isFinite(start) ? start : segStart,
        end: Number.isFinite(end) ? end : segEnd,
        synthetic: false,
      });
    }
  }
  return words;
}

function normalizeToken(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/[^a-z0-9']+/g, '');
}

// Monotonic forward scan: segments arrive in spoken order, so each anchor is searched
// only at or after the previous anchor. This disambiguates repeated words without
// asking the planner to invent timestamps.
//
// Cap forward jumps only for repeated phrases. Planner sometimes emits a repeated-name
// beat (e.g. second "Blue Moon") before later-spoken unique entities (Chromium,
// Windows…). Matching that repeat to its late occurrence advances the cursor past the
// mid-story and orphans every subsequent anchor (ddcciemq: Proofpoint held ~28s).
// Unique anchors may sit arbitrarily far ahead — do not cap those.
function phraseMatchAt(words, i, tokens) {
  for (let k = 0; k < tokens.length; k += 1) {
    const candidate = words[i + k];
    if (!candidate || normalizeToken(candidate.word) !== tokens[k]) return false;
  }
  return true;
}

function countPhraseFrom(words, startIdx, tokens) {
  let n = 0;
  for (let i = startIdx; i < words.length; i += 1) {
    if (phraseMatchAt(words, i, tokens)) n += 1;
  }
  return n;
}

function phraseExistsBefore(words, endIdx, tokens) {
  for (let i = 0; i < endIdx; i += 1) {
    if (phraseMatchAt(words, i, tokens)) return true;
  }
  return false;
}

function anchorSegments(segments, words, snapWindow, maxJumpSeconds) {
  let cursor = 0;
  const anchored = [];
  const maxJump = Math.max(0, Number(maxJumpSeconds));
  const jumpCap = Number.isFinite(maxJump) && maxJump > 0 ? maxJump : 8;

  for (const seg of segments) {
    const phrase = String(seg.anchor_word || seg.anchor || '').trim();
    const tokens = phrase.split(/\s+/).map(normalizeToken).filter(Boolean);
    let foundAt = -1;

    if (tokens.length) {
      // Repeat = already passed an occurrence, or more than one still ahead.
      const isRepeat = phraseExistsBefore(words, cursor, tokens)
        || countPhraseFrom(words, cursor, tokens) > 1;
      for (let i = cursor; i < words.length; i += 1) {
        if (!phraseMatchAt(words, i, tokens)) continue;
        if (isRepeat) {
          const cursorStart = words[cursor] ? Number(words[cursor].start) || 0 : 0;
          const jump = (Number(words[i].start) || 0) - cursorStart;
          if (jump > jumpCap) break;
        }
        foundAt = i;
        break;
      }
    }

    let start;
    let anchorMethod;
    if (foundAt >= 0) {
      start = words[foundAt].start;
      anchorMethod = 'word';
      cursor = foundAt + Math.max(1, tokens.length);
    } else {
      // Fallback: the planner's own hint, snapped to the nearest word edge.
      const hint = Number(seg.anchor_time);
      const base = Number.isFinite(hint) ? hint : (words[cursor] ? words[cursor].start : 0);
      start = snapToWordEdge(base, words, snapWindow);
      anchorMethod = Number.isFinite(hint) ? 'hint' : 'sequence';
      if (words[cursor]) cursor += 1;
    }

    anchored.push({
      ...seg,
      anchor_index: foundAt,
      anchor_method: anchorMethod,
      start: Math.max(0, Number(start) || 0),
    });
  }

  return anchored.sort((a, b) => a.start - b.start);
}

function snapToWordEdge(target, words, snapWindow) {
  const t = Number(target) || 0;
  const window = Number(snapWindow) || 0.12;
  let best = t;
  let bestDist = window + 1;
  for (const w of words) {
    for (const edge of [w.start, w.end]) {
      const d = Math.abs(edge - t);
      if (d <= window && d < bestDist) {
        bestDist = d;
        best = edge;
      }
    }
  }
  return best;
}

function wordIndexAt(time, words) {
  let idx = 0;
  for (let i = 0; i < words.length; i += 1) {
    if (words[i].start <= time) idx = i;
    else break;
  }
  return idx;
}

// ------------------------------------------------------------- stage 5-7 consequences

function safetyBlocked(seg) {
  const flag = String(seg.safety || '').toUpperCase();
  return flag === 'BLOCK' || flag === 'BLOCKED' || seg.safety_blocked === true;
}

function modifiersOf(seg) {
  const raw = Array.isArray(seg.modifiers) ? seg.modifiers : [];
  return new Set(raw.map((m) => String(m || '').toUpperCase()));
}

// ------------------------------------------------- stage 5: candidate materialisation

function buildCandidates(anchoredSegments) {
  const candidates = [];

  anchoredSegments.forEach((seg, segOrder) => {
    if (safetyBlocked(seg)) return;

    const mods = modifiersOf(seg);
    const entity = seg.entity || {};
    const list = Array.isArray(seg.candidates) ? seg.candidates : [];

    list.forEach((cand, i) => {
      const subtype = String(cand.subtype || entity.subtype || '').toUpperCase();
      const assetClass = String(cand.asset_class || '').toUpperCase();
      const queries = (Array.isArray(cand.queries) ? cand.queries : [])
        .map((q) => String(q || '').trim())
        .filter(Boolean)
        .slice(0, 3);

      candidates.push({
        candidate_id: `${seg.id || `s${segOrder + 1}`}_c${i + 1}`,
        segment_id: String(seg.id || `s${segOrder + 1}`),
        segment_order: segOrder,
        start: seg.start,
        anchor_method: seg.anchor_method,
        class: String(cand.class || '').toUpperCase(),
        subtype,
        asset_class: assetClass,
        pool: poolOf(cand),
        entity_name: String(cand.entity_name || entity.name || '').trim(),
        event: String(seg.event || '').trim().toLowerCase(),
        queries,
        brand_domain: String(cand.brand_domain || '')
          .trim()
          .toLowerCase()
          .replace(/^https?:\/\//, '')
          .split('/')[0],
        relation_role: String((seg.relations || {}).role || '').toLowerCase(),
        relation_verb: String((seg.relations || {}).verb_type || '').toLowerCase(),
        superlative: !!(seg.relations || {}).superlative,
        valence: String((seg.relations || {}).valence || '').toUpperCase(),
        modifiers: [...mods],
        central: !!seg.central,
        outcome: null,
        reason: '',
      });
    });
  });

  return candidates;
}

// -------------------------------------------------------------- stage 6: consolidation

// Merge candidates sharing entity + event + subtype. All three are required: the same
// entity in two different events stays separate, and LOGO vs PHOTO of one entity stays
// separate because the key includes asset class via the pool.
function consolidate(candidates) {
  const byKey = new Map();
  const merges = [];

  for (const cand of candidates) {
    const key = [
      cand.entity_name.toLowerCase(),
      cand.event,
      cand.subtype,
      cand.pool,
    ].join('|');

    if (!cand.entity_name) {
      byKey.set(`${key}|${cand.candidate_id}`, cand);
      continue;
    }

    const prev = byKey.get(key);
    if (!prev) {
      byKey.set(key, cand);
      continue;
    }
    prev.spans = (prev.spans || [prev.start]).concat([cand.start]);
    merges.push({ kept: prev.candidate_id, merged: cand.candidate_id, key });
  }

  return { candidates: [...byKey.values()], merges };
}

// ------------------------------------------------------------------- stage 7: dedup

// Per pool. PHOTO and CHART are separate namespaces, so a photo of a subject never
// eliminates a chart about the same subject.
function dedupByPool(candidates, maxPerVisual) {
  const seen = new Map();
  const kept = [];

  for (const cand of candidates.slice().sort((a, b) => a.start - b.start)) {
    const key = `${cand.pool}|${cand.entity_name.toLowerCase() || cand.queries[0] || cand.candidate_id}`;
    const count = seen.get(key) || 0;
    if (count >= Math.max(1, Number(maxPerVisual) || 3)) {
      cand.outcome = OUTCOME.BUDGET_REJECTED;
      cand.reason = 'reuse_cap';
      kept.push(cand);
      continue;
    }
    seen.set(key, count + 1);
    kept.push(cand);
  }

  return kept;
}

// ------------------------------------------------------------------ stage 8: scoring

// Evidentiary priority. Ranks only; never deletes. SEGMENTATION.md section 9.2.
function scoreCandidate(cand) {
  let score = 0;

  // 1. identity specificity
  if (IDENTITY_SUBTYPES.has(cand.subtype)) score += 50;
  else if (cand.subtype === 'PLACE') score += 30;
  else if (cand.class === 'ATTRIBUTION') score += 40;
  else if (cand.class === 'DATA') score += 25;
  else if (cand.class === 'SCENE') score += 15;
  else score += 5;

  // 2. tier confidence
  const profile = assetProfile(cand);
  if (profile) {
    if (profile.preferred_source === 'logo') score += 12;
    else if (profile.preferred_source === 'dictionary') score += 10;
    else if (profile.preferred_source === 'wikimedia') score += 6;
  }

  // 3. claim centrality
  if (cand.central) score += 10;

  // 4. relation role
  if (cand.relation_role === 'subject') score += 6;
  else if (cand.relation_role === 'object') score += 2;

  // 5. asset class fit
  if (cand.class === 'ENTITY' && (cand.asset_class === 'LOGO' || cand.asset_class === 'PHOTO')) score += 4;
  if (cand.class === 'DATA' && cand.asset_class === 'PHOTO') score += 4;

  // Modifier effects (section 7).
  if (cand.modifiers.includes('MEMORIAL')) score += 1000;
  if (cand.modifiers.includes('HYPOTHETICAL')) score -= 8;
  if (cand.modifiers.includes('CAVEAT')) score -= 4;

  // Sport transfer: keep club crest through pacing vs dense player/seller beats.
  if (cand.sport_transfer_team_logo && String(cand.asset_class || '').toUpperCase() === 'LOGO') {
    score += 28;
  }

  return score;
}

function isMemorial(cand) {
  return cand.modifiers.includes('MEMORIAL');
}

// ------------------------------------------------------------------- stage 9: budget

function budgetLimit(storyType, budgetConfig, segmentCount) {
  const type = String(storyType || 'NEWS').toUpperCase();
  const cfg = (budgetConfig || {})[type] || {};
  if (cfg.per_claim) return Infinity;
  if (Number.isFinite(cfg.per_item)) return segmentCount * Number(cfg.per_item) + Number(cfg.frame || 0);
  if (Number.isFinite(cfg.per_step)) return segmentCount * Number(cfg.per_step);
  return Infinity;
}

// Same-segment ORG/LOGO loses to PLACE: narrator is talking about the site, not the mark.
function applyPlaceOverridesLogo(candidates) {
  const placeSegs = new Set(
    candidates
      .filter((c) => !c.outcome && String(c.subtype || '').toUpperCase() === 'PLACE')
      .map((c) => c.segment_id),
  );
  if (!placeSegs.size) return candidates;
  for (const cand of candidates) {
    if (cand.outcome) continue;
    if (!placeSegs.has(cand.segment_id)) continue;
    if (String(cand.subtype || '').toUpperCase() !== 'ORG') continue;
    if (String(cand.asset_class || '').toUpperCase() !== 'LOGO') continue;
    cand.outcome = OUTCOME.BUDGET_REJECTED;
    cand.reason = 'place_claim_overrides_logo';
  }
  return candidates;
}

// Named people must never stay on the LOGO path. Attribution outlets keep LOGO;
// personal names (First Last) coerce to PERSON/PHOTO so dictionary/wiki portrait
// tiers can resolve them.
const ORGISH_NAME = /\b(inc|ltd|llc|corp|plc|gmbh|ag|company|group|news|times|post|reuters|bbc|cnn|agency|authority|commission|ministry|department|university|college|club|fc|afc|bank|studio|labs?|technologies|systems|software|media|press|journal|magazine|weekly|daily|network|broadcast|wire|service)\b/i;

function looksLikePersonalName(name) {
  const raw = String(name || '').trim();
  if (!raw || /\d/.test(raw) || ORGISH_NAME.test(raw)) return false;
  const parts = raw
    .replace(/[^a-zA-Z\s'.-]/g, ' ')
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length < 2 || parts.length > 4) return false;
  return parts.every((p) => /^[A-Za-z][A-Za-z'.-]{1,}$/.test(p));
}

function personNameFromLogoCandidate(cand) {
  const primary = String(cand.entity_name || '').trim();
  if (looksLikePersonalName(primary)) return primary;
  for (const q of cand.queries || []) {
    const cleaned = String(q || '')
      .replace(/\b(logo|crest|wordmark|badge|emblem)\b/gi, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (looksLikePersonalName(cleaned)) return cleaned;
  }
  return '';
}

function applyPersonOverridesLogo(candidates) {
  const personCue = /\b(journalist|reporter|correspondent|columnist|author|editor|photographer|anchor|presenter)\b/i;
  for (const cand of candidates) {
    if (cand.outcome) continue;
    if (String(cand.asset_class || '').toUpperCase() !== 'LOGO') continue;
    if (cand.brand_domain) continue;
    const cls = String(cand.class || '').toUpperCase();
    const subtype = String(cand.subtype || '').toUpperCase();
    const blob = [cand.entity_name, ...(cand.queries || [])].join(' ');
    // Only correct person-shaped logo mistakes. Leave real ORG logos alone
    // (two-word brands like "Hugging Face" must stay LOGO).
    if (cls !== 'ATTRIBUTION' && subtype !== 'PERSON' && !personCue.test(blob)) continue;
    const person = personNameFromLogoCandidate(cand);
    if (!person) continue;
    cand.class = 'ENTITY';
    cand.subtype = 'PERSON';
    cand.asset_class = 'PHOTO';
    cand.pool = 'PHOTO';
    cand.entity_name = person;
    cand.queries = [
      person,
      ...((cand.queries || [])
        .map((q) => String(q || '').replace(/\b(logo|crest|wordmark|badge|emblem)\b/gi, ' ').replace(/\s+/g, ' ').trim())
        .filter((q) => q && q.toLowerCase() !== person.toLowerCase())),
    ].slice(0, 3);
    cand.reason = 'person_overrides_logo';
  }
  return candidates;
}

// "Blizzard employees" / "laid-off Blizzard workers" must mute-test as Blizzard LOGO,
// not anonymous worker PHOTO that gets autofit-omitted so Microsoft extends over the
// opening (yjkapc10).
const LABOR_ROLE = /\b(employees?|workers?|staff|workforce|subsidiary|bargaining)\b/i;
const LABOR_SKIP_ORG = /^(the|a|an|any|laid|off|union|game|studio|hybrid|remote|industry|first|us|u\.s)$/i;

function extractEmployerOrgName(blob) {
  const s = String(blob || '').replace(/\s+/g, ' ').trim();
  if (!s || !LABOR_ROLE.test(s)) return '';
  // Prefer Title-Case org immediately before the labor noun so a joined blob
  // ("Blizzard employees Blizzard employees union") cannot greedily swallow
  // "employees Blizzard" into a fake personal name (yjkapc10).
  const titled = s.match(
    /\b((?:[A-Z][\w&.-]{1,}(?:\s+[A-Z][\w&.-]{1,}){0,2}))\s+(?:employees?|workers?|staff|workforce|subsidiary|bargaining)\b/,
  );
  const single = s.match(
    /\b([A-Za-z][\w&.-]{2,})\s+(?:employees?|workers?|staff|workforce|subsidiary|bargaining)\b/i,
  );
  const raw = (titled && titled[1]) || (single && single[1]) || '';
  const parts = String(raw)
    .split(/\s+/)
    .filter((p) => p && !LABOR_SKIP_ORG.test(p) && !LABOR_ROLE.test(p));
  if (!parts.length) return '';
  const org = parts.join(' ').trim();
  if (org.length < 3 || looksLikePersonalName(org)) return '';
  return org;
}

function applyEmployerLaborToLogo(candidates) {
  for (const cand of candidates) {
    if (cand.outcome) continue;
    if (
      String(cand.asset_class || '').toUpperCase() === 'LOGO'
      && String(cand.subtype || '').toUpperCase() === 'ORG'
    ) {
      continue;
    }
    const blob = [cand.entity_name, ...(cand.queries || [])].join(' ');
    const org = extractEmployerOrgName(blob);
    if (!org) continue;
    cand.class = 'ENTITY';
    cand.subtype = 'ORG';
    cand.asset_class = 'LOGO';
    cand.pool = 'LOGO';
    cand.entity_name = org;
    cand.central = true;
    cand.queries = [
      `${org} logo`,
      org,
      ...((cand.queries || []).filter((q) => !LABOR_ROLE.test(String(q || '')))),
    ].filter(Boolean).slice(0, 3);
    cand.reason = 'employer_labor_to_logo';
  }
  return candidates;
}

// Named person's license/passport/ID is never the SHOW. Coerce to that person's portrait.
const PERSONAL_ID_DOC = /\b((?:driver'?s?\s+)?(?:license|licence)|passport|id\s*card|identity\s*card|medical\s*card|national\s*id|birth\s*certificate|social\s*security(?:\s*card)?)\b/i;

function personNameFromIdDocBlob(s) {
  const raw = String(s || '').trim();
  if (!raw || !PERSONAL_ID_DOC.test(raw)) return '';
  const cleaned = raw
    .replace(PERSONAL_ID_DOC, ' ')
    .replace(/\b(scan|copy|photo|image|document|card|of|the|a|an)\b/gi, ' ')
    .replace(/'s\b/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (looksLikePersonalName(cleaned)) return cleaned;
  return '';
}

function applyPersonOverridesIdDocument(candidates) {
  for (const cand of candidates) {
    if (cand.outcome) continue;
    let person = '';
    for (const blob of [cand.entity_name, ...(cand.queries || [])]) {
      person = personNameFromIdDocBlob(blob);
      if (person) break;
    }
    if (!person) continue;
    cand.class = 'ENTITY';
    cand.subtype = 'PERSON';
    cand.asset_class = 'PHOTO';
    cand.pool = 'PHOTO';
    cand.entity_name = person;
    const surname = person.split(/\s+/).filter(Boolean).slice(-1)[0] || '';
    cand.queries = [person, `${person} portrait`, surname].filter(Boolean).slice(0, 3);
    cand.reason = 'person_overrides_id_document';
  }
  return candidates;
}

function looksLikeSquadOrMatchScene(cand) {
  const blob = [cand.entity_name, ...(cand.queries || [])].join(' ').toLowerCase();
  if (!/\b(players?|team|squad|line[- ]?up|matchday|\bmatch\b)\b/.test(blob)) return false;
  if (/\b(logo|crest|wordmark|portrait)\b/.test(blob)) return false;
  return true;
}

function looksLikeTransferEconomics(cand) {
  const blob = [
    cand.event,
    cand.relation_verb,
    cand.entity_name,
    ...(cand.queries || []),
  ].join(' ').toLowerCase();
  return /\b(transfer|fee|sale|sold|selling|outgoing|valuation|biggest sale|record sale|record outgoing)\b/.test(blob);
}

function looksLikeSportTransferContext(cand) {
  const blob = [
    cand.event,
    cand.relation_verb,
    cand.entity_name,
    ...(cand.queries || []),
  ].join(' ').toLowerCase();
  return /\b(transfer|fee|sale|sold|selling|signing|signed|outgoing|incoming|loan|moved?|joining|joined|valuation|biggest sale|record sale|record outgoing)\b/.test(blob);
}

// Players / squad / lineup / match as the spoken object — not bare "team" / club topic.
function looksLikeExplicitSquadClaim(cand) {
  const blob = [cand.entity_name, ...(cand.queries || []), cand.event].join(' ').toLowerCase();
  if (/\b(logo|crest|wordmark|badge)\b/.test(blob)) return false;
  return /\b(players?|squad|line[- ]?ups?|matchday|\bmatch\b|starting xi|first[- ]?xi)\b/.test(blob);
}

function clubNameFromTeamBlob(raw) {
  let s = String(raw || '').replace(/\s+/g, ' ').trim();
  // Strip group descriptors; keep bare "Club" inside names (e.g. Buy Club, Athletic Club).
  s = s.replace(/\b(football|soccer)\s+(team|club|side)\b/gi, ' ');
  s = s.replace(/\b(players?|squad|line[- ]?ups?|matchday|matches|\bfc\b|team|side|starting xi|first[- ]?xi)\b/gi, ' ');
  return s.replace(/\s+/g, ' ').trim();
}

function planHasSportTransfer(candidates) {
  return candidates.some((c) => !c.outcome && looksLikeSportTransferContext(c));
}

// Buyer squad / match SCENE on a sale-fee / record-outgoing clause fails the mute test.
function applySquadSceneOnTransferEconomics(candidates) {
  for (const cand of candidates) {
    if (cand.outcome) continue;
    const cls = String(cand.class || '').toUpperCase();
    if (cls !== 'SCENE' && cls !== 'CONTEXTUAL') continue;
    if (!looksLikeSquadOrMatchScene(cand)) continue;
    if (!looksLikeTransferEconomics(cand)) continue;
    cand.outcome = OUTCOME.NO_ELIGIBILITY;
    cand.reason = 'squad_scene_on_transfer_economics';
  }
  return candidates;
}

// Sport transfer story: club-as-topic -> LOGO; explicit squad PHOTO marked for wiki+HITL.
function applySportTransferTeamToLogo(candidates) {
  if (!planHasSportTransfer(candidates)) return candidates;
  for (const cand of candidates) {
    if (cand.outcome) continue;
    const subtype = String(cand.subtype || '').toUpperCase();
    const asset = String(cand.asset_class || '').toUpperCase();
    const cls = String(cand.class || '').toUpperCase();

    if (looksLikeExplicitSquadClaim(cand)) {
      cand.sport_transfer_squad = true;
      continue;
    }

    if (asset === 'LOGO' && subtype === 'ORG') {
      cand.sport_transfer_team_logo = true;
      continue;
    }

    const teamTopic = subtype === 'ORG'
      || looksLikeSquadOrMatchScene(cand)
      || /\b(team|club)\b/i.test(String(cand.entity_name || ''));
    if (!teamTopic) continue;

    const coerce = asset === 'PHOTO'
      || cls === 'SCENE'
      || cls === 'CONTEXTUAL'
      || cls === 'DATA';
    if (!coerce) continue;

    const name = clubNameFromTeamBlob(cand.entity_name || (cand.queries || [])[0] || '');
    if (!name || name.length < 2) continue;

    cand.class = 'ENTITY';
    cand.subtype = 'ORG';
    cand.asset_class = 'LOGO';
    cand.pool = 'LOGO';
    cand.entity_name = name;
    cand.queries = [`${name} logo`, `${name} crest`, `${name} football badge`].slice(0, 3);
    cand.sport_transfer_team_logo = true;
    cand.reason = 'sport_transfer_team_to_logo';
  }
  return candidates;
}

// "{region} map" / "{region} cities map" is a setting, not a geography claim.
// Keep MAP when the queries name a site (spaceport, campus, route, border, …).
function isIncidentalRegionMap(cand) {
  if (String(cand.asset_class || '').toUpperCase() !== 'MAP') return false;
  return isIncidentalRegionMapBlob(
    [...(cand.queries || []), cand.entity_name].join(' '),
  );
}

function isIncidentalRegionMapBlob(blob) {
  const s = String(blob || '').toLowerCase();
  if (!/\bmaps?\b/.test(s)) return false;
  if (/\b(spaceport|launch.?site|campus|headquarters|\bhq\b|building|factory|plant|stadium|airport|seaport|harbour|harbor|facility|route|border|range)\b/.test(s)) {
    return false;
  }
  return true;
}

function applyBudget(candidates, storyType, budgetConfig) {
  const segmentCount = new Set(candidates.map((c) => c.segment_id)).size;
  const limit = budgetLimit(storyType, budgetConfig, segmentCount);

  // Eligibility first: unsupported asset classes never consume budget.
  for (const cand of candidates) {
    if (cand.outcome) continue;
    if (UNSUPPORTED_ASSET_CLASSES.has(cand.asset_class)) {
      cand.outcome = OUTCOME.NO_ELIGIBILITY;
      cand.reason = 'unsupported_asset_class';
      continue;
    }
    if (!assetProfile(cand)) {
      cand.outcome = OUTCOME.NO_ELIGIBILITY;
      cand.reason = 'unknown_asset_class';
      continue;
    }
    if (!cand.queries.length) {
      cand.outcome = OUTCOME.NO_ELIGIBILITY;
      cand.reason = 'no_queries';
      continue;
    }
    if (isIncidentalRegionMap(cand)) {
      cand.outcome = OUTCOME.NO_ELIGIBILITY;
      cand.reason = 'incidental_region_map';
    }
  }

  const live = candidates.filter((c) => !c.outcome);

  // One asset per segment: highest score wins, losers are budget rejections.
  const bySegment = new Map();
  for (const cand of live) {
    const prev = bySegment.get(cand.segment_id);
    if (!prev || cand.score > prev.score) bySegment.set(cand.segment_id, cand);
  }
  for (const cand of live) {
    if (bySegment.get(cand.segment_id) !== cand) {
      cand.outcome = OUTCOME.BUDGET_REJECTED;
      cand.reason = 'segment_already_covered';
    }
  }

  if (!Number.isFinite(limit)) return candidates;

  const winners = [...bySegment.values()].sort((a, b) => b.score - a.score);
  winners.forEach((cand, i) => {
    if (isMemorial(cand)) return; // exempt, section 7.4
    if (i >= limit) {
      cand.outcome = OUTCOME.BUDGET_REJECTED;
      cand.reason = 'story_type_limit';
    }
  });

  return candidates;
}

// ---------------------------------------------------------------- stage 10: diversity

// Measured on the asset class sequence, so three consecutive PHOTO beats trigger even
// when they come from different dedup pools.
function applyDiversity(candidates, maxConsecutive) {
  const cap = Math.max(1, Number(maxConsecutive) || 2);
  const selected = candidates
    .filter((c) => !c.outcome)
    .sort((a, b) => a.start - b.start);

  let run = 0;
  let runClass = null;
  const reselections = [];

  for (const cand of selected) {
    if (isMemorial(cand)) {
      run = 0;
      runClass = null;
      continue;
    }
    if (cand.asset_class === runClass) run += 1;
    else {
      runClass = cand.asset_class;
      run = 1;
    }
    if (run > cap) {
      const alternative = candidates.find(
        (c) => c.segment_id === cand.segment_id
          && c !== cand
          && c.outcome === OUTCOME.BUDGET_REJECTED
          && c.reason === 'segment_already_covered'
          && c.asset_class !== cand.asset_class
          && assetProfile(c),
      );
      if (alternative) {
        alternative.outcome = null;
        alternative.reason = '';
        cand.outcome = OUTCOME.BUDGET_REJECTED;
        cand.reason = 'diversity_reselect';
        reselections.push({ from: cand.candidate_id, to: alternative.candidate_id });
        runClass = alternative.asset_class;
        run = 1;
      } else {
        // No alternative exists; keep the asset rather than leave the beat empty.
        cand.diversity_penalty = true;
        run = cap;
      }
    }
  }

  return { candidates, reselections };
}

// ------------------------------------------------------- stage 11: pacing (word gap)

// Runs last, on survivors only.
//
// A beat must stay on the words that justify it. An earlier version enforced the word
// gap by pushing each crowded beat forward and then measuring the next beat against
// that displaced position, so error accumulated down the timeline: in execution 9926
// nine entities named across 13s drifted progressively until a portrait landed 4s late,
// on a different entity's name.
//
// So displacement is now bounded by maxDriftSeconds, which is small enough to be
// imperceptible. When the gap cannot be met within that bound, the lower-scoring beat is
// dropped instead. Showing fewer images on the right words beats showing all of them on
// the wrong ones. Placement is decided highest score first so that drops land on the
// weakest claims, not merely the latest ones.
// minBeatSeconds is the floor on how long an asset stays on screen. The word gap alone
// is a poor proxy for it: at three words a beat can last 0.74s, which reads as a flash
// rather than an image (execution 9928 showed a correctly chosen, correctly placed club
// crest that nobody could register). A beat that cannot hold for this long loses to its
// neighbour instead of being squeezed in.
//
// Brand / ORG logo lists are the exception: narrators name firms in rapid succession
// ("DeepSeek, Moonshot, Alibaba…"). Default gap/hold then drops half the logos
// (pacing_crowded). Compact logo pacing keeps identity LOGOs on their own words with a
// shorter hold; fillers still use the normal gap and lose first.
// Same for named PRODUCT marks (Chrome + Edge as PHOTO — planner default — uzhy1mkn).
function isIdentityLogo(cand) {
  const asset = String(cand.asset_class || '').toUpperCase();
  const subtype = String(cand.subtype || '').toUpperCase();
  const cls = String(cand.class || '').toUpperCase();
  if (asset === 'LOGO') {
    // ORG/ATTRIBUTION: firm lists. PRODUCT: OS/browser version lists.
    // PLACE: national flag / emblem marks spoken as government identity.
    return subtype === 'ORG' || subtype === 'PRODUCT' || subtype === 'PLACE'
      || cls === 'ATTRIBUTION';
  }
  // Planner maps ENTITY/PRODUCT → PHOTO by default. Rapid "Chrome and Edge" still needs
  // compact holds or the second product dies as pacing_crowded (uzhy1mkn s19).
  if (asset === 'PHOTO' && subtype === 'PRODUCT') return true;
  // Named people in a spoken list ("Greg Foertsch and Claude Cummings") — same problem
  // (u4n3idw1: Claude dropped as pacing_crowded next to Greg).
  if (asset === 'PHOTO' && subtype === 'PERSON') return true;
  return false;
}

function useCompactLogoPacing(candidates, storyType) {
  if (String(storyType || '').toUpperCase() === 'LIST') return true;
  const logos = candidates.filter((c) => !c.outcome && isIdentityLogo(c));
  // Pair lists matter: "Chrome and Edge" is two marks, not three (uzhy1mkn).
  if (logos.length < 2) return false;
  const starts = logos.map((c) => Number(c.start) || 0).sort((a, b) => a - b);
  for (let i = 0; i < starts.length; i += 1) {
    let cluster = 1;
    for (let j = i + 1; j < starts.length; j += 1) {
      if (starts[j] - starts[i] <= 14) cluster += 1;
      else break;
    }
    if (cluster >= 2) return true;
  }
  return false;
}

function applyPacing(candidates, words, minWordGap, maxDriftSeconds, minBeatSeconds, opts) {
  const gap = Math.max(0, Number(minWordGap) || 0);
  const maxDrift = Math.max(0, Number(maxDriftSeconds) || 0);
  const minBeat = Math.max(0, Number(minBeatSeconds) || 0);
  const compact = !!(opts && opts.compactLogoList);
  // Compact: adjacent-word gap, ~0.5s hold — enough to read a logo on a spoken list.
  const logoGap = compact ? Math.min(gap, 1) : gap;
  const logoBeat = compact ? Math.min(minBeat || 1.2, 0.5) : minBeat;
  const selected = candidates.filter((c) => !c.outcome);

  // Identity logos claim slots before SCENE/filler so a press-release shot cannot
  // crowd out a named brand in a spoken list.
  const byPriority = selected
    .slice()
    .sort((a, b) => {
      const aLogo = isIdentityLogo(a) ? 1 : 0;
      const bLogo = isIdentityLogo(b) ? 1 : 0;
      if (aLogo !== bLogo) return bLogo - aLogo;
      return (b.score - a.score) || (a.start - b.start)
        || a.candidate_id.localeCompare(b.candidate_id);
    });

  const moves = [];
  const drops = [];
  const placed = [];

  const timeAt = (idx) => (words[idx] ? words[idx].start : 0);
  const pairGapBeat = (cand, other) => {
    const pairCompact = compact && (isIdentityLogo(cand) || isIdentityLogo(other));
    return {
      g: pairCompact ? logoGap : gap,
      b: pairCompact ? logoBeat : minBeat,
    };
  };
  const conflicts = (idx, cand) => placed.some((p) => {
    const { g, b } = pairGapBeat(cand, p);
    return Math.abs(p.word_index - idx) < g
      || Math.abs(timeAt(p.word_index) - timeAt(idx)) < b;
  });

  for (const cand of byPriority) {
    const anchorIdx = wordIndexAt(cand.start, words);

    if (!conflicts(anchorIdx, cand)) {
      cand.word_index = anchorIdx;
      placed.push(cand);
      continue;
    }

    // Nearest index that satisfies the gap without drifting past the tolerance.
    const anchorTime = cand.start;
    let best = null;
    for (let i = 0; i < words.length; i += 1) {
      if (conflicts(i, cand)) continue;
      const drift = Math.abs(words[i].start - anchorTime);
      if (drift > maxDrift) continue;
      if (!best || drift < best.drift) best = { idx: i, drift };
    }

    if (best) {
      cand.word_index = best.idx;
      cand.start = words[best.idx].start;
      placed.push(cand);
      moves.push({
        candidate_id: cand.candidate_id,
        from_word: anchorIdx,
        to_word: best.idx,
        drift: Number(best.drift.toFixed(3)),
      });
      continue;
    }

    cand.outcome = OUTCOME.BUDGET_REJECTED;
    cand.reason = 'pacing_crowded';
    drops.push({
      candidate_id: cand.candidate_id,
      segment_id: cand.segment_id,
      word_index: anchorIdx,
      score: cand.score,
    });
  }

  return { candidates, moves, drops, compact_logo_pacing: compact };
}

// ------------------------------------------------------- stage 12: coverage invariants

function buildBeats(candidates, anchoredSegments, duration) {
  const selected = candidates
    .filter((c) => !c.outcome)
    .sort((a, b) => a.start - b.start);

  const beats = selected.map((cand) => ({ cand, start: cand.start, end: null }));

  for (let i = 0; i < beats.length; i += 1) {
    beats[i].end = i + 1 < beats.length ? beats[i + 1].start : duration;
  }

  if (beats.length) {
    // Head and tail coverage. Gaps close by extending the preceding beat, including
    // across SAFETY_BLOCKED spans, which is the intended behaviour (section 12).
    if (beats[0].start > 0.05) beats[0].start = 0;
    beats[beats.length - 1].end = Math.max(beats[beats.length - 1].end, duration);
  }

  return beats.filter((b) => b.end > b.start);
}

function assertInvariants(beats, duration) {
  const errors = [];
  if (!beats.length) {
    errors.push('no beats produced');
    return errors;
  }
  if (beats[0].start > 0.05) errors.push(`first beat starts at ${beats[0].start}, must be <= 0.05`);
  if (beats[beats.length - 1].end < duration - 1e-6) {
    errors.push(`last beat ends at ${beats[beats.length - 1].end}, must reach ${duration}`);
  }
  for (let i = 0; i + 1 < beats.length; i += 1) {
    if (Math.abs(beats[i].end - beats[i + 1].start) > 1e-6) {
      errors.push(`gap or overlap between beat ${i} and ${i + 1}`);
    }
  }
  for (let i = 0; i < beats.length; i += 1) {
    if (beats[i].end <= beats[i].start) errors.push(`beat ${i} has non-positive duration`);
  }
  return errors;
}

// ------------------------------------------------------------- legacy field emission

function toLegacySegment(beat, index, ctx) {
  const cand = beat.cand;
  const queries = cand.queries.slice();
  const fallback = ctx.fallback || {};
  while (queries.length < 3) {
    queries.push(queries[0] || fallback.pad_query || '');
  }
  const primary = queries[0];
  const sportTransferSquad = !!cand.sport_transfer_squad;
  let profile = assetProfile(cand) || ASSET_MAP.PHOTO_GENERIC;
  // Explicit squad on a transfer story: Wikimedia/Wikipedia first, then HITL.
  if (sportTransferSquad && profile.visual_type === 'other') {
    profile = { visual_type: 'other', preferred_source: 'wikimedia', hard_wiki: true };
  }
  // Ambient SCENE/CONTEXTUAL (visual_type other) is never an identity pin — even if the
  // planner stamped an ORG subtype on "Club X players". Identity pins force wiki+HITL.
  // Exception: sport-transfer explicit squad (above).
  const identityRequired = sportTransferSquad || ((
    IDENTITY_SUBTYPES.has(cand.subtype) || cand.class === 'ATTRIBUTION'
  ) && profile.visual_type !== 'other');

  return {
    start: beat.start,
    end: beat.end,
    segment_index: index,
    fileId: ctx.fileId,
    category_id: ctx.categoryId,

    visual_id: cand.candidate_id,
    visual_type: profile.visual_type,
    preferred_source: profile.preferred_source,
    hard_wiki: profile.hard_wiki,
    queries,
    query_index: 0,
    brand_domain: cand.brand_domain || '',
    entity_term: (profile.preferred_source === 'wikimedia' || profile.preferred_source === 'logo')
      ? primary
      : '',
    generic_term: primary,
    search_keyword: primary,
    identity_required: identityRequired,
    entity_locked: identityRequired,
    claim_split: cand.event || '',
    sport_transfer_squad: sportTransferSquad,

    // Spec-level fields, additive.
    seg_class: cand.class,
    seg_subtype: cand.subtype,
    asset_class: cand.asset_class,
    pool: cand.pool,
    score: cand.score,
    modifiers: cand.modifiers,
    anchor_method: cand.anchor_method,
    diversity_penalty: !!cand.diversity_penalty,
  };
}

// --------------------------------------------------------------------------- pipeline

function run(ctx) {
  const {
    planRaw, asr, fileId, categoryId, segConfig, story,
  } = ctx;

  const timing = (segConfig && segConfig.timing) || {};
  const pacing = (segConfig && segConfig.pacing) || {};
  const reuse = (segConfig && segConfig.reuse) || {};
  const diversity = (segConfig && segConfig.diversity) || {};
  const budget = (segConfig && segConfig.budget) || {};
  const fallback = (segConfig && segConfig.fallback) || {};

  const words = flattenWords(asr);
  const maxEnd = words.length
    ? Math.max(...words.map((w) => Number(w.end) || 0))
    : Math.max(...(((asr && asr.segments) || []).map((s) => Number(s.end) || 0)), 0);
  const duration = maxEnd + 2;

  const plan = parsePlan(planRaw);
  const storyType = String(plan.story_type || 'NEWS').toUpperCase();

  const anchored = anchorSegments(
    plan.segments, words, timing.snap_window, timing.max_anchor_jump_seconds,
  );

  const blocked = anchored.filter(safetyBlocked).map((s) => ({
    segment_id: String(s.id || ''),
    outcome: OUTCOME.SAFETY_BLOCKED,
    reason: String(s.safety_reason || 'safety'),
  }));

  let candidates = buildCandidates(anchored);
  const consolidated = consolidate(candidates);
  candidates = consolidated.candidates;

  candidates = dedupByPool(candidates, reuse.max_per_visual);

  candidates = applyPlaceOverridesLogo(candidates);
  candidates = applyPersonOverridesLogo(candidates);
  candidates = applyPersonOverridesIdDocument(candidates);
  candidates = applyEmployerLaborToLogo(candidates);
  candidates = applySquadSceneOnTransferEconomics(candidates);
  candidates = applySportTransferTeamToLogo(candidates);

  for (const cand of candidates) cand.score = scoreCandidate(cand);

  candidates = applyBudget(candidates, storyType, budget);
  const diversityResult = applyDiversity(candidates, diversity.max_consecutive_same_class);
  candidates = diversityResult.candidates;
  const compactLogoList = useCompactLogoPacing(candidates, storyType);
  const pacingResult = applyPacing(
    candidates, words, pacing.min_word_gap, pacing.max_drift_seconds, pacing.min_beat_seconds,
    { compactLogoList },
  );
  candidates = pacingResult.candidates;

  const beats = buildBeats(candidates, anchored, duration);
  const invariantErrors = assertInvariants(beats, duration);
  if (invariantErrors.length) {
    throw new Error(`Coverage invariants violated: ${invariantErrors.join('; ')}`);
  }

  const segments = beats.map((beat, i) => toLegacySegment(beat, i, {
    fileId, categoryId, fallback, story,
  }));

  const outcomes = {};
  for (const cand of candidates) {
    const key = cand.outcome || OUTCOME.SELECTED;
    outcomes[key] = (outcomes[key] || 0) + 1;
  }
  outcomes[OUTCOME.SAFETY_BLOCKED] = (outcomes[OUTCOME.SAFETY_BLOCKED] || 0) + blocked.length;

  const report = {
    story_type: storyType,
    planned_segments: plan.segments.length,
    words: words.length,
    duration,
    candidates: candidates.length,
    selected: segments.length,
    outcomes,
    consolidation_merges: consolidated.merges,
    diversity_reselections: diversityResult.reselections,
    pacing_moves: pacingResult.moves,
    pacing_drops: pacingResult.drops,
    compact_logo_pacing: !!pacingResult.compact_logo_pacing,
    max_pacing_drift: pacingResult.moves.reduce((m, x) => Math.max(m, x.drift || 0), 0),
    anchor_methods: candidates.reduce((acc, c) => {
      acc[c.anchor_method] = (acc[c.anchor_method] || 0) + 1;
      return acc;
    }, {}),
    rejected: candidates
      .filter((c) => c.outcome && c.outcome !== OUTCOME.SELECTED)
      .map((c) => ({
        candidate_id: c.candidate_id,
        segment_id: c.segment_id,
        outcome: c.outcome,
        reason: c.reason,
        asset_class: c.asset_class,
      }))
      .concat(blocked),
  };

  return { segments, duration, report };
}

module.exports = {
  run,
  parsePlan,
  flattenWords,
  anchorSegments,
  consolidate,
  dedupByPool,
  scoreCandidate,
  applyPlaceOverridesLogo,
  applyPersonOverridesLogo,
  applyPersonOverridesIdDocument,
  applyEmployerLaborToLogo,
  applySquadSceneOnTransferEconomics,
  applySportTransferTeamToLogo,
  looksLikeSquadOrMatchScene,
  extractEmployerOrgName,
  looksLikeTransferEconomics,
  looksLikeSportTransferContext,
  looksLikeExplicitSquadClaim,
  looksLikePersonalName,
  isIncidentalRegionMap,
  isIncidentalRegionMapBlob,
  applyBudget,
  applyDiversity,
  applyPacing,
  isIdentityLogo,
  useCompactLogoPacing,
  buildBeats,
  assertInvariants,
  OUTCOME,
  UNSUPPORTED_ASSET_CLASSES,
};
