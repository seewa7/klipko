"""Všechny důležité složky na jednom místě.

Program je „přenosný“: všechno (projekty, náhledy, exporty) ukládá vedle sebe
do složky workspace/, takže ho jde spustit i z flashky na školním počítači.
"""
from __future__ import annotations

from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
UI_DIR = ROOT / "ui"
ASSETS_DIR = ROOT / "assets"
SFX_DIR = ASSETS_DIR / "sfx"
MUSIC_DIR = ASSETS_DIR / "music"  # vestavěná podkresová hudba (16s smyčky)
BIN_DIR = ROOT / "bin"          # sem se na Windows nakopíruje ffmpeg.exe, ffprobe.exe, whisper-cli.exe
MODELS_DIR = ROOT / "models"    # sem patří model pro přepis řeči (ggml-base.bin)

WORKSPACE = ROOT / "workspace"
MEDIA_DIR = WORKSPACE / "media"     # proxy soubory, náhledy, vlnovky
UPLOAD_DIR = WORKSPACE / "uploads"  # soubory přetažené do okna
EXPORT_DIR = WORKSPACE / "exports"
TMP_DIR = WORKSPACE / "tmp"
STICKER_DIR = WORKSPACE / "stickers"  # obrázky emoji vykreslené rozhraním (pro export)
PROJECT_FILE = WORKSPACE / "project.json"
LIBRARY_FILE = WORKSPACE / "library.json"


def ensure_dirs() -> None:
    for d in (WORKSPACE, MEDIA_DIR, UPLOAD_DIR, EXPORT_DIR, TMP_DIR, STICKER_DIR):
        d.mkdir(parents=True, exist_ok=True)
