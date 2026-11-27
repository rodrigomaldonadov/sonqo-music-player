"""Puente Python para yt-music-player.

Comandos:
  search <query> [cookies_path]     -> JSON array de canciones
  stream <video_id> [cookies_path]  -> JSON {"url": "..."}
  playlists [cookies_path]          -> JSON array de playlists de la biblioteca
  playlist <id> [cookies_path]      -> JSON array de canciones de una playlist
  history [cookies_path]            -> JSON array de escuchadas recientemente
  liked [cookies_path]              -> JSON array de Me gusta
  lyrics <video_id> [cookies_path]  -> JSON {"lyrics": ..., "source": ..., "synced": ...}
  loudness <video_id> [cookies_path] -> JSON {"loudnessLkfs": number|null}
  transition <video_id> [cookies_path] -> JSON {"crossfadeMs": 3000|6000|9000, "transitionAt": number, "startAt": number, "duration": number}
  resolve_artist <name> [cookies_path] -> JSON {"id": "UC...", "name": "..."}
  resolve_album <video_id> <title> <artist> [cookies_path] -> JSON {"id": "MPRE...", "name": "..."}
  alternatives <video_id> <title> <artist> <duration> <album> [cookies_path] -> JSON array de alternativas reproducibles
  audio_proxy <video_id> <gains_csv> [cookies_path] -> JSON {"url": "http://127.0.0.1:..."}
  rate <video_id> <like|dislike|remove> [cookies_path] -> JSON {"ok": true}
  update [force]                    -> JSON {"updated": bool, "version": "..."}
  login <cookies_output_path>       -> (legado) abre Chrome y guarda cookies
"""

import array
import json
import math
import os
import re
import shutil
import subprocess
import sys
import time
import unicodedata
from concurrent.futures import ThreadPoolExecutor
from statistics import median


def _client(cookies):
    from ytmusicapi import YTMusic
    if not cookies:
        return YTMusic()

    # ytmusicapi necesita un JSON de cabeceras; las cookies de la app se guardan
    # en formato Netscape (que yt-dlp sí entiende). Lo convertimos una sola vez.
    auth_json = cookies + ".auth.json"
    if not os.path.exists(auth_json) or os.path.getmtime(auth_json) < os.path.getmtime(cookies):
        from ytmusicapi.auth.browser import setup_browser
        pairs = []
        with open(cookies, encoding="utf-8") as handle:
            for line in handle:
                if not line.strip() or line.startswith("#"):
                    continue
                parts = line.rstrip("\n").split("\t")
                if len(parts) >= 7:
                    pairs.append(parts[5] + "=" + parts[6])
        if not pairs:
            raise RuntimeError("El archivo de cookies está vacío")
        import hashlib
        import time
        sapisid = next(
            (item.split("=", 1)[1] for item in pairs if item.startswith("SAPISID=")),
            "",
        )
        timestamp = int(time.time())
        digest = hashlib.sha1(
            f"{timestamp} {sapisid} https://music.youtube.com".encode()
        ).hexdigest()
        headers_raw = (
            "cookie: " + "; ".join(pairs) + "\n"
            "x-goog-authuser: 0\n"
            "origin: https://music.youtube.com\n"
            f"authorization: SAPISIDHASH {timestamp}_{digest}\n"
        )
        setup_browser(filepath=auth_json, headers_raw=headers_raw)
    return YTMusic(auth_json)


def _track(item, fallback_thumb="", fallback_album=None, fallback_album_id=None, fallback_artist_id=None, fallback_artist_name=None):
    video_id = item.get("videoId")
    if not video_id:
        return None
    artists = [
        {"name": a.get("name", ""), "id": a.get("id")}
        for a in (item.get("artists") or [])
        if isinstance(a, dict) and a.get("name")
    ]
    artist = ", ".join(a["name"] for a in artists) or item.get("uploader") or "Desconocido"
    if not artists:
        artists = [{"name": artist, "id": fallback_artist_id}]
    if fallback_artist_id and fallback_artist_name:
        wanted = fallback_artist_name.casefold()
        for entry in artists:
            if entry["name"].casefold() == wanted and not entry.get("id"):
                entry["id"] = fallback_artist_id
                break
    artist_id = item.get("browseId") if item.get("resultType") == "artist" else None
    if not artist_id:
        artist_id = next((a.get("id") for a in artists if a.get("id")), fallback_artist_id)
    thumb = _thumb(item) or fallback_thumb or ("https://i.ytimg.com/vi/" + video_id + "/hqdefault.jpg")
    album = item.get("album") or {}
    album_name = (album.get("name") if isinstance(album, dict) else album) or fallback_album
    album_id = None
    if isinstance(album, dict):
        album_id = album.get("browseId") or album.get("id")
    album_id = album_id or item.get("albumId") or fallback_album_id
    return {
        "id": video_id,
        "title": item.get("title", ""),
        "artist": artist,
        "artists": artists,
        "duration": item.get("duration") or "0:00",
        "thumbnail": thumb,
        "album": album_name,
        "artistId": artist_id,
        "albumId": album_id,
    }


