import os
import subprocess
import tempfile
from fastapi import FastAPI, Header, HTTPException, Response
from pydantic import BaseModel
from typing import Optional

app = FastAPI()
API_KEY = os.environ.get("PIPER_API_KEY", "")
VOICES_DIR = "/app/voices"

class TTSRequest(BaseModel):
    text: str
    model: str = "en_US-lessac-medium"
    speaker_id: int = 0
    noise_scale: Optional[float] = 0.5
    noise_w: Optional[float] = 0.5
    length_scale: Optional[float] = 1.1

@app.post("/tts")
async def tts(req: TTSRequest, x_api_key: str = Header(default="")):
    if API_KEY and x_api_key != API_KEY:
        raise HTTPException(status_code=401, detail="Unauthorized")

    model_path = f"{VOICES_DIR}/{req.model}.onnx"
    if not os.path.exists(model_path):
        raise HTTPException(
            status_code=400,
            detail=f"Model '{req.model}' not found. Available: {get_available_models()}"
        )

    with tempfile.NamedTemporaryFile(suffix=".wav", delete=False) as f:
        out_path = f.name

    try:
        subprocess.run(
            [
                "/app/piper/piper",
                "--model", model_path,
                "--output_file", out_path,
                "--speaker", str(req.speaker_id),
                "--noise_scale", str(req.noise_scale),
                "--noise_w", str(req.noise_w),
                "--length_scale", str(req.length_scale),
            ],
            input=req.text.encode(),
            check=True, capture_output=True
        )
        with open(out_path, "rb") as f:
            audio = f.read()
        return Response(content=audio, media_type="audio/wav")
    finally:
        os.unlink(out_path)

def get_available_models():
    try:
        return [f.replace(".onnx", "") for f in os.listdir(VOICES_DIR) if f.endswith(".onnx")]
    except Exception:
        return []

@app.get("/voices")
async def list_voices(x_api_key: str = Header(default="")):
    if API_KEY and x_api_key != API_KEY:
        raise HTTPException(status_code=401, detail="Unauthorized")
    return {"available_models": get_available_models()}

@app.get("/health")
async def health():
    return {"status": "ok", "available_models": get_available_models()}
