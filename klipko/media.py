"""Knihovna médií – import souborů, náhledy, vlnovky a proxy soubory.

Proxy = malá kopie videa (480p), se kterou se plynule pracuje i na slabém
počítači. Při exportu se pak použije originál v plné kvalitě.
"""
from __future__ import annotations

import json
import threading
import uuid
from pathlib import Path
from typing import Dict, Optional

from . import jobs
from .ffmpeg_tools import FFmpegError, detect_voice, probe, run, run_with_progress, tool
from .paths import LIBRARY_FILE, MEDIA_DIR

PROXY_HEIGHT = 480
VOICE_VERSION = 2  # zvýšit, když se změní detect_voice() – stará data se přepočítají


class Library:
    def __init__(self) -> None:
        self._lock = threading.Lock()
        self.items: Dict[str, dict] = {}
        self._load()

    # ------------------------------------------------------------ ukládání

    def _load(self) -> None:
        if LIBRARY_FILE.exists():
            try:
                self.items = json.loads(LIBRARY_FILE.read_text("utf-8"))
            except json.JSONDecodeError:
                self.items = {}
        # Úlohy z minulého spuštění už neběží – co nedoběhlo, připravíme znovu.
        for item in self.items.values():
            if item["status"] == "processing":
                item["status"] = "queued"
        for item in list(self.items.values()):
            if not Path(item["path"]).exists():
                item["status"] = "missing"
            elif item["status"] == "missing":
                self._revive(item)  # soubor je zpátky (třeba zase zapojená flashka)
            elif item["status"] == "queued":
                self._prepare(item)
            elif item["status"] == "ready" and self._needs_voice(item):
                self._analyze_voice(item)  # média z doby před detekcí řeči
            if item["kind"] == "video" and item["status"] != "missing" and not item.get("rotation_ok"):
                # média z doby, kdy probe nevěděl o otočení z mobilu – přepočítat rozměry
                try:
                    info = probe(Path(item["path"]))
                    item["width"], item["height"] = info["width"], info["height"]
                except FFmpegError:
                    pass
                item["rotation_ok"] = True

    def save(self) -> None:
        with self._lock:
            LIBRARY_FILE.write_text(json.dumps(self.items, ensure_ascii=False, indent=1), "utf-8")

    # ------------------------------------------------------------ veřejné API

    def list(self) -> list:
        return [self.public(i) for i in self.items.values()]

    def get(self, media_id: str) -> Optional[dict]:
        return self.items.get(media_id)

    def public(self, item: dict) -> dict:
        """Co posíláme do UI (bez interních cest na disku)."""
        mid = item["id"]
        has = lambda key: item.get(key) and Path(item[key]).exists()  # noqa: E731
        return {
            "id": mid, "name": item["name"], "kind": item["kind"],
            "duration": item["duration"], "width": item["width"], "height": item["height"],
            "hasAudio": item["hasAudio"], "status": item["status"],
            "progress": item.get("progress", 0), "error": item.get("error", ""),
            "builtin": item.get("builtin", False),
            "voice": item.get("voice"),
            "urls": {
                "original": f"/files/{mid}/original",
                "proxy": f"/files/{mid}/proxy" if has("proxy") else None,
                "thumb": f"/files/{mid}/thumb" if has("thumb") else None,
                "wave": f"/files/{mid}/wave" if has("wave") else None,
            },
        }

    def import_path(self, path: Path, name: Optional[str] = None, builtin=False) -> dict:
        """builtin: False = soubor uživatele, True = vestavěný efekt, "music" = vestavěná hudba."""
        path = path.resolve()
        # Stejný soubor neimportujeme dvakrát. Když dřív chyběl nebo se nepovedl, připravíme
        # ho znovu pod stejným id – klipy v projektu, které na něj odkazují, zase ožijí.
        for item in self.items.values():
            if Path(item["path"]) == path:
                if item["status"] in ("missing", "error"):
                    self._revive(item)
                return self.public(item)

        info = probe(path)
        item = {
            "id": uuid.uuid4().hex[:10],
            "name": name or path.name,
            "path": str(path),
            "status": "queued",
            "progress": 0,
            "builtin": builtin,
            "rotation_ok": True,  # rozměry už počítají s otočením z mobilu
            **info,
        }
        with self._lock:
            self.items[item["id"]] = item
        self.save()
        self._prepare(item)
        return self.public(item)

    # ------------------------------------------------------------ příprava

    def _revive(self, item: dict) -> None:
        """Znovu připraví médium, které chybělo nebo se nepovedlo."""
        try:
            item.update(probe(Path(item["path"])))  # soubor mohl být mezitím vyměněný
        except FFmpegError as e:
            item["status"], item["error"] = "error", str(e)
            return
        item.update(status="queued", progress=0, error="")
        item.pop("voice_v", None)
        item.pop("transcript", None)
        self._prepare(item)

    @staticmethod
    def _needs_voice(item: dict) -> bool:
        return item["kind"] == "video" and item["hasAudio"] and item.get("voice_v") != VOICE_VERSION

    def _analyze_voice(self, item: dict) -> None:
        def work(job: jobs.Job) -> None:
            item["voice"] = detect_voice(item["path"], item["duration"])
            item["voice_v"] = VOICE_VERSION
            item.pop("transcript", None)  # přepis se přichytává k řeči – raději ho udělat znovu
            self.save()
        jobs.submit("voice", f"Hledám řeč v {item['name']}", work)

    def _prepare(self, item: dict) -> None:
        def work(job: jobs.Job) -> None:
            item["status"] = "processing"
            folder = MEDIA_DIR / item["id"]
            folder.mkdir(parents=True, exist_ok=True)
            src = item["path"]

            if item["kind"] in ("video", "image"):
                thumb = folder / "thumb.jpg"
                # U fotky se nesmí použít -ss, jinak FFmpeg nevrátí žádný snímek.
                seek = ["-ss", f"{min(1.0, item['duration'] / 3):.2f}"] if item["kind"] == "video" else []
                run([tool("ffmpeg"), "-y", *seek, "-i", src, "-frames:v", "1",
                     "-vf", "scale=320:-2", "-q:v", "4", str(thumb)])
                item["thumb"] = str(thumb)

            if item["hasAudio"] or item["kind"] == "audio":
                wave = folder / "wave.png"
                run([tool("ffmpeg"), "-y", "-i", src, "-filter_complex",
                     "aformat=channel_layouts=mono,showwavespic=s=1200x120:colors=white",
                     "-frames:v", "1", str(wave)])
                item["wave"] = str(wave)

            if self._needs_voice(item):
                # kde se mluví – podle toho se pak automaticky ztiší hudba
                item["voice"] = detect_voice(src, item["duration"])
                item["voice_v"] = VOICE_VERSION

            if item["kind"] == "video":
                proxy = folder / "proxy.mp4"
                height = min(PROXY_HEIGHT, item["height"] or PROXY_HEIGHT)
                height -= height % 2

                def report(p: float) -> None:
                    job.set_progress(p)
                    item["progress"] = round(p, 3)

                run_with_progress([
                    "-i", src, "-vf", f"scale=-2:{height}", "-r", "30",
                    "-c:v", "libx264", "-preset", "ultrafast", "-crf", "28",
                    "-g", "15",  # častější klíčové snímky = rychlejší přeskakování v náhledu
                    "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "96k",
                    "-movflags", "+faststart", str(proxy),
                ], item["duration"], report)
                item["proxy"] = str(proxy)

        def done(job: jobs.Job) -> None:
            if job.status == "done":
                item["status"] = "ready"
                item["progress"] = 1
            else:
                item["status"] = "error"
                item["error"] = job.message
            self.save()

        jobs.submit("prepare", f"Připravuji {item['name']}", work, done)

    def file_for(self, media_id: str, variant: str) -> Optional[Path]:
        item = self.items.get(media_id)
        if not item:
            return None
        key = {"original": "path", "proxy": "proxy", "thumb": "thumb", "wave": "wave"}.get(variant)
        value = item.get(key) if key else None
        return Path(value) if value else None


library: Optional[Library] = None


def get_library() -> Library:
    global library
    if library is None:
        library = Library()
    return library


def check_ffmpeg() -> Optional[str]:
    try:
        tool("ffmpeg")
        tool("ffprobe")
        return None
    except FFmpegError as e:
        return str(e)
    except Exception as e:  # noqa: BLE001
        return str(e)