def _tracks(items, fallback_thumb="", fallback_album=None, fallback_album_id=None, fallback_artist_id=None, fallback_artist_name=None):
    out = []
    for item in items or []:
        track = _track(item, fallback_thumb, fallback_album, fallback_album_id, fallback_artist_id, fallback_artist_name)
        if track:
            out.append(track)
    return out


def search(query, cookies):
    return _tracks(_client(cookies).search(query, filter="songs", limit=20))


def _friendly_stream_error(line):
    text = re.sub(r"https?://\S+", "<url>", line.strip())
    text = re.sub(r"^ERROR:\s*\[youtube\]\s*\S+:\s*", "", text)
    normalized = text.casefold()
    if (
        "video unavailable" in normalized
        or "this video is not available" in normalized
        or "el vídeo no está disponible" in normalized
        or "este vídeo no está disponible" in normalized
    ):
        return "El vídeo no está disponible en YouTube."
    if "sign in to confirm" in normalized:
        return "YouTube requiere iniciar sesión para reproducir este vídeo."
    if "private video" in normalized:
        return "Este vídeo es privado."
    if "members-only" in normalized or "members only" in normalized:
        return "Este vídeo es exclusivo para miembros."
    if "age-restricted" in normalized or "age restricted" in normalized:
        return "Este vídeo tiene restricción de edad."
    if "requested format is not available" in normalized:
        return "YouTube no ofrece un formato de audio reproducible."
    return text[:240]


def _is_manifest_url(url):
    normalized = url.lower()
    return "m3u8" in normalized or "/manifest/" in normalized


def _frozen_ytdlp_options(cookies):
    options = {
        "quiet": True,
        "no_warnings": True,
        "skip_download": True,
        "remote_components": {"ejs:github"},
    }
    if cookies:
        options["cookiefile"] = cookies
    node = shutil.which("node")
    if node:
        options["js_runtimes"] = {"node": {"path": node}}
    return options


def _resolve_stream_frozen(video_id, cookies, selector):
    from yt_dlp import YoutubeDL

    options = _frozen_ytdlp_options(cookies)
    options.update({"format": selector, "noplaylist": True})
    try:
        with YoutubeDL(options) as downloader:
            info = downloader.extract_info(
                "https://www.youtube.com/watch?v=" + video_id,
                download=False,
            )
    except Exception as exc:
        return "", _friendly_stream_error(str(exc))
    formats = info.get("requested_formats") or [info]
    urls = [fmt.get("url") for fmt in formats if isinstance(fmt, dict) and fmt.get("url")]
    direct = next((url for url in urls if not _is_manifest_url(url)), "")
    if direct:
        return direct, ""
    if any(_is_manifest_url(url) for url in urls):
        return "", "YouTube solo devolvió un manifiesto HLS/DASH no reproducible en WebView2"
    return "", "yt-dlp no devolvió una URL"


def _resolve_stream(video_id, cookies, selector):
    if getattr(sys, "frozen", False):
        return _resolve_stream_frozen(video_id, cookies, selector)
    cmd = [sys.executable, "-m", "yt_dlp"]
    if cookies:
        cmd += ["--cookies", cookies]
    node = shutil.which("node")
    if node:
        cmd += ["--js-runtimes", f"node:{node}"]
    cmd += ["--remote-components", "ejs:github"]
    cmd += [
        "-f", selector,
        "-g", "--no-warnings",
        "https://www.youtube.com/watch?v=" + video_id,
    ]
    flags = getattr(subprocess, "CREATE_NO_WINDOW", 0x08000000) if os.name == "nt" else 0
    try:
        proc = subprocess.run(cmd, capture_output=True, text=True, creationflags=flags, timeout=45)
    except subprocess.TimeoutExpired:
        return "", "yt-dlp agotó el tiempo de espera"
    urls = [line for line in proc.stdout.splitlines() if line.startswith("http")]
    url = next((candidate for candidate in urls if not _is_manifest_url(candidate)), "")
    if url:
        return url, ""
    if any(_is_manifest_url(candidate) for candidate in urls):
        return "", "YouTube solo devolvió un manifiesto HLS/DASH no reproducible en WebView2"
    error_line = next((line for line in proc.stderr.splitlines() if line.startswith("ERROR:")), "")
    if error_line:
        return "", _friendly_stream_error(error_line)
    if proc.returncode:
        return "", f"yt-dlp terminó con código {proc.returncode}"
    return "", "yt-dlp no devolvió una URL"


