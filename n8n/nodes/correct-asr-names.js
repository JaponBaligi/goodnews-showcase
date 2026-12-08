const asr = { ...$json };

function collectText() {
  const parts = [];
  try {
    const info = $('Get Content Info').first().json;
    parts.push(String(info.Name || ''), String(info.Text || ''), String(info.Caption || ''));
  } catch (e) {}
  try {
    const row = $('Select Random One').first().json;
    parts.push(String(row.Name || ''), String(row.Text || ''));
  } catch (e) {}
  return parts.join(' \n ');
}

function extractEntities(blob) {
  const entities = new Set();
  const re = /\b([A-Z][a-zA-Z0-9'.-]*(?:\s+[A-Z][a-zA-Z0-9'.-]*)+)\b/g;
  let m;
  while ((m = re.exec(blob)) !== null) {
    const e = m[1].trim();
    if (e.length >= 3) entities.add(e);
  }
  try {
    const name = String($('Get Content Info').first().json.Name || '');
    for (const w of name.split(/[^a-zA-Z0-9'-]+/)) {
      if (w.length >= 4 && /^[A-Z]/.test(w)) entities.add(w);
    }
  } catch (e) {}
  return [...entities];
}

function editDistance(a, b) {
  a = a.toLowerCase();
  b = b.toLowerCase();
  if (a === b) return 0;
  const al = a.length;
  const bl = b.length;
  if (Math.abs(al - bl) > 2) return 99;
  const dp = Array.from({ length: al + 1 }, () => new Array(bl + 1).fill(0));
  for (let i = 0; i <= al; i++) dp[i][0] = i;
  for (let j = 0; j <= bl; j++) dp[0][j] = j;
  for (let i = 1; i <= al; i++) {
    for (let j = 1; j <= bl; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
    }
  }
  return dp[al][bl];
}

function correctToken(token, entities) {
  const clean = String(token || '');
  if (!clean || clean.length < 3) return clean;
  const lower = clean.toLowerCase();
  let best = null;
  let bestDist = 99;
  for (const ent of entities) {
    const parts = ent.split(/\s+/);
    for (const part of parts) {
      if (part.length < 3) continue;
      const d = editDistance(lower, part);
      const maxD = part.length >= 6 ? 2 : 1;
      if (d > 0 && d <= maxD && d < bestDist) {
        bestDist = d;
        best = part;
      }
    }
  }
  if (!best) return clean;
  if (clean === clean.toUpperCase()) return best.toUpperCase();
  if (clean[0] === clean[0].toUpperCase()) {
    return best[0].toUpperCase() + best.slice(1);
  }
  return best.toLowerCase();
}


function normalizeSpaces(s) {
  return String(s || '').replace(/\s+/g, ' ').trim();
}

function entityTailKey(phrase) {
  const parts = normalizeSpaces(
    String(phrase || '')
      .replace(/\bSt\.?\b/gi, 'Saint')
      .replace(/-/g, ' '),
  ).split(/\s+/).filter(Boolean);
  if (parts.length < 2) return '';
  return parts.slice(-2).join(' ').toLowerCase();
}

function entityHead(phrase) {
  const parts = normalizeSpaces(
    String(phrase || '')
      .replace(/\bSt\.?\b/gi, 'Saint')
      .replace(/-/g, ' '),
  ).split(/\s+/).filter(Boolean);
  if (parts.length < 2) return '';
  if (parts.length === 2) return parts[0];
  return parts.slice(0, -2).join(' ');
}

function tailRegexFromKey(tailKey) {
  const parts = tailKey.split(/\s+/).filter(Boolean);
  if (parts.length < 2) return null;
  const [a, b] = parts;
  const first = a === 'saint'
    ? '(?:Saint|St\\.?)'
    : a.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const second = b.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(
    `\\b([A-Za-z][A-Za-z'.-]{1,}(?:\\s+[A-Za-z][A-Za-z'.-]{0,}){0,3})\\s+${first}\\s+${second}\\b`,
    'gi',
  );
}

function buildSuffixAnchors(entities) {
  const byTail = new Map();
  for (const raw of entities) {
    const canonical = normalizeSpaces(String(raw || ''));
    if (!canonical) continue;
    const tailKey = entityTailKey(canonical);
    if (!tailKey) continue;
    if (!byTail.has(tailKey)) byTail.set(tailKey, []);
    byTail.get(tailKey).push({
      canonical,
      head: entityHead(canonical),
      tailKey,
    });
  }
  return byTail;
}

function fixSuffixAnchoredPhrases(text, entities) {
  let out = String(text || '');
  const byTail = buildSuffixAnchors(entities);
  for (const [, candidates] of byTail) {
    if (candidates.length !== 1) continue;
    const { canonical, head } = candidates[0];
    const re = tailRegexFromKey(candidates[0].tailKey);
    if (!re) continue;
    out = out.replace(re, (match, heardHead) => {
      const heard = normalizeSpaces(heardHead);
      if (!heard) return match;
      if (heard.toLowerCase() === head.toLowerCase()) return match;
      if (editDistance(heard, head) <= 2) return canonical;
      return canonical;
    });
  }
  return out;
}

function cleanWordToken(value) {
  return String(value || '').trim().replace(/[^A-Za-z0-9'.-]/g, '');
}

function fixSuffixAnchoredWords(words, entities) {
  if (!Array.isArray(words) || words.length < 2) return words;
  const byTail = buildSuffixAnchors(entities);
  const out = words.map((w) => ({ ...w }));

  for (const [, candidates] of byTail) {
    if (candidates.length !== 1) continue;
    const { canonical, head } = candidates[0];
    const canonParts = normalizeSpaces(canonical.replace(/\bSt\.?\b/gi, 'Saint')).split(/\s+/);
    const tailWords = canonParts.slice(-2).map((p) => p.toLowerCase());
    const headWords = canonParts.slice(0, -2);
    if (!headWords.length) continue;

    for (let i = 0; i <= out.length - 2; i += 1) {
      const w1 = cleanWordToken(out[i]?.word).toLowerCase();
      const w2 = cleanWordToken(out[i + 1]?.word).toLowerCase();
      const stGermain = (w1 === 'saint' || w1 === 'st') && w2 === tailWords[1];
      const fullTail = w1 === tailWords[0] && w2 === tailWords[1];
      if (!stGermain && !fullTail) continue;

      const prefixStart = stGermain ? i - headWords.length : i - headWords.length;
      if (prefixStart < 0) continue;

      const heardHead = normalizeSpaces(
        out.slice(prefixStart, stGermain ? i : i).map((w) => cleanWordToken(w.word)).join(' '),
      );
      if (heardHead && heardHead.toLowerCase() === head.toLowerCase()) continue;

      const prefixWords = headWords.map((part, idx) => (idx === 0 ? ` ${part}` : ` ${part}`));
      const tailOut = stGermain
        ? [` Saint`, ` ${canonParts[canonParts.length - 1]}`]
        : [` ${canonParts[canonParts.length - 2]}`, ` ${canonParts[canonParts.length - 1]}`];
      const span = stGermain ? headWords.length + 2 : headWords.length + 2;
      const replacement = [...prefixWords, ...tailOut].map((word, idx) => ({
        ...(out[prefixStart + idx] || out[i] || {}),
        word,
      }));
      out.splice(prefixStart, span, ...replacement);
      break;
    }
  }
  return out;
}


function fixLandRareWord(token) {
  let w = String(token || '');
  const lead = (w.match(/^\s*/) || [''])[0];
  const core = w.trim();
  if (/^Land\.?$/i.test(core)) return lead + core.replace(/Land/i, 'and');
  if (/^Rare\.?$/i.test(core)) return lead + core.replace(/Rare/i, 'are');
  return w;
}

function fixLandRareAcrossSegments(segs) {
  if (!Array.isArray(segs) || segs.length < 2) return segs;
  const out = segs.map((s) => ({
    ...s,
    words: Array.isArray(s.words) ? s.words.map((w) => ({ ...w })) : s.words,
  }));
  for (let i = 0; i < out.length - 1; i++) {
    const cur = out[i];
    const next = out[i + 1];
    let curText = String(cur.text || '');
    let nextText = String(next.text || '');
    // SEG1 "... England Land" + SEG2 "Spain Rare racing..."
    if (/\bLand\.?\s*$/i.test(curText)) {
      curText = curText.replace(/\bLand\.?\s*$/i, 'and');
      if (Array.isArray(cur.words) && cur.words.length) {
        const last = cur.words[cur.words.length - 1];
        cur.words[cur.words.length - 1] = { ...last, word: fixLandRareWord(last.word) };
      }
    }
    nextText = fixWhisperArtifacts(nextText);
    curText = fixWhisperArtifacts(curText);
    if (Array.isArray(next.words)) {
      next.words = next.words.map((w) => ({ ...w, word: fixLandRareWord(w.word) }));
    }
    cur.text = curText;
    next.text = nextText;
  }
  return out;
}

function fixWhisperArtifacts(text) {
  let out = String(text || '');
  // Whisper often hears "and" as "Land" and "are" as "Rare"
  out = out.replace(/\b([A-Za-z][A-Za-z']+)\s+Land\s+([A-Za-z][A-Za-z']+)/gi, '$1 and $2');
  out = out.replace(/\bLand\s+([A-Za-z][A-Za-z']+)/gi, 'and $1');
  out = out.replace(/\s+Land\s+/gi, ' and ');
  out = out.replace(/\b(\d+)\s+Land\b/gi, '$1 and');
  out = out.replace(/\bLand\b/gi, 'and');
  out = out.replace(/\bRare\b/gi, 'are');
  out = out.replace(/\bGacbo\b/gi, 'Gakpo');
  out = out.replace(/\bZurbay\b/gi, 'De Zerbi');
  // Identity mishears (grow via ASR Name Audit)
  out = out.replace(/\bRoberto\s+Desurbi\b/gi, 'Roberto De Zerbi');
  out = out.replace(/\bRoberto\s+Deserb(?:ao|a|o)?\b/gi, 'Roberto De Zerbi');
  out = out.replace(/\bRoberto\s+Deserba\b/gi, 'Roberto De Zerbi');
  out = out.replace(/\bDesurbi\b/gi, 'De Zerbi');
  out = out.replace(/\bDeserb(?:ao|a|o)?\b/gi, 'De Zerbi');
  out = out.replace(/\bDeserba\b/gi, 'De Zerbi');
  out = out.replace(/\bCody\s+Gacopo\b/gi, 'Cody Gakpo');
  out = out.replace(/\bCody\s+Gacbo\b/gi, 'Cody Gakpo');
  out = out.replace(/\bGacopo\b/gi, 'Gakpo');
  out = out.replace(/\bAyo\s+Bwadi\b/gi, 'Ayyoub Bouaddi');
  out = out.replace(/\bAyyoub\s+Bwadi\b/gi, 'Ayyoub Bouaddi');
  out = out.replace(/\bBwadi\b/gi, 'Bouaddi');
  return out;
}
function fixPersonAliases(text, blob) {
  let out = String(text || '');
  const b = String(blob || '');
  if (/\bSummerville\b/i.test(b) || /\bCrysencio\b/i.test(b)) {
    out = out.replace(
      /\b(?:Chrysant(?:io| Seo)?|Crysencio|Chrisantio|Chrysenzio|Crisencio)\s+Somerville\b/gi,
      'Crysencio Summerville',
    );
    if (/\bSummerville\b/i.test(b)) {
      out = out.replace(/\bSomerville\b/g, 'Summerville');
    }
  }
  return out;
}

function correctText(text, entities) {
  let out = String(text || '');
  for (const ent of entities) {
    if (!ent.includes(' ')) continue;
    const parts = ent.split(/\s+/);
    const words = out.split(/(\s+)/);
    for (let i = 0; i < words.length; i++) {
      if (/^\s+$/.test(words[i])) continue;
      const window = [];
      let j = i;
      while (window.length < parts.length && j < words.length) {
        if (!/^\s+$/.test(words[j])) window.push({ idx: j, w: words[j] });
        j++;
      }
      if (window.length !== parts.length) continue;
      let ok = true;
      for (let k = 0; k < parts.length; k++) {
        const maxD = parts[k].length >= 6 ? 2 : 1;
        if (editDistance(window[k].w, parts[k]) > maxD) {
          ok = false;
          break;
        }
      }
      if (ok) {
        for (let k = 0; k < parts.length; k++) words[window[k].idx] = parts[k];
      }
    }
    out = words.join('');
  }
  out = out.replace(/[A-Za-z][A-Za-z'-]*/g, (tok) => correctToken(tok, entities));
  return out;
}

const blob = collectText();
const entities = extractEntities(blob);

// Seed catalog identity phrases (clubs/brands/people pins) so Whisper typos
// correct toward names the dictionary/wiki resolvers can actually hit.
try {
  const fs = require('fs');
  const manifest = JSON.parse(fs.readFileSync('/data/image_dictionary/manifest.json', 'utf8'));
  let categoryId = 'goodnews_technews';
  try { categoryId = String($('Resolve Category').first().json.category_id || categoryId); } catch (e0) {}
  const catMap = {
    goodnews_beautynews: 'beauty',
    goodnews_stylenews: 'style',
    goodnews_gamenews: 'game',
    goodnews_technews: 'tech',
  };
  const cat = catMap[categoryId] || 'tech';
  for (const a of manifest.assets || []) {
    if (!a || a.tier !== 'identity') continue;
    if (a.category && a.category !== cat) continue;
    for (const k of a.identity_keys || []) {
      const phrase = String(k || '').trim();
      if (phrase.length >= 3 && !entities.includes(phrase)) entities.push(phrase);
    }
    const idName = String(a.asset_id || '').replace(/^(brand|product|id)_/, '').replace(/_/g, ' ');
    if (idName.length >= 3 && !entities.includes(idName)) entities.push(idName);
  }
} catch (eManifest) {}
// Manifest identity phrases help anchor sport club/player names in ASR repair.
const IDENTITY_PHRASES = ["Ayyoub Bouaddi", "Ac Milan", "Ac Milan Logo", "Action Cam", "Ai Agent", "Ai Biology", "Ai Reporter", "Ai Text", "Amazon Logo", "Android Auto", "Anthropic Logo", "Apple Inc", "Apple Logo", "Arsenal Fc", "Arsenal Logo", "Artificial Intelligence", "Association Football", "Aston Villa", "Aston Villa Logo", "Barcelona Logo", "Basketball Ownership", "Bayern Logo", "Bayern Munchen", "Bayern Munich", "Bio Lab", "Browser Agent", "Call Of Duty", "Call Of Duty Logo", "Call Of Duty Warzone", "Cheap Phone", "Chelsea Fc", "Chelsea Logo", "Claude Code", "Closed Doors", "Cod Warzone", "Cody Gakpo", "Connected Fitness", "Cooling Tower", "Crysencio Summerville", "Custom Silicon", "Data Center", "Data Protection", "Deepfake Proof", "Destiny 2", "Disney Logo", "Ea Fc", "Ea Fifa", "Ea Sports Fc", "Elder Scrolls", "English Premier League", "Epic Games", "Epic Games Logo", "Epic Logo", "Epl Logo", "Exercise Bike", "Facebook Meta", "Fake Message", "Fc 26", "Fc Barcelona", "Fc Bayern", "Fifa Logo", "Flash Drive", "Food Delivery", "Food Safety", "Fortnite Brand", "Fortnite Logo", "Fortnite Wordmark", "Gambling Market", "Game Catalog", "Gaming Mouse", "Gaming Setup", "General Interest", "Google Logo", "Grand Theft Auto", "Gta 6", "Gta Vi", "Helldivers 2", "Home Audio", "Home Theater", "Home Workout", "Human Interest", "Instagram Logo", "Inter Logo", "Inter Milan", "Juventus Logo", "Land Speed", "Liverpool Fc", "Liverpool Logo", "Living Room", "Machine Learning", "Man City", "Man United", "Man Utd", "Manchester City", "Manchester City Logo", "Manchester United", "Manchester United Logo", "Marvel Rivals", "Meta Logo", "Microsoft Logo", "Milan Logo", "Morgan Rogers", "Netflix Logo", "Neural Network", "Newcastle Logo", "Newcastle United", "Night Sky", "Nvidia Logo", "Openai Logo", "Overwatch 2", "Paris Saint Germain", "Paris Saint-Germain", "Paris Saint-Germain Logo", "Phone Event", "Phone Mount", "Physical Keys", "Pixel Fold", "Pixel Watch", "Playstation Logo", "Playstation Plus", "Police Tech", "Power Bank", "Power Plant", "Premier League", "Premier League Logo", "Press Conference", "Pro Pad", "Ps Plus", "Psg Logo", "Public Health", "Qa Testing", "Rare Books", "Real Madrid", "Real Madrid Crest", "Real Madrid Logo", "Red Light", "Ring Light", "Roberto De Zerbi", "Robot Arm", "Rockstar Games", "Rockstar Logo", "Samsung Logo", "Self Care", "Silent Hill", "Smart Glasses", "Smart Home", "Smart Speaker", "Smartphone Stack", "Sony Logo", "Sony Playstation", "Space Service", "Space Surface", "Speaker Bar", "Steam Logo", "Super Cup", "Test Match", "The Hundred", "Theme Park", "Tier List", "Tottenham Logo", "Tv Audio", "Unreal Engine", "Unreal Engine Brand", "Unreal Engine Logo", "Unreal Logo", "Valve Steam", "Vampire Survivors", "Vampire Survivors Logo", "Vision Pro", "Voice Assistant", "Voice Mode"];
for (const phrase of IDENTITY_PHRASES) {
  if (phrase && !entities.includes(phrase)) entities.push(phrase);
}



function fixGamephile(text) {
  return String(text || '').replace(/\bGamephile\b/gi, 'Game File').replace(/\bgamephile\b/gi, 'Game File');
}

function storyClaimsSteamPlatform(blob) {
  const b = String(blob || '');
  return /\b(?:Steam\s*Deck|Steam\s*Store|Steam\s*Sale|Steam\s*wishlist|Valve\s+Steam|on\s+Steam|Steam\s+page|storefront)\b/i.test(b);
}

function consonantSkeleton(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/[^a-z]/g, '')
    .replace(/[aeiou]/g, '');
}

function scriptLetterBrands(blob) {
  const brands = new Set();
  const b = String(blob || '');
  let m;
  const spelled = /\b([A-Za-z](?:-[A-Za-z]){1,7})\b/g;
  while ((m = spelled.exec(b))) {
    const compact = m[1].replace(/-/g, '').toUpperCase();
    if (compact.length >= 2 && compact.length <= 6) brands.add(compact);
  }
  const solid = /\b([A-Za-z]{2,5})\s+Golf\b/gi;
  while ((m = solid.exec(b))) brands.add(m[1].toUpperCase());
  return [...brands];
}

function fixLetterBrandFromScript(text, storyBlob) {
  // Whisper turns spelled brands (L-I-V) into vowel-stuffed tokens (Elavi).
  const brands = scriptLetterBrands(storyBlob);
  if (!brands.length) return String(text || '');
  let s = String(text || '');
  for (const brand of brands) {
    const skel = consonantSkeleton(brand);
    if (skel.length < 2) continue;
    s = s.replace(/\b([A-Za-z][A-Za-z']{2,14})\b/g, (tok) => {
      if (tok.toUpperCase() === brand) return tok;
      const tskel = consonantSkeleton(tok);
      if (tskel === skel && tok.length >= brand.length) return brand;
      return tok;
    });
  }
  return s;
}

function fixScriptCollocateHomophones(text, storyBlob) {
  let s = String(text || '');
  const blob = String(storyBlob || '');
  if (/\bbankroll\b/i.test(blob)) {
    s = s.replace(/\bbankholes?\b/gi, (m) => (m[0] === 'B' ? 'Bankroll' : 'bankroll'));
  }
  // Spoken "2026" → Whisper "2020-06" / "2020 06" when script claims 2026.
  if (/\b2026\b|twenty\s+twenty[-\s]?six/i.test(blob)) {
    s = s
      .replace(/\b2020\s*[-/]?\s*0?6\b/g, '2026')
      .replace(/\b2020\s+06\b/g, '2026');
  }
  return s;
}

function fixSteamTeamHomophone(text, storyBlob) {
  // Whisper often capitalizes workforce "team" as brand "Steam".
  // Repair only when story text does not claim the Steam storefront/platform,
  // and the local line has workforce collocates (or the script itself says team).
  const s = String(text || '');
  if (!/\bSteam\b/i.test(s)) return s;
  if (storyClaimsSteamPlatform(storyBlob)) return s;
  const workforceLine =
    /\bSteam\b.{0,48}\b(?:worked|members?|overtime|crunch|hours|pressure|developer|studio)\b/i.test(s)
    || /\b(?:worked|members?|overtime|crunch|hours|pressure)\b.{0,48}\bSteam\b/i.test(s)
    || /\b(?:The|Some|a|our|their)\s+Steam\b/i.test(s);
  const scriptHasTeam = /\bteams?\b/i.test(String(storyBlob || ''));
  if (!workforceLine && !scriptHasTeam) return s;
  return s
    .replace(/\bThe\s+Steam\b/g, 'The team')
    .replace(/\bSome\s+Steam\b/g, 'Some team')
    .replace(/\bSteam\s+members\b/gi, (m) => (m[0] === 'S' ? 'Team members' : 'team members'))
    .replace(/\bSteam\s+worked\b/gi, (m) => (m[0] === 'S' ? 'Team worked' : 'team worked'))
    .replace(/\bSteam\b/g, (m) => (m === m.toUpperCase() ? 'TEAM' : m[0] === 'S' ? 'Team' : 'team'));
}

let segments = (asr.segments || []).map((seg) => {
  let text = correctText(seg.text || '', entities);
  text = fixSuffixAnchoredPhrases(text, entities);
  let words = Array.isArray(seg.words)
    ? seg.words.map((w) => {
        const word = correctToken(w.word || w.text || '', entities);
        return { ...w, word };
      })
    : seg.words;
  words = fixSuffixAnchoredWords(words, entities);
  if (Array.isArray(words)) {
    words = words.map((w) => ({ ...w, word: fixLandRareWord(w.word) }));
  }
  if (Array.isArray(words) && words.length) {
    const rebuilt = words
      .map((word) => String(word.word || '').trim())
      .filter(Boolean)
      .join(' ')
      .replace(/\s+([,.!?])/g, '$1')
      .replace(/\s+-\s*/g, ' ');
    if (rebuilt) text = rebuilt;
  }
  text = fixWhisperArtifacts(text);
  text = fixPersonAliases(text, blob);
  text = fixLetterBrandFromScript(text, blob);
  text = fixScriptCollocateHomophones(text, blob);
  text = fixSteamTeamHomophone(text, blob);
  if (Array.isArray(words) && words.length) {
    words = words.map((w) => {
      const raw = String(w.word || '');
      const lead = raw.match(/^\s*/)?.[0] || '';
      let core = raw.trim();
      core = fixLetterBrandFromScript(core, blob);
      core = fixScriptCollocateHomophones(core, blob);
      core = fixSteamTeamHomophone(core, blob);
      return { ...w, word: lead + core };
    });
  }
  return { ...seg, text, words };
});

// Whisper sometimes splits spoken "2026" into "2020" + "6", including
// across segment boundaries. Repair only the known Taiwan drone-plan context.
const isTaiwanDronePlan = /Taiwan/i.test(blob)
  && /drone/i.test(blob)
  && /defen[cs]e|military/i.test(blob);
if (isTaiwanDronePlan) {
  const cleanWord = (value) => String(value || '').trim().replace(/[^0-9A-Za-z']/g, '');

  segments = segments.map((seg) => {
    const sourceWords = Array.isArray(seg.words) ? seg.words : [];
    const fixedWords = [];
    for (let i = 0; i < sourceWords.length; i++) {
      const current = sourceWords[i];
      const next = sourceWords[i + 1];
      if (cleanWord(current.word) === '2020' && cleanWord(next?.word) === '6') {
        fixedWords.push({ ...current, word: ' 2026', end: next.end });
        i++;
        continue;
      }
      if (
        /^budge$/i.test(cleanWord(current.word))
        && /^it$/i.test(cleanWord(next?.word))
        && /^would$/i.test(cleanWord(sourceWords[i + 2]?.word))
      ) {
        fixedWords.push({ ...current, word: ' budget' });
        i++;
        continue;
      }
      fixedWords.push(current);
    }
    const fixedText = String(seg.text || '')
      .replace(/\b2020\s*,?\s*6\b/g, '2026')
      .replace(/\bthe\s+budge\s*,?\s*it\s+would\b/gi, 'the budget would');
    return { ...seg, text: fixedText, words: fixedWords };
  });

  for (let i = 0; i + 1 < segments.length; i++) {
    const current = segments[i];
    const next = segments[i + 1];
    if (
      /From\s+January.*March.*2020\.?\s*$/i.test(String(current.text || ''))
      && /^\s*6\.?(?:\s|$)/.test(String(next.text || ''))
      && cleanWord(current.words?.[current.words.length - 1]?.word) === '2020'
      && cleanWord(next.words?.[0]?.word) === '6'
    ) {
      const last = current.words[current.words.length - 1];
      current.words[current.words.length - 1] = { ...last, word: ' 2026.' };
      current.text = String(current.text).replace(/2020\.?\s*$/, '2026.');
      next.words = next.words.slice(1);
      next.text = String(next.text).replace(/^\s*6\.?(?:\s|$)/, ' ');
    }
  }
}

const isMercedesVleStory = /Mercedes-Benz\s+VLE|V-L-E|electric limousine/i.test(blob);
if (isMercedesVleStory) {
  const cleanVleWord = (value) => String(value || '')
    .trim()
    .replace(/[^A-Za-z0-9']/g, '');
  segments = segments.map((seg) => {
    let words = Array.isArray(seg.words)
      ? seg.words.map((word, index, source) => {
          const raw = String(word.word || '');
          const clean = cleanVleWord(raw);
          const previous = cleanVleWord(source[index - 1]?.word);
          const next = cleanVleWord(source[index + 1]?.word);
          if (/^Mercedes['']$/i.test(raw.trim()) && /^(unveiled|showed|says)$/i.test(next)) {
            return { ...word, word: ' Mercedes' };
          }
          if (/^(Veli|Vueli|VA)$/i.test(clean)) return { ...word, word: ' VLE' };
          if (/^(4MT|4MATAC|MTC|4MCC)$/i.test(clean)) return { ...word, word: ' 4MATIC' };
          if (/^4$/i.test(clean) && /^in$/i.test(next) && /^2C$/i.test(cleanVleWord(source[index + 2]?.word))) {
            return { ...word, word: ' 4MATIC' };
          }
          if (/^in$/i.test(clean) && /^4$/i.test(previous) && /^2C$/i.test(next)) {
            return { ...word, word: '' };
          }
          if (/^2C$/i.test(clean) && (/^in$/i.test(previous) || /^4MATIC$/i.test(previous))) {
            return { ...word, word: '' };
          }
          if (/^404MATAC$/i.test(clean)) return { ...word, word: ' VLE 400 4MATIC' };
          if (/^404$/i.test(clean) && /^(MTC|4MATAC|4MATIC|MATIC)$/i.test(next)) {
            return { ...word, word: ' 400' };
          }
          if (/^300$/i.test(clean) && /^kWh$/i.test(next) && /charg/i.test(cleanVleWord(source[index + 2]?.word) + cleanVleWord(source[index + 3]?.word))) {
            return { ...word, word: ' 300' };
          }
          if (/^kWh$/i.test(clean) && /charg/i.test(next + cleanVleWord(source[index + 2]?.word))) {
            return { ...word, word: ' kW' };
          }
          if (/^416hp$/i.test(clean)) return { ...word, word: ' 416 hp' };
          if (/^-?(wheel|row)$/i.test(raw.trim())) {
            return { ...word, word: ` ${clean.toLowerCase()}` };
          }
          if (/^The$/i.test(clean) && /^(unveiled|reach)$/i.test(previous)) {
            return { ...word, word: ' the' };
          }
          return word;
        })
      : seg.words;

    let text = String(seg.text || '')
      .replace(/\b(?:Veli|Vueli|VA)\b/gi, 'VLE')
      .replace(/\b(?:4MT|4MATAC|MTC)\b/gi, '4MATIC')
      .replace(/\b404MATAC\b/gi, 'VLE 400 4MATIC')
      .replace(/\bVLE\s*404\b/gi, 'VLE 400')
      .replace(/\b404\s*(?:MTC|4MATAC|4MATIC)\b/gi, '400 4MATIC')
      .replace(/\b4\s+in\s+2C\b/gi, '4MATIC')
      .replace(/\b4\s+in\s+2\s*C\b/gi, '4MATIC')
      .replace(/\b4MCC\b/gi, '4MATIC')
      .replace(/\b300\s*kWh(?=\s+charg)/gi, '300 kW')
      .replace(/\b416hp\b/gi, '416 hp')
      .replace(/\bMercedes['']\s+(?=unveiled|showed|says)/gi, 'Mercedes ')
      .replace(/\bthey(?=\s+(?:VLE|EPA|wheel|U\.?S\.?|US|United States)\b)/gi, 'the')
      .replace(/\bstates(?=\s+up\s+to\s+eight\b)/gi, 'seats')
      .replace(/\bsecond-row\s+states\b/gi, 'second-row seats')
      .replace(/^\s*The\s+support\b/i, ' They support')
      .replace(
        /^\s*Their\s+VA\s+300\s+four-wheel\s+drive\s+and\s+VA\s+400\s+four-emits/i,
        ' VLE 300 front-wheel drive and VLE 400 4MATIC'
      );

    if (Array.isArray(words) && words.length) {
      text = words
        .map((word) => String(word.word || '').trim())
        .filter(Boolean)
        .join(' ')
        .replace(/\s+([,.!?])/g, '$1')
        .replace(/\s+-\s*/g, ' ');
    }
    return { ...seg, text, words };
  });
}

segments = fixLandRareAcrossSegments(segments);

return {
  json: {
    ...asr,
    segments,
    asr_entities_used: entities,
    asr_corrected: true,
  },
};
