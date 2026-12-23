"""
StaffFlow PP-OCRv5 Server (Optional Self-Hosted PaddleOCR Backend)
Run:
  pip install fastapi uvicorn paddleocr paddlepaddle pillow
  uvicorn server:app --host 0.0.0.0 --port 8000
"""
import base64
import io
from fastapi import FastAPI
from pydantic import BaseModel
from PIL import Image
import numpy as np
from paddleocr import PaddleOCR

app = FastAPI(title="StaffFlow PP-OCR Server")
ocr = PaddleOCR(use_angle_cls=True, lang="vi", show_log=False)


class OcrRequest(BaseModel):
    image_base64: str


@app.post("/ocr")
def run_ppocr(req: OcrRequest):
    img_bytes = base64.b64decode(req.image_base64)
    image = Image.open(io.BytesIO(img_bytes)).convert("RGB")
    result = ocr.ocr(np.array(image), cls=True)
    items = []
    for page in result or []:
        for line in page or []:
            box, (text, score) = line
            items.append({
                "box": [[float(p[0]), float(p[1])] for p in box],
                "text": str(text),
                "score": float(score),
            })
    return {"results": items}
