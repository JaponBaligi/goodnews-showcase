const fs = require('fs');
const videoTrimmed = $('Trim Vid Command').first().json.outputPath;
const fileId = $('Set').first().json.fileId;
const voiceExtended = `/data/voices/${fileId}_extended.wav`;
const musicTrimmed = $('Trim Music Command').first().json.musicOutput;
const subtitleFile = `/data/subtitles/${fileId}.ass`;
const fontsDir = `/data/fonts/`;
const fontName = 'DynaPuff';
const outputVideo = `/data/output/${fileId}.mp4`;
const targetDuration = $('Calculate Target Duration').first().json.targetDuration;

if (!fs.existsSync(voiceExtended)) {
  throw new Error(
    `Extended voice missing (${voiceExtended}). TTS was deleted or extend failed — re-run from Get TTS.`,
  );
}

// Coverage gate - trust Set Image Result (Aggregate already demoted weak identity / junk).
try {
  if ($('Set Image Result').isExecuted) {
    const img = $('Set Image Result').first().json;
    const n = Number(img.image_count) || (img.image_timeline || []).length || 0;
    const junkOnly = !!img.junk_only;
    const coverageOk = img.coverage_ok !== false;
    const expectedCount = Number(img.expected_count) || 0;
    const bareBake = n === 0 && expectedCount === 0;
    if ((!coverageOk && !bareBake) || junkOnly) {
      throw new Error(
        `Image coverage too weak: count=${n} junk_only=${junkOnly} ` +
        `coverage_ok=${coverageOk} omitted=${JSON.stringify(img.omitted_segments || [])} ` +
        `missing=${JSON.stringify(img.missing_segments || [])}`,
      );
    }
  }
} catch (e) {
  if (String(e.message || e).includes('Image coverage too weak')) throw e;
}

// Safe-zone layout (9:16 / 1080x1920):
// - Header 0–270: empty (platform UI)
// - B-roll 270–800: overlay top at y=270, max H 530
// - Karaoke ~1000–1180: Create ASS Subtitles (MarginV=740, sides 60/150)
// - Footer 1250–1920: empty (captions / home bar)
const FRAME_W = 1080;
const FRAME_H = 1920;
const HEADER_SAFE_END = 270;
const BROLL_Y = 270;
const BROLL_H_MAX = 530; // 800 - 270
const SIDE_L = 60;
const SIDE_R = 150;
const IMG_MAX_H = BROLL_H_MAX;
const IMG_MAX_W = FRAME_W - SIDE_L - SIDE_R; // 870
const IMG_X_EXPR = `${SIDE_L}+(${IMG_MAX_W}-w)/2`;
const MIN_SHOW = 4.0;

let timeline = [];
let image_tier = 'none';
try {
  if ($('Set Image Result').isExecuted) {
    const img = $('Set Image Result').first().json;
    timeline = (img.image_timeline || []).filter((t) => {
      const p = String(t.path || '');
      if (!p.includes('/data/images/')) return false;
      // reject /data/images/_seg_0.jpg (lost fileId)
      if (/\/data\/images\/_seg_\d+\.\w+$/i.test(p)) return false;
      return true;
    }).map((t) => {
      let p = String(t.path || '');
      const m = p.match(/\/data\/images\/([^/]*)_seg_(\d+)\.(\w+)$/i);
      if (m && !m[1]) {
        try {
          const fid = String($('Set').first().json.fileId || '');
          if (fid) p = `/data/images/${fid}_seg_${m[2]}.${m[3]}`;
        } catch (e) {}
      }
      return { ...t, path: p };
    });
    if (!timeline.length && img.image_paths?.length) {
      timeline = img.image_paths.map((p, i) => ({
        path: p,
        start: i * 6,
        end: Math.min((i + 1) * 6, targetDuration),
      }));
    }
    image_tier = img.image_tier || 'none';
  }
} catch (e) {}

const subFilter = `subtitles=${subtitleFile}:fontsdir=${fontsDir}:force_style='FontName=${fontName}'`;

function buildSlides(segments, duration) {
  if (!segments.length) return [];
  const sorted = [...segments].sort((a, b) => (Number(a.start) || 0) - (Number(b.start) || 0));
  const slides = [];
  for (let i = 0; i < sorted.length; i++) {
    const seg = sorted[i];
    let start = Math.max(0, Number(seg.start) || 0);
    let end = Math.min(duration, Number(seg.end) || duration);
    if (end <= start) end = Math.min(duration, start + MIN_SHOW);

    // Each slide covers only its beat window. Skipped/omitted beats are absent from the
    // timeline; gaps between slides stay blank (background only). Never hold-fill across
    // a missing beat.
    if (i === 0) start = 0;
    if (end - start < MIN_SHOW && i === sorted.length - 1) {
      end = Math.min(duration, Math.max(end, start + MIN_SHOW));
    }

    const clipDur = Math.max(0.8, end - start);
    slides.push({
      path: seg.path,
      start,
      end: start + clipDur,
      clipDur,
    });
  }
  return slides;
}

