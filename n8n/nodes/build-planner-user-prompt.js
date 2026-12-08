// Build Planner User Prompt - assembles story context for Plan Visual Segments.
//
// Method and schema live in the system prompt (n8n/config/planner-system-prompt.md).
// This node supplies only per-story data plus the channel lexicon from
// n8n/config/categories.json, resolved by Resolve Category.
//
// No story-specific beat maps, no entity names, no per-vertical prose. Vertical tint
// comes from the lexicon noun classes in config, nothing else.
//
// Source of truth is this file. Injected into the workflow JSON by
// agent-notes/build-nodes.js.

'use strict';

const resolved = $('Resolve Category').first().json;
const segConfig = resolved.seg_config;
if (!segConfig) {
  throw new Error('Resolve Category did not supply seg_config; vertical config unresolved');
}

const categoryId = String(segConfig.category_id || resolved.category_id || '');

let title = '';
let summary = '';
let spoken = '';
let caption = '';
let altText = '';
function readAltText(row) {
  if (!row || typeof row !== 'object') return '';
  return String(
    row['Alt Text'] || row.Alt_Text || row.alt_text || row.altText || '',
  ).trim();
}
try {
  const info = $('Get Content Info').first().json;
  title = String(info.Name || info.name || '');
  spoken = String(info.Text || '');
  caption = String(info.Caption || '');
  altText = readAltText(info);
} catch (e) {}
try {
  const row = $('Select Random One').first().json;
  if (!title) title = String(row.Name || row.name || '');
  summary = String(row.Text || '');
  if (!caption) caption = String(row.Caption || '');
  if (!altText) altText = readAltText(row);
} catch (e) {}
if (!summary) summary = spoken;

// Bad Create rows sometimes pair headline A with body B. Prefer spoken script.
const TITLE_STOP = new Set([
  'that', 'this', 'with', 'from', 'into', 'about', 'after', 'before', 'their',
  'there', 'these', 'those', 'would', 'could', 'should', 'which', 'where', 'while',
  'will', 'just', 'also', 'more', 'most', 'some', 'such', 'only', 'other',
  'launch', 'launches', 'label', 'cash', 'splash', 'publishing', 'news', 'report',
]);
function titleTokens(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 4 && !TITLE_STOP.has(w));
}
function firstSpokenLine(s) {
  return String(s || '')
    .replace(/\r/g, '')
    .split(/\n+/)
    .map((x) => x.trim())
    .find(Boolean) || '';
}
if (/Latest News Related Topics|Min Read|Recent in Latest|GD Collective/i.test(summary)) {
  summary = spoken || caption || summary;
}
const titleToks = titleTokens(title);
const bodyLower = String(spoken || summary || '').toLowerCase();
const titleHits = titleToks.filter((t) => bodyLower.includes(t));
const titleRatio = titleToks.length ? titleHits.length / titleToks.length : 1;
const titleScriptMismatch = titleToks.length >= 2 && titleRatio < 0.34;
const titleRaw = title;
if (titleScriptMismatch) {
  const capLine = String(caption || '').split(/\n+/).map((x) => x.trim()).find(Boolean) || '';
  title = capLine || firstSpokenLine(spoken) || title;
}
if (!summary) summary = spoken;

// Transcript is for anchoring. anchor_word must be copied verbatim from here, so the
// text is passed through unmodified apart from trimming.
let transcript = '';
try {
  const segs = $('Correct ASR Names').first().json.segments || [];
  transcript = segs
    .map((s) => `[${Number(s.start).toFixed(1)}-${Number(s.end).toFixed(1)}s] ${String(s.text || '').trim()}`)
    .join('\n');
} catch (e) {}

function lexiconBlock(lexicon) {
  const entries = Object.entries(lexicon || {})
    .map(([key, values]) => {
      const list = (Array.isArray(values) ? values : []).filter(Boolean);
      if (!list.length) return '';
      return `- ${key}: ${list.join(', ')}`;
    })
    .filter(Boolean);
  if (!entries.length) return '(no lexicon configured for this channel)';
  return entries.join('\n');
}

const mismatchNote = titleScriptMismatch
  ? `\nTITLE_NOTE: original Name mismatched spoken script (was: ${titleRaw}). Use TITLE+SPOKEN only; ignore the old headline.\n`
  : '';

const altNote = altText
  ? `\nALT_TEXT_KEYWORDS (editor image-search hints — prefer these as queries[0]/queries[1] when they name the same subject as the spoken claim; never invent a subject from a keyword alone):\n${altText}\n`
  : '';

const userPrompt = `CHANNEL
${categoryId}

LEXICON (noun classes for classification only - never use as search queries)
${lexiconBlock(segConfig.lexicon)}

============================================================
STORY INPUT
============================================================
TITLE:
${title}
${mismatchNote}${altNote}
SUMMARY (supporting context only - may be noisy scrape text):
${summary}

SPOKEN SCRIPT (PRIMARY - entities and claims must come from here):
${spoken}

TRANSCRIPT (for anchor_word only - copy anchor words verbatim from here):
${transcript}

Emit candidates for every segment. Do not budget, dedup, or time them.`;

return [{
  json: {
    userPrompt,
    title,
    titleRaw,
    titleScriptMismatch,
    spoken,
    summary,
    altText,
  },
}];
