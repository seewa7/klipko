"""Práce s FFmpegem – hledání programu, zjištění informací o souboru a běh s průběhem."""
from __future__ import annotations

import json
import re
import shutil
import subprocess
import sys
import threading
from collections import deque
from functools import lru_cache
from pathlib import Path
from typing import Callable, Optional

from .paths import BIN_DIR, TMP_DIR

# Na Windows nechceme, aby při každém spuštění FFmpegu problikla černá konzole.
NO_WINDOW = subprocess.CREATE_NO_WINDOW if sys.platform == "win32" else 0

IMAGE_EXT = {".jpg", ".jpeg", ".png", ".webp", ".bmp", ".gif"}


class ToolMissing(RuntimeError):
    pass


class FFmpegError(RuntimeError):
    def __init__(self, message: str, log: str = ""):
        super().__init__(message)
        self.log = log


def find_tool(name: str) -> Optional[str]:
    """Nejdřív hledá v bin/ vedle programu, potom v systému (PATH)."""
    exe = name + (".exe" if sys.platform == "win32" else "")
    local = BIN_DIR / exe
    if local.exists():
        return str(local)
    return shutil.which(name)


def tool(name: str) -> str:
    path = find_tool(name)
    if not path:
        raise ToolMissing(
            f"Nenašel jsem program {name}. Nakopíruj {name}.exe do složky bin/ (viz README)."
        )
    return path


def run(args: list, **kw) -> subprocess.CompletedProcess:
    return subprocess.run(
        args, capture_output=True, text=True, encoding="utf-8", errors="replace",
        creationflags=NO_WINDOW, **kw,
    )


# ---------------------------------------------------------------- schopnosti

@lru_cache(maxsize=None)
def has_filter(name: str) -> bool:
    if not find_tool("ffmpeg"):
        return False
    out = run([tool("ffmpeg"), "-hide_banner", "-filters"]).stdout
    return re.search(rf"^\s*\S+\s+{re.escape(name)}\s", out, re.M) is not None


@lru_cache(maxsize=1)
def pick_encoder() -> str:
    """Vybere nejrychlejší funkční H.264 enkodér.

    Na školních PC s Intel grafikou bývá k dispozici Quick Sync (h264_qsv),
    který exportuje několikrát rychleji než procesor. Každého kandidáta
    krátce vyzkoušíme, protože „je v seznamu“ ještě neznamená „funguje“.
    """
    if not find_tool("ffmpeg"):
        return "libx264"
    if sys.platform == "win32":
        candidates = ["h264_qsv", "h264_amf", "h264_nvenc"]
    elif sys.platform == "darwin":
        candidates = ["h264_videotoolbox"]
    else:
        candidates = ["h264_vaapi"]
    for enc in candidates:
        test = run([
            tool("ffmpeg"), "-hide_banner", "-loglevel", "error",
            "-f", "lavfi", "-i", "color=s=256x256:d=0.2", "-c:v", enc, "-f", "null", "-",
        ])
        if test.returncode == 0:
            return enc
    return "libx264"


def encoder_args(encoder: str, quality: str) -> list:
    if encoder == "libx264":
        crf = "21" if quality == "hd" else "25"
        return ["-c:v", "libx264", "-preset", "veryfast", "-crf", crf, "-pix_fmt", "yuv420p"]
    if encoder == "h264_qsv":
        return ["-c:v", "h264_qsv", "-preset", "faster", "-global_quality", "23" if quality == "hd" else "27"]
    if encoder == "h264_videotoolbox":
        return ["-c:v", "h264_videotoolbox", "-b:v", "8M" if quality == "hd" else "4M"]
    return ["-c:v", encoder, "-b:v", "8M" if quality == "hd" else "4M"]


# ---------------------------------------------------------------- probe

