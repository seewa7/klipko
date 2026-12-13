"""Malý lokální HTTP server – spojka mezi rozhraním (HTML/JS) a Pythonem.

Běží jen na 127.0.0.1, takže se na něj nikdo zvenku nedostane.
UI s ním mluví přes jednoduché JSON API (/api/...) a videa si bere
přes /files/... s podporou „Range“, aby šlo v náhledu přeskakovat.
"""
from __future__ import annotations

import json
import mimetypes
import re
import socket
import sys
import threading
import uuid
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Optional
from urllib.parse import parse_qs, unquote, urlparse

from . import __version__, export, jobs, transcribe
from .ffmpeg_tools import FFmpegError, pick_encoder
from .media import check_ffmpeg, get_library
from .paths import EXPORT_DIR, MUSIC_DIR, PROJECT_FILE, SFX_DIR, STICKER_DIR, UI_DIR, UPLOAD_DIR, ensure_dirs

CHUNK = 256 * 1024
_project_lock = threading.Lock()

SFX = [
    # soubor, název, emoji
    ("pop.wav", "Pop", "🫧"),
    ("ding.wav", "Ding", "🔔"),
    ("whoosh.wav", "Švih", "💨"),
    ("boom.wav", "Bum", "💥"),
    ("click.wav", "Klik", "🖱️"),
    ("rise.wav", "Napětí", "📈"),
]

MUSIC = [
    # soubor, název, délka smyčky v sekundách (vygenerováno FFmpegem, viz README)
    ("pohoda.mp3", "Pohoda", 16.0),
]

mimetypes.add_type("text/javascript", ".js")
mimetypes.add_type("text/css", ".css")


def load_project() -> Optional[dict]:
    if PROJECT_FILE.exists():
        try:
            return json.loads(PROJECT_FILE.read_text("utf-8"))
        except json.JSONDecodeError:
            return None
    return None


def save_project(data: dict) -> None:
    with _project_lock:
        tmp = PROJECT_FILE.with_suffix(".tmp")
        tmp.write_text(json.dumps(data, ensure_ascii=False, indent=1), "utf-8")
        tmp.replace(PROJECT_FILE)  # zápis „naráz“ – při pádu se projekt nerozbije


