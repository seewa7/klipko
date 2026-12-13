"""Složí přenosnou verzi Klipka pro Windows: jeden ZIP, rozbalit a spustit, nic se neinstaluje.

    python3 packaging/build_windows.py

Výsledek: dist/Klipko-Windows.zip

    Klipko/
      Spustit Klipko.bat     ← dvojklik
      NAVOD.txt
      app/
        run.py, klipko/, ui/, assets/
        python/              ← přenosný Python pro Windows (python.org, „embeddable“)
        bin/                 ← ffmpeg.exe, ffprobe.exe, whisper-cli.exe (+ .dll)
        models/              ← model pro automatické titulky
        licenses/

Stažené soubory (Python, FFmpeg, whisper.cpp) se ukládají do packaging/cache/
a při dalším sestavení se použijí znovu. Model se bere z models/ v projektu.
Skript jde spustit na Macu i na Windows – nic se nekompiluje, jen skládá.
Oficiální vydání ale skládá GitHub Actions na Windows (.github/workflows/release.yml),
protože jen tam je k dispozici runtime Visual C++, který potřebuje whisper.cpp.
"""
from __future__ import annotations

import argparse
import glob
import hashlib
import shutil
import subprocess
import sys
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
CACHE = ROOT / "packaging" / "cache"
DIST = ROOT / "dist"

PYTHON_VERSION = "3.13.17"
# název v cache, adresa, SHA-256 (ověřuje se po stažení – do balíčku nesmí projít nic cizího)
DOWNLOADS = {
    "python": (f"python-{PYTHON_VERSION}-embed-amd64.zip",
               f"https://www.python.org/ftp/python/{PYTHON_VERSION}/python-{PYTHON_VERSION}-embed-amd64.zip",
               "9e35319bffedab8b36ad44d8f377cb4f1733bcec257a0b6d04d94f01486ddb38"),
    # FFmpeg od gyan.dev – stejný soubor je i na jeho GitHubu, odkud se stahuje mnohem rychleji.
    "ffmpeg": ("ffmpeg-9.1-essentials_build.zip",
               "https://github.com/GyanD/codexffmpeg/releases/download/9.1/ffmpeg-9.1-essentials_build.zip",
               "b9bbbb3acece000cbeec994f856649354e52c773807841e78908374b24d658fd"),
    "whisper": ("whisper-bin-x64-b5907.zip",
                "https://github.com/ggml-org/whisper.cpp/releases/download/b5907/whisper-bin-x64.zip",
                "ecca07b277d943e9b9f4712856a144b857271a6b333104e511e1988e80db582b"),
}
MODEL = "ggml-large-v3-turbo-q5_0.bin"
MODEL_URL = f"https://huggingface.co/ggerganov/whisper.cpp/resolve/main/{MODEL}"
MODEL_SHA = "394221709cd5ad1f40c46e6031ca61bce88931e6e088c188294c6d5a55ffa7e2"

# whisper.cpp potřebuje runtime Visual C++ (MSVCP140, VCOMP140 …), který na čistých Windows
# chybí. Microsoft dovoluje přibalit ho k programu („app-local“) – bereme ho z Visual Studia.
VC_REDIST_GLOBS = [
    "C:/Program Files/Microsoft Visual Studio/*/*/VC/Redist/MSVC/*/x64/Microsoft.VC*.CRT",
    "C:/Program Files/Microsoft Visual Studio/*/*/VC/Redist/MSVC/*/x64/Microsoft.VC*.OpenMP",
]

APP_SOURCES = ["run.py", "klipko", "ui", "assets"]
SKIP = {"__pycache__", ".DS_Store"}

LAUNCHER = r"""@echo off
title Klipko
cd /d "%~dp0app"
"%~dp0app\python\python.exe" "%~dp0app\run.py" %*
if errorlevel 1 (
  echo.
  echo Klipko se nepodarilo spustit. Vyfot tuhle obrazovku a posli ji autorovi.
  pause
)
"""