def probe(path: Path) -> dict:
    """Zjistí, co je soubor zač: video, fotka nebo zvuk, délku a rozlišení."""
    res = run([
        tool("ffprobe"), "-v", "error", "-print_format", "json",
        "-show_format", "-show_streams", str(path),
    ])
    if res.returncode != 0:
        raise FFmpegError("Tenhle soubor neumím otevřít. Je to opravdu video, fotka nebo hudba?", res.stderr)
    data = json.loads(res.stdout or "{}")
    streams = data.get("streams", [])
    video = next(
        (s for s in streams if s.get("codec_type") == "video"
         and not s.get("disposition", {}).get("attached_pic")),
        None,
    )
    audio = next((s for s in streams if s.get("codec_type") == "audio"), None)

    if path.suffix.lower() in IMAGE_EXT and video:
        kind = "image"
    elif video:
        kind = "video"
    elif audio:
        kind = "audio"
    else:
        raise FFmpegError("V souboru není žádný obraz ani zvuk.")

    try:
        duration = float(data.get("format", {}).get("duration") or 0)
    except ValueError:
        duration = 0.0

    # Mobil točí video „naležato“ a k němu si jen poznačí otočení o 90°.
    # FFmpeg i prohlížeč ho pak otočí samy, takže rozměry musíme prohodit i my.
    width, height = (int(video.get("width", 0)), int(video.get("height", 0))) if video else (0, 0)
    rotation = 0.0
    for side in (video or {}).get("side_data_list", []):
        rotation = float(side.get("rotation", rotation))
    rotation = float((video or {}).get("tags", {}).get("rotate", rotation))
    if round(abs(rotation)) % 180 == 90:
        width, height = height, width

    return {
        "kind": kind,
        "duration": 5.0 if kind == "image" else round(duration, 3),
        "width": width,
        "height": height,
        "hasAudio": audio is not None and kind != "image",
    }


# ---------------------------------------------------------------- detekce řeči

_SILENCE_RE = re.compile(r"silence_(start|end): (-?\d+(?:\.\d+)?)")


def detect_voice(path: str, duration: float) -> list:
    """Najde úseky, kde se ve videu mluví – vrátí [[od, do], ...] v sekundách.

    Nejdřív ořízneme zvuk na pásmo lidského hlasu (150–3800 Hz), aby basy
    a syčení nerušily, a pak filtr silencedetect najde ticho. Řeč je všechno ostatní.
    """
    res = run([
        tool("ffmpeg"), "-hide_banner", "-i", path, "-vn",
        "-af", "highpass=f=150,lowpass=f=3800,silencedetect=noise=-32dB:d=0.35",
        "-f", "null", "-",
    ])
    # Kde zvuk opravdu končí (poslední „time=“ ve výpisu). Zvuková stopa bývá kratší
    # než video – za jejím koncem žádná řeč být nemůže.
    times = _STAT_TIME_RE.findall(res.stderr)
    audio_end = min(duration, _hms(times[-1])) if times else duration
    voice, t, in_silence = [], 0.0, False
    for kind, value in _SILENCE_RE.findall(res.stderr):
        v = max(0.0, float(value))
        if kind == "start" and not in_silence:
            if v - t > 0.25:  # kratší „blipy“ (cvaknutí, rána) nepočítáme
                voice.append([round(t, 3), round(v, 3)])
            in_silence = True
        elif kind == "end":
            # silence_end přesně na konci zvuku = jen konec souboru, ne začátek řeči
            t, in_silence = v, v >= audio_end - 0.05
    if not in_silence and audio_end - t > 0.25:
        voice.append([round(t, 3), round(audio_end, 3)])
    return voice


_STAT_TIME_RE = re.compile(r"time=(\d+:\d+:\d+(?:\.\d+)?)")


def _hms(s: str) -> float:
    h, m, sec = s.split(":")
    return int(h) * 3600 + int(m) * 60 + float(sec)


# ---------------------------------------------------------------- běh s průběhem

_TIME_RE = re.compile(r"out_time=(\d+):(\d+):(\d+(?:\.\d+)?)")


def run_with_progress(
    args: list,
    total: float,
    on_progress: Optional[Callable[[float], None]] = None,
    cwd: Optional[Path] = None,
) -> None:
    """Spustí FFmpeg a průběžně hlásí hotovou část (0–1)."""
    cmd = [tool("ffmpeg"), "-hide_banner", "-y", "-progress", "pipe:1", "-nostats"] + args
    proc = subprocess.Popen(
        cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True,
        encoding="utf-8", errors="replace", creationflags=NO_WINDOW,
        cwd=str(cwd or TMP_DIR),
    )
    # stderr čteme ve vlastním vlákně, jinak by se při velkém výpisu FFmpeg zasekl.
    log: deque = deque(maxlen=40)
    reader = threading.Thread(target=lambda: log.extend(proc.stderr), daemon=True)
    reader.start()

    assert proc.stdout is not None
    for line in proc.stdout:
        m = _TIME_RE.match(line.strip())
        if m and total > 0 and on_progress:
            h, mnt, s = m.groups()
            done = int(h) * 3600 + int(mnt) * 60 + float(s)
            on_progress(max(0.0, min(1.0, done / total)))
    proc.wait()
    reader.join(timeout=2)
    if proc.returncode != 0:
        raise FFmpegError("FFmpeg skončil s chybou.", "".join(log))
    if on_progress:
        on_progress(1.0)
