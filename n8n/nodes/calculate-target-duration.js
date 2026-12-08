function asrFallbackDuration() {
  const sources = ['Correct ASR Names', 'Faster Whisper ASR'];
  for (const name of sources) {
    try {
      if (!$(name).isExecuted) continue;
      const asr = $(name).first().json || {};
      const ends = (asr.segments || [])
        .map((s) => Number(s.end) || 0)
        .filter((n) => Number.isFinite(n) && n > 0);
      if (ends.length) return Math.max(...ends);
    } catch (e) {
      // try next source
    }
  }
  return 0;
}

const raw = $('Normalize Duration').first().json.stdout
  ?? $('Normalize Duration').first().json.voiceDuration;
let voiceDuration = parseFloat(String(raw ?? '').replace(',', '.').trim());
let durationSource = 'ffprobe';

if (!Number.isFinite(voiceDuration) || voiceDuration < 1) {
  const asrDur = asrFallbackDuration();
  if (asrDur >= 1) {
    voiceDuration = asrDur;
    durationSource = 'asr';
  }
}

const targetDuration = (Number.isFinite(voiceDuration) ? voiceDuration : 0) + 2;

if (!Number.isFinite(voiceDuration) || voiceDuration < 1) {
  let fileId = '';
  try {
    fileId = String($('Set').first().json.fileId || '');
  } catch (e) {}
  throw new Error(
    `Voice duration invalid (${raw}). TTS missing or ffprobe failed`
    + (fileId ? ` (fileId=${fileId})` : '')
    + ' — re-run from Get TTS.',
  );
}

return {
  json: {
    voiceDuration,
    targetDuration,
    durationSource,
  },
};