NAVOD = """KLIPKO – jednoduchý střih videa
================================

SPUŠTĚNÍ
1. Celou složku Klipko nejdřív rozbal (pravým tlačítkem na ZIP → Extrahovat vše…).
   Ze zabaleného ZIPu Klipko nepoběží.
2. Dvojklikem otevři „Spustit Klipko.bat“.
3. Když Windows napíše „Systém Windows ochránil váš počítač“,
   klikni na „Další informace“ a pak na „Přesto spustit“.

Otevře se okno Klipka a vedle něj černé okno. Černé okno nech otevřené –
když ho zavřeš, Klipko se vypne.

KDE JSOU MOJE VĚCI
- Hotové video se uloží do složky Stažené soubory (podle prohlížeče).
- Rozpracovaný projekt je ve složce app\\workspace. Když budeš Klipko
  přenášet na jiný počítač, vezmi celou složku Klipko i s ní.

KDYŽ SE OKNO NEOTEVŘE
Otevři v prohlížeči adresu  http://127.0.0.1:8765

Klipko funguje bez internetu a nic neinstaluje. Smazáním složky ho úplně odstraníš.
"""

LICENSES_NOTE = """Klipko obsahuje tyto programy třetích stran (beze změn):

- Python {py} – Python Software Foundation License, https://www.python.org/
  (licence v ../python/LICENSE.txt)
- FFmpeg 9.1 (build „essentials“ od gyan.dev) – GPL v3,
  zdrojový kód: https://ffmpeg.org/download.html  build: https://www.gyan.dev/ffmpeg/builds/
  (licence v ffmpeg-LICENSE.txt)
- whisper.cpp (build b5907) – MIT, https://github.com/ggml-org/whisper.cpp
- Model Whisper large-v3-turbo (OpenAI, převod ggml) – MIT,
  https://huggingface.co/ggerganov/whisper.cpp
"""


