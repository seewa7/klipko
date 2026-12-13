"""Kouřový test hotového balíčku: spustí Klipko jako student a projde hlavní cestu.

    python packaging/smoke_test.py <složka Klipko> [--python <python.exe>]

Na Windows (GitHub Actions) se použije přibalený app/python/python.exe. Test:
  1. spustí server (bez otevření okna) a počká na /api/state,
  2. ověří, že Klipko vidí FFmpeg i whisper,
  3. vyrobí krátké video s řečí, nahraje ho a počká na náhledovou kopii,
  4. nechá ho přepsat na titulky (whisper),
  5. vyexportuje projekt a zkontroluje výsledné MP4,
  6. ověří, že druhé spuštění jen pozná běžící Klipko.
"""
from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
import tempfile
import time
import urllib.parse
import urllib.request
from pathlib import Path

PORT = 8765
BASE = f"http://127.0.0.1:{PORT}"


def port_free(port: int) -> bool:
    import socket
    with socket.socket() as s:
        return s.connect_ex(("127.0.0.1", port)) != 0


def call(method: str, path: str, body=None, raw: bytes | None = None, timeout=60):
    data = raw if raw is not None else (json.dumps(body).encode() if body is not None else None)
    req = urllib.request.Request(BASE + path, data=data, method=method,
                                 headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.loads(r.read())


def wait_job(job: dict, limit: float) -> dict:
    end = time.time() + limit
    while time.time() < end:
        job = call("GET", f"/api/jobs/{job['id']}")
        if job["status"] in ("done", "error"):
            return job
        time.sleep(1)
    raise SystemExit(f"Úloha {job['kind']} nedoběhla do {limit:.0f} s: {job}")


def step(msg: str) -> None:
    print(f"\n== {msg}", flush=True)


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("klipko", type=Path, help="rozbalená složka Klipko")
    ap.add_argument("--python", help="jiný Python než přibalený (na Macu)")
    ap.add_argument("--port", type=int, default=PORT, help="jiný port (když na 8765 běží opravdové Klipko)")
    args = ap.parse_args()
    global BASE
    BASE = f"http://127.0.0.1:{args.port}"
    # Pojistka: test nesmí nahrávat do Klipka, které na tom portu už někomu běží.
    if not port_free(args.port):
        raise SystemExit(f"Na portu {args.port} už něco běží – zvol jiný přes --port.")
    port_args = [] if args.port == PORT else ["--port", str(args.port)]
    app = args.klipko.resolve() / "app"
    win = sys.platform == "win32"
    py = args.python or str(app / "python" / ("python.exe" if win else "python"))
    exe = ".exe" if win else ""
    ffmpeg = app / "bin" / f"ffmpeg{exe}"
    if not ffmpeg.exists():
        ffmpeg = Path("ffmpeg")

    step(f"Spouštím Klipko ({py})")
    srv = subprocess.Popen([py, str(app / "run.py"), "--no-open", *port_args], cwd=app)
    try:
        for _ in range(60):
            try:
                state = call("GET", "/api/state", timeout=3)
                break
            except OSError:
                if srv.poll() is not None:
                    raise SystemExit(f"Server skončil s kódem {srv.returncode}")
                time.sleep(1)
        else:
            raise SystemExit("Server nenaběhl do 60 s")
        print("features:", state["features"])
        assert not state["features"]["ffmpegError"], state["features"]["ffmpegError"]
        assert state["features"]["whisper"], "Klipko nevidí whisper-cli nebo model"

        if not port_args:
            step("Druhé spuštění má jen poznat běžící Klipko")
            out = subprocess.run([py, str(app / "run.py"), "--no-open"], cwd=app, capture_output=True,
                                 text=True, encoding="utf-8", errors="replace", timeout=60)
            print(out.stdout.strip())
            assert out.returncode == 0 and "už běží" in out.stdout, out

        tmp = Path(tempfile.mkdtemp())
        step("Vyrábím testovací video s řečí")
        speech = tmp / "speech.wav"
        if win:
            ps = ("Add-Type -AssemblyName System.Speech; $s = New-Object System.Speech.Synthesis.SpeechSynthesizer; "
                  f"$s.SetOutputToWaveFile('{speech}'); $s.Speak('Hello everyone. This is a short test of the video "
                  "editor. We cut clips, add music and export the video.'); $s.Dispose()")
            subprocess.run(["powershell", "-NoProfile", "-Command", ps], timeout=120)
        elif sys.platform == "darwin":
            subprocess.run(["say", "-o", str(speech), "--data-format=LEI16@22050",
                            "Hello everyone. This is a short test of the video editor."], timeout=120)
        audio_in = ["-i", str(speech)] if speech.exists() and speech.stat().st_size > 10000 else \
            ["-f", "lavfi", "-i", "sine=frequency=440:duration=6"]
        print("řeč:", "ano" if audio_in[0] == "-i" else "ne (jen tón)")
        video = tmp / "test video.mp4"
        subprocess.run([str(ffmpeg), "-y", "-v", "error", "-f", "lavfi", "-i", "testsrc2=size=1280x720:rate=30",
                        *audio_in, "-shortest", "-t", "8", "-c:v", "libx264", "-pix_fmt", "yuv420p",
                        "-c:a", "aac", str(video)], check=True)

        step("Nahrávám video do Klipka")
        item = call("POST", "/api/upload?name=" + urllib.parse.quote(video.name), raw=video.read_bytes(), timeout=120)
        for _ in range(180):
            media = {m["id"]: m for m in call("GET", "/api/media")}[item["id"]]
            if media["status"] in ("ready", "error"):
                break
            time.sleep(1)
        print("médium:", media["status"], media["duration"], media["error"])
        assert media["status"] == "ready", media

        step("Přepis řeči (whisper)")
        job = wait_job(call("POST", "/api/transcribe", {"mediaId": item["id"]}), 900)
        print("přepis:", job["status"], job["message"], json.dumps(job["result"], ensure_ascii=False)[:400])
        assert job["status"] == "done", job

        step("Export")
        dur = min(6.0, float(media["duration"]))
        project = {
            "version": 1, "name": "Kourovy test", "format": "landscape", "textStyle": "classic",
            "tracks": {"video": [{"id": "c1", "mediaId": item["id"], "in": 0, "out": dur, "start": 0, "volume": 1}],
                       "effect": [], "text": [], "sticker": [], "audio": []},
            "ducking": {"enabled": True, "amount": 0.25},
        }
        job = wait_job(call("POST", "/api/export", {"project": project, "quality": "sd"}), 600)
        print("export:", job["status"], job["message"], job["detail"][-600:] if job.get("detail") else "")
        assert job["status"] == "done", job
        out_file = app / "workspace" / "exports" / job["result"]["file"]
        assert out_file.exists() and out_file.stat().st_size > 20000, out_file
        print("video:", out_file.name, out_file.stat().st_size, "B")
        with urllib.request.urlopen(f"{BASE}/exports/{urllib.parse.quote(out_file.name)}") as r:
            assert r.status == 200 and len(r.read()) == out_file.stat().st_size
        print("\nVŠECHNO PROŠLO ✔")
    finally:
        srv.terminate()
        try:
            srv.wait(10)
        except subprocess.TimeoutExpired:
            srv.kill()


if __name__ == "__main__":
    main()
