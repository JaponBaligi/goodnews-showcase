const fs = require('fs');
const fileId = $('Set').first().json.fileId;
const primary = `/data/voices/${fileId}.wav`;
const persist = `/data/voices/${fileId}.persist.wav`;
const voiceInput = fs.existsSync(primary)
  ? primary
  : (fs.existsSync(persist) ? persist : primary);
const voiceOutput = `/data/voices/${fileId}_extended.wav`;
const targetDuration = $('Calculate Target Duration').first().json.targetDuration;

if (!fs.existsSync(voiceInput)) {
  throw new Error(
    `TTS wav missing (${primary}). File was never saved, wiped mid-cook, or Clear Workspace ran early.`,
  );
}

const command = `docker exec n8n ffmpeg -y -i "${voiceInput}" -f lavfi -t 2 -i anullsrc=channel_layout=mono:sample_rate=22050 -filter_complex "[0:a][1:a]concat=n=2:v=0:a=1" "${voiceOutput}"`;
return [
  {
    json: {
      command,
      voiceInput,
      voiceOutput,
      targetDuration,
    },
  },
];