def sha256(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def download(url: str, path: Path, sha: str) -> Path:
    if not path.exists():
        path.parent.mkdir(parents=True, exist_ok=True)
        print(f"Stahuji {path.name} …", flush=True)
        part = path.with_name(path.name + ".part")
        subprocess.run(["curl", "-sSfL", "--retry", "3", "-o", str(part), url], check=True)
        part.rename(path)
    got = sha256(path)
    if got != sha:
        path.unlink()
        sys.exit(f"{path.name}: nesedí kontrolní součet ({got}) – soubor jsem smazal, zkus to znovu.")
    return path


def fetch(key: str) -> Path:
    name, url, sha = DOWNLOADS[key]
    return download(url, CACHE / name, sha)


def vc_runtime(explicit: Path | None) -> list:
    dirs = [explicit] if explicit else [Path(d) for g in VC_REDIST_GLOBS for d in sorted(glob.glob(g))[-1:]]
    dlls = [f for d in dirs if d and d.is_dir() for f in d.glob("*.dll")]
    names = {f.name.lower() for f in dlls}
    if not {"msvcp140.dll", "vcomp140.dll"} <= names:
        return []
    return dlls


def copy_tree(src: Path, dst: Path) -> None:
    if src.is_file():
        dst.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(src, dst)
        return
    for item in src.iterdir():
        if item.name in SKIP:
            continue
        copy_tree(item, dst / item.name)


def build(model_dir: Path, download_model: bool, vc_dir: Path | None, require_vc: bool) -> Path:
    stage = DIST / "Klipko"
    if stage.exists():
        shutil.rmtree(stage)
    app = stage / "app"
    bin_dir, lic_dir = app / "bin", app / "licenses"
    for d in (bin_dir, lic_dir, app / "models"):
        d.mkdir(parents=True)

    for name in APP_SOURCES:
        copy_tree(ROOT / name, app / name)

    # Přenosný Python. Soubor ._pth určuje, kde Python hledá moduly – přidáme složku app (..).
    with zipfile.ZipFile(fetch("python")) as z:
        z.extractall(app / "python")
    pth = next((app / "python").glob("python3*._pth"))
    lines = pth.read_text().splitlines()
    pth.write_text("\n".join(lines[:2] + [".."]) + "\n")

    # FFmpeg: jen ffmpeg.exe a ffprobe.exe (ffplay nepotřebujeme).
    with zipfile.ZipFile(fetch("ffmpeg")) as z:
        for info in z.infolist():
            base = info.filename.rsplit("/", 1)[-1]
            if base in ("ffmpeg.exe", "ffprobe.exe"):
                (bin_dir / base).write_bytes(z.read(info))
            elif base == "LICENSE":
                (lic_dir / "ffmpeg-LICENSE.txt").write_bytes(z.read(info))

    # whisper.cpp: whisper-cli.exe a všechny knihovny .dll (včetně variant pro různé procesory).
    with zipfile.ZipFile(fetch("whisper")) as z:
        for info in z.infolist():
            base = info.filename.rsplit("/", 1)[-1]
            if base == "whisper-cli.exe" or base.lower().endswith(".dll"):
                (bin_dir / base).write_bytes(z.read(info))
    if not (bin_dir / "whisper-cli.exe").exists():
        sys.exit("V ZIPu whisper.cpp chybí whisper-cli.exe")

    runtime = vc_runtime(vc_dir)
    for f in runtime:
        shutil.copy2(f, bin_dir / f.name)
    if runtime:
        print("Runtime Visual C++:", ", ".join(sorted(f.name for f in runtime)))
    elif require_vc:
        sys.exit("Nenašel jsem runtime Visual C++ (MSVCP140.dll, VCOMP140.dll) – viz --vc-runtime.")
    else:
        print("POZOR: bez runtime Visual C++ – titulky půjdou jen na PC, kde je nainstalovaný. Na vydání stav na Windows.")

    model = model_dir / MODEL
    if download_model:
        download(MODEL_URL, model, MODEL_SHA)
    elif not model.exists():
        sys.exit(f"Chybí model {model} (viz README – Automatické titulky, nebo --download-model).")
    shutil.copy2(model, app / "models" / MODEL)

    (lic_dir / "README.txt").write_text(LICENSES_NOTE.format(py=PYTHON_VERSION), encoding="utf-8")
    (stage / "Spustit Klipko.bat").write_bytes(LAUNCHER.replace("\n", "\r\n").encode("ascii"))
    # BOM, aby Poznámkový blok bezpečně poznal UTF-8 i ve starších Windows.
    (stage / "NAVOD.txt").write_bytes(b"\xef\xbb\xbf" + NAVOD.replace("\n", "\r\n").encode("utf-8"))

    out = DIST / "Klipko-Windows.zip"
    if out.exists():
        out.unlink()
    print(f"Balím {out.name} …")
    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED, compresslevel=6) as z:
        for f in sorted(stage.rglob("*")):
            if f.is_dir():
                continue
            arc = f.relative_to(DIST).as_posix()
            # Model a hudba už komprimované jsou – zbytečně by se to jen zdrželo.
            stored = f.suffix in (".bin", ".mp3", ".zip")
            z.write(f, arc, zipfile.ZIP_STORED if stored else zipfile.ZIP_DEFLATED)
    return out


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--models", type=Path, default=ROOT / "models", help="složka s modelem pro titulky")
    ap.add_argument("--download-model", action="store_true", help="model stáhnout z Hugging Face (když chybí)")
    ap.add_argument("--vc-runtime", type=Path, help="složka s msvcp140.dll a vcomp140.dll (jinak z Visual Studia)")
    ap.add_argument("--release", action="store_true", help="bez runtime Visual C++ skončit chybou")
    args = ap.parse_args()
    out = build(args.models, args.download_model, args.vc_runtime, args.release)
    print(f"Hotovo: {out}  ({out.stat().st_size / 1e6:.0f} MB)")


if __name__ == "__main__":
    main()