class Handler(BaseHTTPRequestHandler):
    server_version = f"Klipko/{__version__}"

    def log_message(self, fmt, *args):  # ticho v konzoli
        pass

    # ------------------------------------------------------------ pomocníci

    def send_json(self, data, status: int = 200) -> None:
        body = json.dumps(data, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def send_error_json(self, message: str, status: int = 400, detail: str = "") -> None:
        self.send_json({"error": message, "detail": detail}, status)

    def read_json(self) -> dict:
        length = int(self.headers.get("Content-Length") or 0)
        raw = self.rfile.read(length) if length else b"{}"
        return json.loads(raw.decode("utf-8") or "{}")

    def send_file(self, path: Path, cache: bool = False) -> None:
        if not path or not path.exists() or not path.is_file():
            self.send_error_json("Soubor nenalezen", 404)
            return
        size = path.stat().st_size
        ctype = mimetypes.guess_type(str(path))[0] or "application/octet-stream"
        start, end = 0, size - 1
        rng = self.headers.get("Range")
        m = re.match(r"bytes=(\d*)-(\d*)", rng or "")
        if m and size and (m.group(1) or m.group(2)):
            if m.group(1):
                start = int(m.group(1))
                end = int(m.group(2)) if m.group(2) else size - 1
            else:  # „posledních N bajtů“
                start = max(0, size - int(m.group(2)))
            end = min(end, size - 1)
            if start > end:
                self.send_response(HTTPStatus.REQUESTED_RANGE_NOT_SATISFIABLE)
                self.send_header("Content-Range", f"bytes */{size}")
                self.send_header("Content-Length", "0")
                self.end_headers()
                return
            self.send_response(HTTPStatus.PARTIAL_CONTENT)
            self.send_header("Content-Range", f"bytes {start}-{end}/{size}")
        else:
            self.send_response(HTTPStatus.OK)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(end - start + 1))
        self.send_header("Accept-Ranges", "bytes")
        self.send_header("Cache-Control", "max-age=3600" if cache else "no-cache")
        self.end_headers()
        try:
            with path.open("rb") as f:
                f.seek(start)
                left = end - start + 1
                while left > 0:
                    chunk = f.read(min(CHUNK, left))
                    if not chunk:
                        break
                    self.wfile.write(chunk)
                    left -= len(chunk)
        except (BrokenPipeError, ConnectionResetError):
            pass  # prohlížeč přeskočil jinam – normální věc u videa

    def foreign(self) -> bool:
        """Požadavek odjinud než z Klipka? Server je jen na 127.0.0.1, ale cizí webová stránka
        otevřená v prohlížeči by se na něj taky mohla zkusit obrátit (nebo přes podvržené
        DNS jméno). Proto bereme jen adresu 127.0.0.1/localhost a jen vlastní stránku."""
        host = self.headers.get("Host") or ""
        if host.rsplit(":", 1)[0] not in ("127.0.0.1", "localhost"):
            return True
        origin = self.headers.get("Origin")
        return bool(origin) and urlparse(origin).netloc != host

    # ------------------------------------------------------------ GET

    def do_GET(self):
        if self.foreign():
            return self.send_error_json("Zakázáno", 403)
        url = urlparse(self.path)
        p = unquote(url.path)
        lib = get_library()

        if p == "/api/state":
            return self.send_json({
                "project": load_project(),
                "media": lib.list(),
                "jobs": jobs.active(),
                "sfx": [{"file": f, "name": n, "emoji": e} for f, n, e in SFX if (SFX_DIR / f).exists()],
                "music": [{"file": f, "name": n, "loop": d} for f, n, d in MUSIC if (MUSIC_DIR / f).exists()],
                "features": {
                    "ffmpegError": check_ffmpeg(),
                    "whisper": transcribe.available(),
                },
            })
        if p == "/api/media":
            return self.send_json(lib.list())
        m = re.fullmatch(r"/api/jobs/(\w+)", p)
        if m:
            job = jobs.get(m.group(1))
            return self.send_json(job.to_dict()) if job else self.send_error_json("Úloha neexistuje", 404)
        m = re.fullmatch(r"/files/(\w+)/(original|proxy|thumb|wave)", p)
        if m:
            return self.send_file(lib.file_for(m.group(1), m.group(2)), cache=m.group(2) != "original")
        m = re.fullmatch(r"/sfx/([\w.-]+)", p)
        if m:
            return self.send_file(SFX_DIR / m.group(1), cache=True)
        m = re.fullmatch(r"/exports/([^/]+)", p)
        if m:
            return self.send_file(EXPORT_DIR / m.group(1))

        # statické soubory rozhraní
        rel = "index.html" if p in ("", "/") else p.lstrip("/")
        target = (UI_DIR / rel).resolve()
        if not target.is_relative_to(UI_DIR.resolve()):
            return self.send_error_json("Zakázáno", 403)
        return self.send_file(target)

    # ------------------------------------------------------------ POST / PUT

    def do_PUT(self):
        if self.foreign():
            return self.send_error_json("Zakázáno", 403)
        if urlparse(self.path).path == "/api/project":
            try:
                data = self.read_json()
            except ValueError:
                return self.send_error_json("Poškozený projekt", 400)
            save_project(data)
            return self.send_json({"ok": True})
        self.send_error_json("Neznámá adresa", 404)

    def do_POST(self):
        if self.foreign():
            return self.send_error_json("Zakázáno", 403)
        url = urlparse(self.path)
        p = url.path
        lib = get_library()
        try:
            if p == "/api/upload":
                return self._upload(parse_qs(url.query).get("name", ["soubor"])[0])
            if p == "/api/sticker-image":
                return self._sticker_image(parse_qs(url.query).get("key", [""])[0])
            if p == "/api/import-paths":
                # Každý soubor zvlášť – jeden nepovedený (třeba .txt) nesmí shodit ostatní.
                items, errors = [], []
                for x in self.read_json().get("paths", []):
                    try:
                        items.append(lib.import_path(Path(x)))
                    except FFmpegError as e:
                        errors.append({"name": Path(x).name, "error": str(e)})
                return self.send_json({"items": items, "errors": errors})
            if p == "/api/import-sfx":
                name = self.read_json().get("file", "")
                meta = next((s for s in SFX if s[0] == name), None)
                if not meta:
                    return self.send_error_json("Neznámý zvuk", 404)
                return self.send_json(lib.import_path(SFX_DIR / meta[0], name=f"{meta[2]} {meta[1]}", builtin=True))
            if p == "/api/import-music":
                name = self.read_json().get("file", "")
                meta = next((m for m in MUSIC if m[0] == name), None)
                if not meta:
                    return self.send_error_json("Neznámá hudba", 404)
                return self.send_json(lib.import_path(MUSIC_DIR / meta[0], name=f"🎵 {meta[1]}", builtin="music"))
            if p == "/api/export":
                body = self.read_json()
                job = export.start_export(body["project"], lib, body.get("quality", "hd"), body.get("duck"), body.get("looks"),
                                          body.get("texts"))
                return self.send_json(job.to_dict())
            if p == "/api/transcribe":
                media = lib.get(self.read_json().get("mediaId", ""))
                if not media:
                    return self.send_error_json("Médium nenalezeno", 404)
                return self.send_json(transcribe.start_transcription(media, on_done=lambda _m: lib.save()).to_dict())
            if p == "/api/reveal":
                name = Path(self.read_json().get("file", "")).name
                export.reveal(EXPORT_DIR / name)
                return self.send_json({"ok": True})
        except FFmpegError as e:
            return self.send_error_json(str(e), 400, e.log)
        except Exception as e:  # noqa: BLE001
            return self.send_error_json(str(e) or "Neznámá chyba", 500)
        self.send_error_json("Neznámá adresa", 404)

    def _sticker_image(self, key: str):
        """PNG nálepky vykreslené v rozhraní (FFmpeg barevné emoji kreslit neumí)."""
        if not re.fullmatch(r"[0-9a-f]{1,8}(-[0-9a-f]{1,8}){0,15}", key):
            return self.send_error_json("Neplatná nálepka", 400)
        length = int(self.headers.get("Content-Length") or 0)
        if not 0 < length <= 2_000_000:
            return self.send_error_json("Neplatný obrázek", 400)
        (STICKER_DIR / f"{key}.png").write_bytes(self.rfile.read(length))
        return self.send_json({"ok": True})

    def _upload(self, name: str):
        """Soubor přetažený do okna – uložíme ho do workspace/uploads."""
        length = int(self.headers.get("Content-Length") or 0)
        safe = re.sub(r"[^\w.\- ()]", "_", Path(name).name) or "soubor"
        dest = UPLOAD_DIR / f"{uuid.uuid4().hex[:6]}-{safe}"
        with dest.open("wb") as f:
            left = length
            while left > 0:
                chunk = self.rfile.read(min(CHUNK, left))
                if not chunk:
                    break
                f.write(chunk)
                left -= len(chunk)
        try:
            item = get_library().import_path(dest, name=safe)
        except FFmpegError:
            dest.unlink(missing_ok=True)
            raise
        return self.send_json(item)


class Server(ThreadingHTTPServer):
    """Na Windows SO_REUSEADDR dovolí obsadit port, který už někdo poslouchá – druhé Klipko
    by se pak tiše „přilepilo“ na stejný port. Proto tam chceme port výhradně pro sebe."""
    allow_reuse_address = sys.platform != "win32"

    def server_bind(self):
        if sys.platform == "win32":
            self.socket.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
        super().server_bind()


def start(port: int = 0) -> ThreadingHTTPServer:
    ensure_dirs()
    get_library()
    httpd = Server(("127.0.0.1", port), Handler)
    httpd.daemon_threads = True
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    # Výběr enkodéru chvíli trvá – zjistíme ho dopředu, ať je export hned připravený.
    threading.Thread(target=pick_encoder, daemon=True).start()
    return httpd

