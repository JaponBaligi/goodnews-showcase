const j = { ...$json };
const staticData = $getWorkflowStaticData('global');
if (!staticData.segmentImages) staticData.segmentImages = {};
if (!Array.isArray(staticData.omittedSegments)) staticData.omittedSegments = [];
if (!staticData.completedManualSegs) staticData.completedManualSegs = {};
if (!staticData.askSent) staticData.askSent = {};

function toCookPath(p) {
  return String(p || '')
    .replace(/^\/home\/tyger\/n8n\/data/i, '/data')
    .trim();
}

let fileId = String(j.fileId || '');
try {
  if (!fileId || fileId === 'undefined') {
    fileId = String($('Set').first().json.fileId || '');
  }
} catch (e) {}

let segment_index = Number(j.segment_index);
if (!Number.isFinite(segment_index)) segment_index = 0;
let status = String(j.manual_status || '');
let path = toCookPath(j.manual_path || '');
const m = path.match(/\/data\/images\/([^/]+)_seg_(\d+)\.(png|jpe?g|webp)$/i);
if (m) {
  if (!fileId) fileId = m[1];
  segment_index = Number(m[2]);
}

let start = Number(j.start);
let end = Number(j.end);
let dictSrc = String(j.dict_src || j.dict_fallback_src || '');
try {
  const prep = $('Prepare Telegram Ask').all().find(
    (i) => Number(i.json.segment_index) === segment_index,
  );
  if (prep) {
    if (!Number.isFinite(start)) start = Number(prep.json.start);
    if (!Number.isFinite(end)) end = Number(prep.json.end);
    if (!fileId) fileId = String(prep.json.fileId || fileId);
    if (!dictSrc) dictSrc = String(prep.json.dict_src || prep.json.dict_fallback_src || '');
    if (!j.visual_type) j.visual_type = prep.json.visual_type;
    if (j.identity_required == null) j.identity_required = prep.json.identity_required;
  }
} catch (e) {}
if (!Number.isFinite(start)) start = 0;
if (!Number.isFinite(end)) end = 0;

const askKey = `${fileId}_${segment_index}`;

function omit(reason) {
  if (!staticData.omittedSegments.includes(segment_index)) {
    staticData.omittedSegments.push(segment_index);
  }
  staticData.completedManualSegs[askKey] = '__skip__';
  staticData.askSent[askKey] = true;
  return [{ json: { ...j, fileId, segment_index, omit_segment: true, image_tier: 'none', omit_reason: reason } }];
}

function tryIdentityRescue(reason) {
  const vt = String(j.visual_type || '').toLowerCase();
  const need =
    vt === 'portrait' || vt === 'brand' || vt === 'logo' || !!j.identity_required;
  if (!need) return false;
  const rescue = toCookPath(dictSrc);
  if (!rescue.startsWith('/data/image_dictionary/images/')) return false;
  try {
    const fs = require('fs');
    if (!fs.existsSync(rescue)) return false;
    if (!fileId) return false;
    const dest = `/data/images/${fileId}_seg_${segment_index}.png`;
    fs.copyFileSync(rescue, dest);
    path = dest;
    status = 'DICTIONARY';
    j.manual_path = dest;
    j.manual_status = 'DICTIONARY';
    j.register_ok = true;
    j.identity_rescue = true;
    j.identity_rescue_reason = reason;
    return true;
  } catch (e) {
    return false;
  }
}

function tryFilesystemCookFile() {
  if (!fileId) return false;
  try {
    const fs = require('fs');
    const base = `/data/images/${fileId}_seg_${segment_index}`;
    for (const ext of ['png', 'jpg', 'jpeg', 'webp']) {
      const cand = `${base}.${ext}`;
      if (!fs.existsSync(cand)) continue;
      const sz = fs.statSync(cand).size || 0;
      if (sz < 100) continue;
      path = cand;
      status = status && status !== 'WAIT' ? status : 'READY';
      j.manual_path = cand;
      j.manual_status = status;
      j.register_ok = true;
      j.filesystem_rescue = true;
      return true;
    }
  } catch (e) {}
  return false;
}

// /skip means no image for this beat — never substitute dictionary fallback.
if (status === 'SKIP') {
  return omit('skip');
}
if (!j.register_ok) {
  if (!tryIdentityRescue('register_not_ok')) {
    // HITL webhook may have written the cook file while Wait broke .item pairing
    // into Register SSH. Prefer an existing raster over omitting the beat.
    const rescued = tryFilesystemCookFile();
    if (!rescued) return omit('register_not_ok');
  }
}
if (!path) {
  if (!tryIdentityRescue('empty_path')) {
    const rescued = tryFilesystemCookFile();
    if (!rescued) return omit('empty_path');
  }
}
if (!fileId) return omit('missing_fileId');
const cookRe = new RegExp(
  `^/data/images/${fileId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}_seg_${segment_index}\\.(png|jpe?g|webp)$`,
  'i',
);
if (!cookRe.test(path)) {
  if (!tryIdentityRescue('path_mismatch')) return omit('path_mismatch');
  if (!cookRe.test(path)) return omit('path_mismatch');
}

const image_tier = status === 'WIKIPEDIA'
  ? 'wikimedia'
  : (status === 'AUTOFIT' || status === 'DICTIONARY') ? 'dictionary' : 'manual';

staticData.segmentImages[String(segment_index)] = {
  segment_index,
  start,
  end,
  path,
  local_path: path,
  fileName: path,
  image_tier,
  search_keyword: j.wiki_page_title || j.brief || j.search_keyword || '',
  drive_link: '',
  fileId,
  dictionary_hit: status === 'AUTOFIT' || status === 'DICTIONARY',
  visual_type: j.visual_type,
  identity_rescue: !!j.identity_rescue,
};
staticData.completedManualSegs[askKey] = path;
staticData.askSent[askKey] = true;

return [{
  json: {
    ...j,
    fileId,
    segment_index,
    start,
    end,
    local_path: path,
    fileName: path,
    manual_path: path,
    manual_status: status,
    image_tier,
    omit_segment: false,
  },
}];