UPDATE_MARKER = os.path.join(os.path.expanduser("~"), ".ytmusicme", "ytdlp-check")
UPDATE_INTERVAL = 7 * 24 * 3600
FORCED_UPDATE_MARKER = UPDATE_MARKER + ".forced"
FORCED_UPDATE_INTERVAL = 3600
_updated_once = False


def _version():
    try:
        import yt_dlp
        return getattr(yt_dlp.version, "__version__", "desconocida")
    except Exception:
        return "desconocida"


def update_ytdlp(force=False):
    """Actualiza yt-dlp como máximo una vez por semana o una vez por proceso forzado."""
    global _updated_once
    if getattr(sys, "frozen", False):
        return {"updated": False, "version": _version(), "error": "yt-dlp se actualiza con Sonqo"}
    now = time.time()
    if not force and os.path.exists(UPDATE_MARKER):
        if now - os.path.getmtime(UPDATE_MARKER) < UPDATE_INTERVAL:
            return {"updated": False, "version": _version()}
    if force and _updated_once:
        return {"updated": False, "version": _version()}
    _updated_once = True
    try:
        os.makedirs(os.path.dirname(UPDATE_MARKER), exist_ok=True)
        proc = subprocess.run(
            [sys.executable, "-m", "pip", "install", "--disable-pip-version-check", "-q", "-U", "yt-dlp"],
            capture_output=True,
            text=True,
            timeout=180,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0x08000000) if os.name == "nt" else 0,
        )
        if proc.returncode != 0:
            return {"updated": False, "version": _version(), "error": (proc.stderr or "")[-300:]}
        with open(UPDATE_MARKER, "w", encoding="utf-8") as handle:
            handle.write(str(now))
        return {"updated": True, "version": _version()}
    except Exception as exc:
        return {"updated": False, "version": _version(), "error": str(exc)[:300]}


def _force_update_ytdlp():
    """Limita actualizaciones automáticas entre procesos independientes del puente."""
    now = time.time()
    try:
        if os.path.exists(FORCED_UPDATE_MARKER):
            if now - os.path.getmtime(FORCED_UPDATE_MARKER) < FORCED_UPDATE_INTERVAL:
                return {"updated": False, "version": _version(), "throttled": True}
        os.makedirs(os.path.dirname(FORCED_UPDATE_MARKER), exist_ok=True)
        with open(FORCED_UPDATE_MARKER, "w", encoding="utf-8") as handle:
            handle.write(str(now))
    except OSError:
        pass
    return update_ytdlp(force=True)


UNAVAILABLE_REASONS = (
    "El vídeo no está disponible",
    "Este vídeo es privado",
    "Este vídeo es exclusivo para miembros",
    "Este vídeo tiene restricción de edad",
)


def _source_unavailable(errors):
    return any(reason in error for error in errors for reason in UNAVAILABLE_REASONS)


def _stream_once(video_id, cookies):
    errors = []
    for use_cookies in [False, True] if cookies else [False]:
        for selector in ["bestaudio[ext=m4a]/bestaudio", "bestaudio", "best[acodec!=none]/best", "best"]:
            url, reason = _resolve_stream(video_id, cookies if use_cookies else None, selector)
            if url:
                return url, errors
            errors.append(reason or "YouTube no devolvió una URL de audio")
            if any(marker in reason for marker in UNAVAILABLE_REASONS):
                break
    return None, errors


def _stream_error(errors):
    details = list(dict.fromkeys(errors))[-2:]
    return RuntimeError("No se pudo resolver el audio. " + " ".join(details))


