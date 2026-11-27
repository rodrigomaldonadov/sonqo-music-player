"""Proxy local de audio para yt-music-player: FFmpeg + ecualizador de 10 bandas.

Uso (despachado desde ytm_bridge.py o directo):
  audio_proxy <video_id> <gains_csv> [cookies_path]

Imprime UNA línea JSON {"url": "http://127.0.0.1:<puerto>/audio/<token>.mp3"}
y sirve hasta que stdin llegue a EOF o el proceso se termine.
No escribe audio en disco ni registra URLs firmadas.
"""

import hmac
import json
import math
import os
import re
import secrets
import subprocess
import sys
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlsplit

from ytm_bridge import stream

BANDS_HZ = (31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000)
MAX_GAIN_DB = 12.0
CHUNK_SIZE = 16384
VIDEO_ID_PATTERN = re.compile(r"^[A-Za-z0-9_-]{1,32}$")


def parse_gains(gains_csv):
    values = [part.strip() for part in str(gains_csv).split(",")]
    if len(values) != len(BANDS_HZ):
        raise ValueError(f"Se esperaban {len(BANDS_HZ)} ganancias y llegaron {len(values)}")
    gains = []
    for raw in values:
        try:
            value = float(raw)
        except ValueError:
            raise ValueError("Ganancia no numérica en el ecualizador") from None
        if not math.isfinite(value):
            raise ValueError("Ganancia no finita en el ecualizador")
        gains.append(max(-MAX_GAIN_DB, min(MAX_GAIN_DB, value)))
    return gains


def build_filter(gains):
    return ",".join(
        f"equalizer=f={hz}:width_type=o:width=1:g={gain:.2f}"
        for hz, gain in zip(BANDS_HZ, gains)
    )


def ffmpeg_command(ffmpeg, source_url, gains):
    reconnect = []
    if source_url.startswith(("http://", "https://")):
        reconnect = ["-reconnect", "1", "-reconnect_streamed", "1", "-reconnect_delay_max", "5"]
    return [
        ffmpeg, "-hide_banner", "-loglevel", "error", "-nostdin",
        *reconnect,
        "-i", source_url,
        "-vn", "-af", build_filter(gains),
        "-c:a", "libmp3lame", "-b:a", "192k", "-f", "mp3", "pipe:1",
    ]


def _ffmpeg_path():
    import imageio_ffmpeg

    return imageio_ffmpeg.get_ffmpeg_exe()


def _spawn_ffmpeg(cmd):
    flags = getattr(subprocess, "CREATE_NO_WINDOW", 0x08000000) if os.name == "nt" else 0
    return subprocess.Popen(
        cmd,
        stdin=subprocess.DEVNULL,
        stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL,
        creationflags=flags,
    )


def _terminate(proc):
    try:
        if proc.poll() is None:
            proc.kill()
        proc.wait(timeout=5)
    except (OSError, subprocess.TimeoutExpired):
        pass
    finally:
        if proc.stdout:
            proc.stdout.close()


class _Handler(BaseHTTPRequestHandler):
    server_version = "audio-proxy"

    def do_GET(self):
        proxy = self.server.proxy
        if not proxy.is_authorized(urlsplit(self.path).path):
            self.send_error(404)
            return
        try:
            proc = proxy.open_stream()
        except (OSError, RuntimeError):
            self.send_error(503)
            return
        try:
            self.send_response(200)
            self.send_header("Content-Type", "audio/mpeg")
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            while True:
                chunk = proc.stdout.read(CHUNK_SIZE)
                if not chunk:
                    break
                self.wfile.write(chunk)
        except (OSError, ValueError):
            pass
        finally:
            proxy.close_stream(proc)

    def log_message(self, *args):
        pass


class AudioProxy:
    def __init__(self, ffmpeg, source_url, gains):
        self._ffmpeg = ffmpeg
        self._source_url = source_url
        self._gains = gains
        self._token = secrets.token_urlsafe(24)
        self._lock = threading.Lock()
        self._procs = set()
        self._closed = False
        self._worker = None
        self._server = ThreadingHTTPServer(("127.0.0.1", 0), _Handler)
        self._server.daemon_threads = True
        self._server.proxy = self
        self._path = f"/audio/{self._token}.mp3"
        self.url = f"http://127.0.0.1:{self._server.server_address[1]}{self._path}"

    def is_authorized(self, path):
        return hmac.compare_digest(path.encode("utf-8", "replace"), self._path.encode("utf-8"))

    def open_stream(self):
        proc = _spawn_ffmpeg(ffmpeg_command(self._ffmpeg, self._source_url, self._gains))
        with self._lock:
            if self._closed:
                _terminate(proc)
                raise RuntimeError("El proxy de audio está cerrado")
            self._procs.add(proc)
        return proc

    def close_stream(self, proc):
        with self._lock:
            self._procs.discard(proc)
        _terminate(proc)

    def start(self):
        self._worker = threading.Thread(
            target=self._server.serve_forever,
            kwargs={"poll_interval": 0.2},
            daemon=True,
        )
        self._worker.start()

    def close(self):
        with self._lock:
            if self._closed:
                return
            self._closed = True
            procs = list(self._procs)
            self._procs.clear()
        for proc in procs:
            _terminate(proc)
        self._server.shutdown()
        if self._worker:
            self._worker.join(5)
        self._server.server_close()


def _check_video_id(video_id):
    if not VIDEO_ID_PATTERN.match(video_id or ""):
        raise ValueError("Identificador de vídeo no válido")


def open_proxy(video_id, gains_csv, cookies=None):
    _check_video_id(video_id)
    gains = parse_gains(gains_csv)
    ffmpeg = _ffmpeg_path()
    source_url = stream(video_id, cookies)["url"]
    proxy = AudioProxy(ffmpeg, source_url, gains)
    proxy.start()
    return proxy


def _safe_error(exc):
    return re.sub(r"https?://\S+", "<url>", str(exc))[:240]


def _wait_for_eof(stdin, done):
    if stdin is None:
        return
    try:
        while stdin.read(1024):
            pass
    except (OSError, ValueError):
        pass
    done.set()


def serve(video_id, gains_csv, cookies=None, out=None, stdin=None):
    out = out if out is not None else sys.stdout
    stdin = stdin if stdin is not None else sys.stdin
    try:
        proxy = open_proxy(video_id, gains_csv, cookies)
    except Exception as exc:
        print(json.dumps({"error": _safe_error(exc)}), file=out, flush=True)
        return 1

    done = threading.Event()
    threading.Thread(target=_wait_for_eof, args=(stdin, done), daemon=True).start()
    print(json.dumps({"url": proxy.url}), file=out, flush=True)
    try:
        while not done.wait(0.5):
            pass
    except KeyboardInterrupt:
        pass
    finally:
        proxy.close()
    return 0


if __name__ == "__main__":
    args = sys.argv[1:]
    if args and args[0] == "audio_proxy":
        args = args[1:]
    if len(args) < 2:
        print(json.dumps({"error": "faltan argumentos"}))
        sys.exit(2)
    cookies_path = next((a for a in args[2:] if a.endswith(".txt") and os.path.exists(a)), None)
    sys.exit(serve(args[0], args[1], cookies_path))
