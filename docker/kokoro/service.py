import io
import json
import time
import wave
from http.server import BaseHTTPRequestHandler, HTTPServer

import numpy as np
import onnxruntime as ort
from kokoro_onnx import Kokoro

ort.disable_telemetry_events()
options = ort.SessionOptions()
options.intra_op_num_threads = 1
options.inter_op_num_threads = 1
session = ort.InferenceSession("model.onnx", options, providers=["CPUExecutionProvider"])
model = Kokoro.from_session(session, "voices.bin")


class VoiceHandler(BaseHTTPRequestHandler):
    def do_GET(self):
        self.send_response(204 if self.path == "/health" else 404)
        self.end_headers()

    def do_POST(self):
        if self.path != "/speech":
            return self.send_error(404)
        try:
            size = int(self.headers.get("Content-Length", "0"))
            if not 0 < size <= 4096:
                return self.send_error(400)
            data = json.loads(self.rfile.read(size))
            text, voice, speed = data["text"], data["voice"], float(data["speed"])
            if not 0 < len(text.strip()) <= 240 or not 0.75 <= speed <= 1.25:
                return self.send_error(400)
            if voice not in ("am_michael", "af_heart", "af_bella"):
                return self.send_error(400)
        except (KeyError, ValueError, TypeError, AttributeError):
            return self.send_error(400)

        started = time.monotonic()
        try:
            samples, rate = model.create(text, voice=voice, speed=speed, lang="en-us")
            if not 0 < len(samples) <= 30 * rate or not np.isfinite(samples).all():
                return self.send_error(422)
            buffer = io.BytesIO()
            with wave.open(buffer, "wb") as wav:
                wav.setparams((1, 2, rate, 0, "NONE", ""))
                wav.writeframes((np.clip(samples, -1, 1) * 32767).astype("<i2").tobytes())
        except Exception as exc:
            print("Synthesis failed:", type(exc).__name__)
            return self.send_error(500)
        print(f"Rendered {len(samples)/rate:.2f}s in {time.monotonic()-started:.2f}s")
        self.send_response(200)
        self.send_header("Content-Type", "audio/wav")
        self.send_header("Content-Length", str(buffer.tell()))
        self.end_headers()
        self.wfile.write(buffer.getvalue())


# One request at a time. No listener-facing ports or runtime model downloads.
print("Kokoro CPU ready")
HTTPServer(("0.0.0.0", 8880), VoiceHandler).serve_forever()