def stream(video_id, cookies):
    # Con cookies, YouTube suele devolver una respuesta sin formatos de audio
    # para vídeos públicos. Probamos primero sin cookies y luego con ellas.
    url, errors = _stream_once(video_id, cookies)
    if url:
        return {"url": url}
    if _source_unavailable(errors):
        raise _stream_error(errors)
    # YouTube cambia el formato con frecuencia: actualizamos como máximo una vez
    # por hora entre procesos y repetimos la resolución antes de rendirnos.
    _force_update_ytdlp()
    url, errors = _stream_once(video_id, cookies)
    if url:
        return {"url": url}
    raise _stream_error(errors)


def _thumb(item):
    thumbs = item.get("thumbnails") or []
    url = thumbs[-1].get("url", "") if thumbs else ""
    return "https:" + url if url.startswith("//") else url


def _artist_key(name):
    normalized = unicodedata.normalize("NFKD", name).casefold()
    return "".join(char for char in normalized if not unicodedata.combining(char) and char.isalnum())


def _artist_match_key(name):
    without_topic = re.sub(r"\s*[-–—]\s*topic\s*$", "", str(name or ""), flags=re.IGNORECASE)
    return _artist_key(without_topic)


def resolve_artist(name, cookies):
    """Resuelve un artista sin ID solo si hay una coincidencia exacta inequívoca."""
    query = name.strip()
    if not query:
        raise RuntimeError("Nombre de artista vacío")
    results = _client(cookies).search(query, filter="artists", limit=10) or []
    matches = {}
    for item in results:
        artist_name = item.get("artist") or item.get("name") or ""
        browse_id = item.get("browseId")
        if browse_id and _artist_key(artist_name) == _artist_key(query):
            matches[browse_id] = artist_name
    if len(matches) == 1:
        browse_id, artist_name = next(iter(matches.items()))
        return {"id": browse_id, "name": artist_name}
    if len(matches) > 1:
        raise RuntimeError("Hay varios artistas con ese nombre")
    raise RuntimeError("No se encontró una coincidencia exacta")


def resolve_album(video_id, title, artist, cookies):
    """Resuelve el álbum desde la canción concreta y evita ediciones ambiguas."""
    query = title.strip()
    if not query:
        raise RuntimeError("Título de canción vacío")
    client = _client(cookies)
    results = client.search(f"{query} {artist}".strip(), filter="songs", limit=20) or []
    exact_video = next((item for item in results if item.get("videoId") == video_id), None)
    if exact_video:
        album = exact_video.get("album") or {}
        album_id = album.get("browseId") or album.get("id") if isinstance(album, dict) else None
        album_id = album_id or exact_video.get("albumId")
        if album_id:
            return {"id": album_id, "name": album.get("name", query) if isinstance(album, dict) else query}
    title_key = _artist_key(query)
    artist_key = _artist_key(artist)
    matches = {}
    for item in results:
        if _artist_key(item.get("title") or "") != title_key:
            continue
        names = [a.get("name") for a in (item.get("artists") or []) if isinstance(a, dict)]
        if artist_key and not any(_artist_key(name) == artist_key for name in names):
            continue
        album = item.get("album") or {}
        album_id = album.get("browseId") or album.get("id") if isinstance(album, dict) else None
        album_id = album_id or item.get("albumId")
        if album_id:
            matches[album_id] = album.get("name", query) if isinstance(album, dict) else query
    if len(matches) == 1:
        album_id, album_name = next(iter(matches.items()))
        return {"id": album_id, "name": album_name}
    if len(matches) > 1:
        raise RuntimeError("Hay varias ediciones de ese álbum")
    raise RuntimeError("No se encontró el álbum de esta canción")


