/**
 * TEMP one-shot: persist missed identities from exec 10135 (curated seed).
 * Manual only. Seed file: /data/scripts/dict-catchup-seed.json
 * Archive after use.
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

const CHAT_ID = '1448568675';

const note = sticky({
  version: 1,
  config: {
    name: 'Catchup Note',
    parameters: {
      content:
        '## TEMP Dict Catchup\nManual one-shot. Seed: `/data/scripts/dict-catchup-seed.json` (curated from missed-10135). Wiki + host persist. No dump deletes. Archive after run.',
      height: 240,
      width: 440,
      color: 3,
    },
  },
});

const manualTrigger = trigger({
  type: 'n8n-nodes-base.manualTrigger',
  version: 1,
  config: { name: 'Manual Trigger', output: [{}] },
});

const seedDiff = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Seed And Diff',
    parameters: {
      mode: 'runOnceForAllItems',
      jsCode: `
const fs = require('fs');
const SEED = JSON.parse(fs.readFileSync('/data/scripts/dict-catchup-seed.json', 'utf8'));
let manifest = { assets: [], identity: [] };
try {
  manifest = JSON.parse(fs.readFileSync('/data/image_dictionary/manifest.json', 'utf8'));
} catch (e) {}
const existing = new Set();
for (const e of [...(manifest.identity || []), ...(manifest.assets || [])]) {
  for (const k of e.identity_keys || []) {
    const kk = String(k || '').trim().toLowerCase();
    if (kk) existing.add(kk);
  }
}
const out = [];
const seen = new Set();
for (const row of SEED) {
  let keys = [...new Set((row.identity_keys || []).map((k) => String(k).trim().toLowerCase()).filter(Boolean))];
  keys = keys.filter((k) => k.length >= 4);
  if (!keys.length) continue;
  if (keys.some((k) => existing.has(k) || seen.has(k))) continue;
  keys.forEach((k) => seen.add(k));
  const name = String(row.name || '').trim();
  const role = String(row.role || 'brand');
  const category = String(row.category || 'tech');
  const wiki_query = String(row.wiki_query || name).trim();
  const safe = name.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 60) || 'identity';
  const asset_id = (role === 'key_art' ? 'product_' : 'brand_') + safe;
  out.push({
    json: {
      _empty: false,
      name,
      role,
      category,
      wiki_query,
      identity_keys: keys,
      tags: [keys[0]],
      asset_id,
      safe_name: safe + (role === 'key_art' ? '_key' : '_logo'),
    },
  });
}
if (!out.length) {
  return [{ json: { _empty: true, seed_total: SEED.length, remaining: 0 } }];
}
return out;
`,
    },
    output: [{ name: 'Sonos', role: 'brand', _empty: false }],
  },
});

const ifEmpty = ifElse({
  version: 2.2,
  config: {
    name: 'IF Empty',
    parameters: {
      conditions: {
        options: { caseSensitive: true, leftValue: '', typeValidation: 'loose', version: 2 },
        conditions: [{
          id: 'empty-true',
          leftValue: expr('{{ $json._empty }}'),
          operator: { type: 'boolean', operation: 'true', singleValue: true },
          rightValue: '',
        }],
        combinator: 'and',
      },
    },
    output: [[{ _empty: true }], [{ name: 'Sonos', _empty: false }]],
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
      text: 'Dict Catchup: nothing left to add (seed already in dict).',
      additionalFields: { appendAttribution: false },
    },
    credentials: { telegramApi: newCredential('Telegram HITL', 'Vdtp7NPF2ICgH5l8') },
    executeOnce: true,
    output: [{ ok: true }],
  },
});

const loop = splitInBatches({
  version: 3,
  config: {
    name: 'Loop Candidates',
    parameters: { batchSize: 1 },
  },
});

const resolveWiki = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Resolve Wiki',
    parameters: {
      mode: 'runOnceForAllItems',
      jsCode: `
const j = $input.first().json;
const UA = 'GoodNewsDictCatchup/1.0';
const THUMB_WIDTH = 800;
async function wikiGet(url) {
  return await this.helpers.httpRequest({
    method: 'GET', url, headers: { 'User-Agent': UA }, json: true, timeout: 15000,
  });
}
async function restSummary(title) {
  const slug = encodeURIComponent(String(title).trim().replace(/ /g, '_'));
  try { return await wikiGet.call(this, 'https://en.wikipedia.org/api/rest_v1/page/summary/' + slug); }
  catch (e) { return null; }
}
async function searchTitle(q) {
  try {
    const params = new URLSearchParams({ action: 'query', list: 'search', srsearch: q, srlimit: '1', format: 'json' });
    const data = await wikiGet.call(this, 'https://en.wikipedia.org/w/api.php?' + params);
    return String(data?.query?.search?.[0]?.title || '').trim();
  } catch (e) { return ''; }
}
function isRejectedFormat(url) { return /\\.(pdf|tiff?|eps|psd|bmp)(\\?|#|$)/i.test(String(url || '')); }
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
async function resolveWiki(wiki_query, name) {
  for (const query of [wiki_query, name].filter(Boolean)) {
    let title = query;
    let summary = await restSummary.call(this, title);
    let thumb = pickThumbUrl(summary);
    if (!thumb) {
      const found = await searchTitle.call(this, query);
      if (found) {
        title = found;
        summary = await restSummary.call(this, title);
        thumb = pickThumbUrl(summary);
      }
    }
    if (!thumb) continue;
    const url = normalizeFetchUrl(thumb);
    if (!url || !/^https:\\/\\/upload\\.wikimedia\\.org\\//i.test(url)) continue;
    return {
      wiki_hit: true,
      wiki_image_url: url,
      wiki_page_title: String(summary?.title || title || query),
    };
  }
  return { wiki_hit: false, wiki_image_url: '', wiki_page_title: '' };
}
const wiki = await resolveWiki.call(this, j.wiki_query, j.name);
return [{ json: { ...j, ...wiki } }];
`,
    },
    output: [{ name: 'Sonos', wiki_hit: true, wiki_image_url: 'https://upload.wikimedia.org/x.png' }],
  },
});

const ifWiki = ifElse({
  version: 2.2,
  config: {
    name: 'IF Wiki Hit',
    parameters: {
      conditions: {
        options: { caseSensitive: true, leftValue: '', typeValidation: 'loose', version: 2 },
        conditions: [{
          id: 'wiki-true',
          leftValue: expr('{{ $json.wiki_hit }}'),
          operator: { type: 'boolean', operation: 'true', singleValue: true },
          rightValue: '',
        }],
        combinator: 'and',
      },
    },
    output: [[{ wiki_hit: true }], [{ wiki_hit: false }]],
  },
});

const buildPersist = node({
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
].join(' ');
return { json: { ...j, command } };
`,
    },
    output: [{ command: '/home/tyger/n8n/data/scripts/persist-dict-identity-host.sh url ...' }],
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
    credentials: { sshPassword: newCredential('SSH Password account', 'gyTR1kyG9Wo47nTd') },
    onError: 'continueRegularOutput',
    output: [{ stdout: '{"ok":true}' }],
  },
});

const parsePersistNode = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Parse Persist',
    parameters: {
      mode: 'runOnceForEachItem',
      jsCode: `
const prev = $('Resolve Wiki').item.json;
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
    name: prev.name,
    role: prev.role,
    asset_id: prev.asset_id,
    wiki_hit: true,
    persist_ok: !!parsed.ok,
    persist_reason: parsed.reason || '',
    runtime_path: parsed.runtime_path || '',
    added: parsed.ok ? 1 : 0,
  },
};
`,
    },
    output: [{ persist_ok: true, added: 1, name: 'Sonos' }],
  },
});

const recordSkipNode = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Record Skip',
    parameters: {
      mode: 'runOnceForAllItems',
      jsCode: `
const j = $input.first().json;
return [{
  json: {
    name: j.name,
    role: j.role,
    asset_id: j.asset_id,
    wiki_hit: !!j.wiki_hit,
    persist_ok: false,
    persist_reason: j.wiki_hit ? 'skipped' : 'wiki_miss',
    added: 0,
  },
}];
`,
    },
    output: [{ persist_ok: false, added: 0, persist_reason: 'wiki_miss' }],
  },
});

const summarizeNode = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Summarize Catchup',
    parameters: {
      mode: 'runOnceForAllItems',
      jsCode: `
const items = $input.all().map((i) => i.json);
const added = items.filter((x) => x.persist_ok).length;
const wikiMiss = items.filter((x) => x.persist_reason === 'wiki_miss').length;
const fail = items.filter((x) => x.wiki_hit && !x.persist_ok).length;
const names = items.filter((x) => x.persist_ok).map((x) => x.name).slice(0, 20);
return [{
  json: {
    added_total: added,
    wiki_miss: wikiMiss,
    persist_fail: fail,
    processed: items.length,
    telegram_text:
      'Dict Catchup done.\\nTried: ' + items.length +
      '\\nAdded: ' + added +
      '\\nWiki miss: ' + wikiMiss +
      '\\nPersist fail: ' + fail +
      (names.length ? '\\n\\n' + names.map((n) => '- ' + n).join('\\n') : ''),
  },
}];
`,
    },
    output: [{ telegram_text: 'Dict Catchup done.', added_total: 1 }],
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
      additionalFields: { appendAttribution: false },
    },
    credentials: { telegramApi: newCredential('Telegram HITL', 'Vdtp7NPF2ICgH5l8') },
    executeOnce: true,
    output: [{ ok: true }],
  },
});

export default workflow('dict-catchup-10135', 'Dict Catchup 10135')
  .add(note)
  .add(manualTrigger)
  .to(seedDiff)
  .to(
    ifEmpty
      .onTrue(emptyTelegram)
      .onFalse(
        loop
          .onEachBatch(
            resolveWiki.to(
              ifWiki
                .onTrue(
                  buildPersist
                    .to(persistSsh)
                    .to(parsePersistNode)
                    .to(nextBatch(loop))
                )
                .onFalse(
                  recordSkipNode.to(nextBatch(loop))
                )
            )
          )
          .onDone(summarizeNode.to(telegramSummary))
      )
  );