let command;
const slides = buildSlides(timeline, targetDuration);
if (slides.length) {
  // Plain still inputs only - timing via overlay enable=between.
  let inputArgs = `-i '${videoTrimmed}' -i '${voiceExtended}' -i '${musicTrimmed}'`;
  const filterParts = [
    '[1:a]volume=1.0[voice]',
    '[2:a]volume=0.07[music]',
    '[voice][music]amix=inputs=2:duration=first[audio]',
    '[0:v]crop=ih*9/16:ih,scale=1080:1920[bg]',
  ];
  let vLabel = 'bg';
  let inputIdx = 3;

  for (let i = 0; i < slides.length; i++) {
    const { path, start, end } = slides[i];
    inputArgs += ` -i '${path}'`;
    const imgLabel = `img${i}`;
    const outLabel = `v${i}`;
    const enable = `enable='between(t,${start.toFixed(3)}\\,${end.toFixed(3)})'`;
    filterParts.push(`[${inputIdx}:v]scale=${IMG_MAX_W}:${IMG_MAX_H}:force_original_aspect_ratio=decrease[${imgLabel}]`);
    filterParts.push(`[${vLabel}][${imgLabel}]overlay=${IMG_X_EXPR}:${BROLL_Y}:${enable}[${outLabel}]`);
    vLabel = outLabel;
    inputIdx += 1;
  }

  filterParts.push(`[${vLabel}]${subFilter}[outv]`);
  command = `docker exec n8n sh -c \"ffmpeg -y ${inputArgs} -filter_complex \\\"${filterParts.join(';')}\\\" -map '[outv]' -map '[audio]' -t ${targetDuration} -c:v libx264 -crf 18 -preset veryfast -c:a aac -b:a 256k '${outputVideo}'\"`;
} else {
  command = `docker exec n8n sh -c \"ffmpeg -y -i '${videoTrimmed}' -i '${voiceExtended}' -i '${musicTrimmed}' -filter_complex \\\"[1:a]volume=1.0[voice];[2:a]volume=0.07[music];[voice][music]amix=inputs=2:duration=first[audio]\\\" -vf \\\"crop=ih*9/16:ih,scale=1080:1920,${subFilter}\\\" -map 0:v -map '[audio]' -t ${targetDuration} -c:v libx264 -crf 18 -preset veryfast -c:a aac -b:a 256k '${outputVideo}'\"`;
}


function buildSeoFileName(title, fileId) {
  const words = String(title || '')
    .replace(/[''`']/g, '')
    .replace(/[^A-Za-z0-9]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 3)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1));
  const base = words.length ? words.join('_') : 'Video';
  const short = String(fileId || '').replace(/[^a-zA-Z0-9]/g, '').slice(-4);
  const seoBaseName = short ? (base + '_' + short) : base;
  return { seoBaseName: seoBaseName, seoFileName: seoBaseName + '.mp4' };
}
let storyTitle = '';
try {
  const planner = $('Build Planner User Prompt').first().json;
  if (planner && planner.title) storyTitle = String(planner.title || '');
} catch (e) {}
if (!storyTitle) {
  try {
    const info = $('Get Content Info').first().json;
    const name = String(info.Name || '');
    const spoken = String(info.Text || '');
    const caption = String(info.Caption || '');
    const stop = new Set([
      'that', 'this', 'with', 'from', 'into', 'about', 'after', 'before', 'their',
      'there', 'these', 'those', 'would', 'could', 'should', 'which', 'where', 'while',
      'will', 'just', 'also', 'more', 'most', 'some', 'such', 'only', 'other',
      'launch', 'launches', 'label', 'cash', 'splash', 'publishing', 'news', 'report',
    ]);
    const toks = name.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').split(/\s+/)
      .filter((w) => w.length >= 4 && !stop.has(w));
    const body = spoken.toLowerCase();
    const hits = toks.filter((t) => body.includes(t));
    const ratio = toks.length ? hits.length / toks.length : 1;
    if (toks.length >= 2 && ratio < 0.34) {
      storyTitle = caption.split(/\n+/).map((s) => s.trim()).find(Boolean)
        || spoken.split(/\n+/).map((s) => s.trim()).find(Boolean)
        || name;
    } else {
      storyTitle = name;
    }
  } catch (e) {}
}
const seo = buildSeoFileName(storyTitle, fileId);

return [{
  json: {
    command,
    outputVideo,
    targetDuration,
    image_timeline: timeline,
    image_tier,
    slide_count: slides.length,
    slides,
    seoBaseName: seo.seoBaseName,
    seoFileName: seo.seoFileName,
  },
}];