def find_alternatives(video_id, title, artist, duration, album, cookies):
    """Busca alternativas de una pista caída y valida hasta seis candidatos.

    Exige título normalizado exacto, todos los artistas originales y la misma
    duración cuando la original es válida. Prioriza el álbum original y solo
    devuelve candidatos reproducibles, sin imprimir ni registrar URLs firmadas.
    """
    results = _client(cookies).search(f"{title} {artist}", filter="songs", limit=20) or []
    title_key = _artist_key(title or "")
    wanted_duration = _duration_seconds(duration)
    wanted_artists = set()
    for name in str(artist or "").split(","):
        key = _artist_match_key(name)
        if key:
            wanted_artists.add(key)

    matches = []
    for item in results:
        candidate_id = item.get("videoId")
        if not candidate_id or candidate_id == video_id:
            continue
        if _artist_key(item.get("title") or "") != title_key:
            continue
        if wanted_duration is not None and _duration_seconds(item.get("duration")) != wanted_duration:
            continue
        candidate_artists = set()
        for entry in item.get("artists") or []:
            if isinstance(entry, dict):
                key = _artist_match_key(entry.get("name"))
                if key:
                    candidate_artists.add(key)
        if not candidate_artists and item.get("uploader"):
            key = _artist_match_key(item.get("uploader"))
            if key:
                candidate_artists.add(key)
        if wanted_artists and not wanted_artists.issubset(candidate_artists):
            continue
        matches.append(item)

    album_name = str(album or "").strip()

    def album_rank(item):
        candidate_album = item.get("album") or {}
        candidate_name = candidate_album.get("name") if isinstance(candidate_album, dict) else candidate_album
        return 0 if _artist_key(str(candidate_name or "")) == _artist_key(album_name) else 1

    if album_name:
        matches.sort(key=album_rank)

    def validate(item):
        try:
            url, _ = _stream_once(item["videoId"], cookies)
        except Exception:  # Un candidato fallido no impide probar los demás.
            return None
        if not url:
            return None
        track = _track(item)
        if not track:
            return None
        track["thumbnail"] = f"https://i.ytimg.com/vi/{track['id']}/hqdefault.jpg"
        return {"track": track, "url": url}

    candidates = matches[:6]
    if not candidates:
        return []
    with ThreadPoolExecutor(max_workers=min(3, len(candidates))) as pool:
        return [alternative for alternative in pool.map(validate, candidates) if alternative]


def artist_page(browse_id, cookies):
    data = _client(cookies).get_artist(browse_id)
    artist_id = data.get("channelId") or browse_id
    popular = _tracks(
        (data.get("songs") or {}).get("results") or [],
        fallback_artist_id=artist_id,
        fallback_artist_name=data.get("name"),
    )
    albums = []
    seen_albums = set()
    for group in [data.get("albums") or {}, data.get("singles") or {}]:
        for album in group.get("results") or []:
            browse_id = album.get("browseId")
            if not browse_id or browse_id in seen_albums:
                continue
            seen_albums.add(browse_id)
            albums.append({
                "title": album.get("title", ""),
                "browseId": browse_id,
                "year": album.get("year"),
                "thumbnail": _thumb(album),
            })
    thumbnail = _thumb(data) or (popular[0]["thumbnail"] if popular else "") or (albums[0]["thumbnail"] if albums else "")
    return {
        "kind": "artist",
        "name": data.get("name", ""),
        "thumbnail": thumbnail,
        "subscribers": data.get("subscribers"),
        "popular": popular,
        "albums": albums,
    }


def album_page(browse_id, cookies):
    data = _client(cookies).get_album(browse_id)
    artists = ", ".join(
        a.get("name", "") for a in (data.get("artists") or []) if a.get("name")
    )
    album_artists = [a for a in (data.get("artists") or []) if isinstance(a, dict)]
    artist_id = next((a.get("id") for a in album_artists if a.get("id")), None)
    thumbnail = _thumb(data)
    tracks = _tracks(
        data.get("tracks") or [],
        fallback_thumb=thumbnail,
        fallback_album=data.get("title"),
        fallback_album_id=browse_id,
        fallback_artist_id=artist_id,
        fallback_artist_name=album_artists[0].get("name") if album_artists else None,
    )
    return {
        "kind": "album",
        "name": data.get("title", ""),
        "artist": artists,
        "artistId": artist_id,
        "year": data.get("year"),
        "thumbnail": thumbnail,
        "tracks": tracks,
    }


def playlists(cookies):
    if not cookies:
        return []
    items = _client(cookies).get_library_playlists(limit=30)
    return [
        {"id": p.get("playlistId"), "title": p.get("title", ""), "count": p.get("count", 0)}
        for p in items if p.get("playlistId")
    ]


def playlist(playlist_id, cookies):
    return _tracks(_client(cookies).get_playlist(playlist_id, limit=100).get("tracks", []))


def history(cookies):
    # El historial se guarda localmente en state.json (no expuesto por la API).
    return []


def _duration_seconds(value):
    if isinstance(value, (int, float)):
        if not math.isfinite(value) or value <= 0 or int(value) != value:
            return None
        return int(value)
    parts = str(value or "").strip().split(":")
    if not 1 <= len(parts) <= 3 or any(not part.isdigit() for part in parts):
        return None
    if any(len(part) > 2 or int(part) >= 60 for part in parts[1:]):
        return None
    seconds = 0
    for part in parts:
        seconds = seconds * 60 + int(part)
    return seconds or None


