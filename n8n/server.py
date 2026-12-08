from fastapi import FastAPI, File, UploadFile, HTTPException, Depends
from fastapi.security import APIKeyHeader
from faster_whisper import WhisperModel
import tempfile
import os
import shutil

API_KEY = os.getenv("ASR_API_KEY")
api_key_header = APIKeyHeader(name="X-API-Key", auto_error=False)

def verify_api_key(key: str = Depends(api_key_header)):
    if not API_KEY or key != API_KEY:
        raise HTTPException(status_code=401, detail="Unauthorized")

app = FastAPI()

model = WhisperModel(
    "medium",
    device="cpu",
    compute_type="int8"
)

MAX_FILE_SIZE = 25 * 1024 * 1024  # 25 MB
ALLOWED_TYPES = {"audio/mpeg", "audio/mp3", "audio/wav", "audio/x-wav"}

@app.post("/asr", dependencies=[Depends(verify_api_key)])
async def transcribe(file: UploadFile = File(...)):
    if file.content_type not in ALLOWED_TYPES:
        raise HTTPException(status_code=415, detail="Unsupported file type")

    contents = await file.read()
    if len(contents) > MAX_FILE_SIZE:
        raise HTTPException(status_code=413, detail="File too large")

    tmp_file = tempfile.NamedTemporaryFile(delete=False, suffix=".audio")
    try:
        tmp_file.write(contents)
        tmp_file.close()

        segments, info = model.transcribe(
            tmp_file.name,
            word_timestamps=True
        )

        return {
            "language": info.language,
            "segments": [
                {
                    "start": s.start,
                    "end": s.end,
                    "text": s.text,
                    "words": [
                        {
                            "word": w.word,
                            "start": w.start,
                            "end": w.end
                        } for w in (s.words or [])
                    ]
                } for s in segments
            ]
        }
    finally:
        os.unlink(tmp_file.name)