def _duration(value):
    if isinstance(value, (int, float)):
        return f"{int(value) // 60}:{int(value) % 60:02d}"
    return str(value or "0:00")


def liked(cookies):
    if not cookies:
        return []
    # ytmusicapi no acepta cookies Netscape, pero yt-dlp sí y puede leer "LM".
    if getattr(sys, "frozen", False):
        from yt_dlp import YoutubeDL

        options = _frozen_ytdlp_options(cookies)
        options.update({"extract_flat": "in_playlist", "playlistend": 100})
        try:
            with YoutubeDL(options) as downloader:
                info = downloader.extract_info(
                    "https://music.youtube.com/playlist?list=LM",
                    download=False,
                )
            items = list(info.get("entries") or [])
        except Exception:
            return []
    else:
        cmd = [sys.executable, "-m", "yt_dlp", "--cookies", cookies,
               "--flat-playlist", "--dump-json", "--playlist-end", "100",
               "--no-warnings", "https://music.youtube.com/playlist?list=LM"]
        flags = getattr(subprocess, "CREATE_NO_WINDOW", 0x08000000) if os.name == "nt" else 0
        proc = subprocess.run(cmd, capture_output=True, text=True, creationflags=flags)
        items = []
        for line in proc.stdout.splitlines():
            try:
                items.append(json.loads(line))
            except json.JSONDecodeError:
                continue
    tracks = []
    for item in items:
        video_id = item.get("id") or item.get("videoId")
        if not video_id:
            continue
        tracks.append({
            "id": video_id,
            "title": item.get("title", ""),
            "artist": item.get("channel") or item.get("uploader") or "Desconocido",
            "duration": _duration(item.get("duration")),
            "thumbnail": "https://i.ytimg.com/vi/" + video_id + "/hqdefault.jpg",
            "album": item.get("album"),
        })
    return tracks


def lyrics(video_id, cookies):
    yt = _client(cookies)
    watch = yt.get_watch_playlist(video_id)
    browse_id = watch.get("lyrics")
    if not browse_id:
        return {"lines": [], "synced": False, "source": None}
    data = yt.get_lyrics(browse_id, timestamps=True) or {}
    raw = data.get("lyrics")
    lines = []
    if data.get("hasTimestamps") and isinstance(raw, list):
        for item in raw:
            start = getattr(item, "start_time", 0) or (item.get("start_time", 0) if isinstance(item, dict) else 0)
            text = getattr(item, "text", "") or (item.get("text", "") if isinstance(item, dict) else "")
            lines.append({"time": round(int(start) / 1000, 2), "text": text})
    elif isinstance(raw, str):
        lines = [{"time": -1, "text": line} for line in raw.split("\n")]
    return {"lines": lines, "synced": bool(data.get("hasTimestamps")), "source": data.get("source")}


def loudness(video_id, cookies):
    """Loudness integrada declarada por YouTube; no descarga ni analiza el audio."""
    data = _client(cookies).get_song(video_id)
    formats = (data.get("streamingData") or {}).get("adaptiveFormats") or []
    values = [
        float(item["trackAbsoluteLoudnessLkfs"])
        for item in formats
        if item.get("trackAbsoluteLoudnessLkfs") is not None
    ]
    return {"loudnessLkfs": round(median(values), 2) if values else None}


def _percentile(values, ratio):
    if not values:
        return 0.0
    ordered = sorted(values)
    return ordered[min(len(ordered) - 1, max(0, int(len(ordered) * ratio)))]


def _pcm_rms(ffmpeg, url, start, length, sample_rate=8000, window_seconds=0.25):
    """Decodifica un fragmento en memoria y devuelve su energía por ventana."""
    window_samples = int(sample_rate * window_seconds)
    cmd = [
        ffmpeg,
        "-hide_banner",
        "-loglevel", "error",
        "-nostdin",
        "-ss", f"{start:.3f}",
        "-i", url,
        "-t", f"{length:.3f}",
        "-vn",
        "-ac", "1",
        "-ar", str(sample_rate),
        "-f", "s16le",
        "-acodec", "pcm_s16le",
        "pipe:1",
    ]
    flags = getattr(subprocess, "CREATE_NO_WINDOW", 0x08000000) if os.name == "nt" else 0
    proc = subprocess.run(cmd, capture_output=True, timeout=35, creationflags=flags)
    if proc.returncode != 0 or len(proc.stdout) < window_samples:
        return []
    samples = array.array("h")
    samples.frombytes(proc.stdout[: len(proc.stdout) - len(proc.stdout) % 2])
    if sys.byteorder != "little":
        samples.byteswap()
    return [
        math.sqrt(sum(value * value for value in samples[offset : offset + window_samples]) / window_samples) / 32768.0
        for offset in range(0, len(samples) - window_samples + 1, window_samples)
    ]


def _intro_start(rms, duration, window_seconds=0.25):
    """Devuelve el primer bloque musical sostenido, sin saltar más de 20 s."""
    if len(rms) < 12:
        return 0.0
    noise = _percentile(rms[: min(len(rms), 12)], 0.2)
    active = _percentile(rms, 0.75)
    threshold = max(0.003, noise * 1.8, active * 0.28)
    max_index = min(len(rms) - 8, int(20 / window_seconds))
    for index in range(max_index + 1):
        if all(value >= threshold for value in rms[index : index + 8]):
            return round(max(0.0, index * window_seconds - 0.25), 2)
    return 0.0


def transition(video_id, cookies):
    """Analiza entrada y outro sin escribir archivos de audio.

    FFmpeg devuelve PCM por stdout y se descarta después de medir energía.
    Si el análisis falla, devuelve una mezcla segura desde el segundo cero.
    """
    data = _client(cookies).get_song(video_id)
    details = data.get("videoDetails") or {}
    duration = int(details.get("lengthSeconds") or 0)
    if duration <= 0:
        formats = (data.get("streamingData") or {}).get("adaptiveFormats") or []
        durations = [int(item.get("approxDurationMs") or 0) for item in formats]
        duration = int(max(durations, default=0) / 1000)
    fallback_ms = 3000 if duration < 150 else 6000
    fallback = {
        "crossfadeMs": fallback_ms,
        "transitionAt": round(max(0, duration - fallback_ms / 1000), 2),
        "duration": duration,
        "startAt": 0.0,
        "analyzed": False,
        "outroStart": None,
    }
    if duration < 12:
        return fallback
    try:
        import imageio_ffmpeg

        ffmpeg = imageio_ffmpeg.get_ffmpeg_exe()
        url = stream(video_id, cookies)["url"]
        head = min(24.0, float(duration))
        start_at = _intro_start(_pcm_rms(ffmpeg, url, 0.0, head), duration)
        tail = min(20.0, float(duration))
        start = max(0.0, duration - tail)
        rms = _pcm_rms(ffmpeg, url, start, tail)
        if len(rms) < 16:
            fallback["startAt"] = start_at
            return fallback
        active = median(rms[: max(4, len(rms) // 2)])
        noise = _percentile(rms, 0.1)
        threshold = max(0.002, noise * 1.8, active * 0.32)
        outro_index = None
        search_start = max(0, len(rms) - int(15 / 0.25))
        for index in range(search_start, len(rms) - 7):
            if all(value < threshold for value in rms[index : index + 8]):
                outro_index = index
                break
        if outro_index is None:
            crossfade_ms = fallback_ms
            transition_at = duration - crossfade_ms / 1000
            outro_start = None
        else:
            outro_start = start + outro_index * 0.25
            outro_length = duration - outro_start
            crossfade_ms = 9000 if outro_length >= 8.5 else 6000 if outro_length >= 5.5 else 3000
            transition_at = duration - crossfade_ms / 1000
        return {
            "crossfadeMs": crossfade_ms,
            "transitionAt": round(max(0, min(duration - 0.5, transition_at)), 2),
            "startAt": start_at,
            "duration": duration,
            "analyzed": True,
            "outroStart": round(outro_start, 2) if outro_start is not None else None,
        }
    except Exception:
        return fallback


def rate(video_id, rating, cookies):
    if not cookies:
        raise RuntimeError("Inicia sesión para valorar canciones")
    values = {"like": "LIKE", "dislike": "DISLIKE", "remove": "INDIFFERENT"}
    _client(cookies).rate_song(video_id, values.get(rating, "INDIFFERENT"))
    return {"ok": True}


def suggestions(video_id, cookies):
    """Canciones sugeridas a partir de la reproducing (watch playlist)."""
    data = _client(cookies).get_watch_playlist(video_id, limit=20) or {}
    out = []
    for item in data.get("tracks", []):
        track = _track(item)
        if track:
            out.append(track)
    return out


def auth_header(cookies):
    """SAPISIDHASH para las peticiones autenticadas del WebView."""
    if not cookies:
        return {"authorization": ""}
    sid = ""
    with open(cookies, encoding="utf-8") as handle:
        for line in handle:
            if not line.strip() or line.startswith("#"):
                continue
            parts = line.rstrip("\n").split("\t")
            if len(parts) >= 7 and parts[5] == "SAPISID" and "youtube" in parts[0]:
                sid = parts[6]
                break
    if not sid:
        return {"authorization": ""}
    import hashlib
    import time
    timestamp = str(round(time.time()))
    digest = hashlib.sha1(
        f"{timestamp} {sid} https://music.youtube.com".encode()
    ).hexdigest()
    return {"authorization": f"SAPISIDHASH {timestamp}_{digest}"}


def login(output_path):
    """Abre Chrome para que el usuario inicie sesión y exporta las cookies."""
    from playwright.sync_api import sync_playwright

    with sync_playwright() as p:
        browser = p.chromium.launch(channel="chrome", headless=False)
        context = browser.new_context()
        page = context.new_page()
        page.goto("https://music.youtube.com", wait_until="domcontentloaded", timeout=30000)

        deadline = time.time() + 300
        authenticated = False
        while time.time() < deadline:
            cookies = context.cookies()
            names = {c["name"] for c in cookies if "youtube.com" in c.get("domain", "")}
            if {"SID", "HSID"}.issubset(names):
                authenticated = True
                break
            time.sleep(2)

        if not authenticated:
            browser.close()
            raise RuntimeError("Tiempo de espera agotado esperando el inicio de sesión")

        lines = [
            "# Netscape HTTP Cookie File",
            "# Generado por yt-music-player. No editar.",
            "",
        ]
        for c in context.cookies():
            domain = c.get("domain", "")
            if "youtube.com" not in domain and "google.com" not in domain:
                continue
            expiry = c.get("expires") or 0
            expiry = int(expiry) if expiry > 0 else 0
            flag = "TRUE" if domain.startswith(".") else "FALSE"
            secure = "TRUE" if c.get("secure") else "FALSE"
            lines.append("\t".join([
                domain, flag, c.get("path", "/"), secure,
                str(expiry), c["name"], c["value"],
            ]))

        with open(output_path, "w", encoding="utf-8") as handle:
            handle.write("\n".join(lines) + "\n")
        browser.close()
        return {"ok": True, "path": output_path}


def main():
    if len(sys.argv) < 2:
        print(json.dumps({"error": "faltan argumentos"}))
        return
    command = sys.argv[1]
    args = sys.argv[2:]
    cookies = next((a for a in args if a.endswith(".txt") and os.path.exists(a)), None)
    if command == "audio_proxy":
        import audio_proxy
        sys.exit(audio_proxy.serve(args[0], args[1], cookies))
    try:
        if command == "search":
            result = search(args[0], cookies)
        elif command == "stream":
            result = stream(args[0], cookies)
        elif command == "update":
            result = update_ytdlp(force=bool(args and args[0] == "force"))
        elif command == "artist":
            result = artist_page(args[0], cookies)
        elif command == "resolve_artist":
            result = resolve_artist(args[0], cookies)
        elif command == "resolve_album":
            result = resolve_album(args[0], args[1], args[2], cookies)
        elif command == "alternatives":
            result = find_alternatives(args[0], args[1], args[2], args[3], args[4], cookies)
        elif command == "album":
            result = album_page(args[0], cookies)
        elif command == "playlists":
            result = playlists(cookies)
        elif command == "playlist":
            result = playlist(args[0], cookies)
        elif command == "history":
            result = history(cookies)
        elif command == "liked":
            result = liked(cookies)
        elif command == "lyrics":
            result = lyrics(args[0], cookies)
        elif command == "loudness":
            result = loudness(args[0], cookies)
        elif command == "transition":
            result = transition(args[0], cookies)
        elif command == "rate":
            result = rate(args[0], args[1], cookies)
        elif command == "suggestions":
            result = suggestions(args[0], cookies)
        elif command == "auth":
            result = auth_header(cookies)
        elif command == "login":
            result = login(args[0])
        else:
            result = {"error": "comando desconocido"}
    except Exception as exc:  # noqa: BLE001 - el mensaje se muestra en la UI
        result = {"error": str(exc)[:400]}
    print(json.dumps(result, ensure_ascii=False))


if __name__ == "__main__":
    main()
