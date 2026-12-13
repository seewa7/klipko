"""Spuštění Klipka.

    python run.py              – otevře program v okně (potřebuje pywebview)
    python run.py --browser    – otevře program v prohlížeči (na vývoj a ladění)

Bez pywebview (třeba v přenosné verzi pro Windows) se Klipko otevře v Edge nebo Chrome
„jako aplikace“ – samostatné okno bez adresního řádku. Když to nejde, v běžném prohlížeči.
"""
from __future__ import annotations

import argparse
import os
import shutil
import subprocess
import sys
import time
import urllib.request
import webbrowser

from klipko import server


class WindowApi:
    """Funkce, které může rozhraní volat přímo (jen v okně, ne v prohlížeči)."""

    def __init__(self) -> None:
        self.window = None

    def pick_files(self):
        import webview
        result = self.window.create_file_dialog(
            webview.OPEN_DIALOG, allow_multiple=True,
            file_types=("Videa, fotky a hudba (*.mp4;*.mov;*.mkv;*.avi;*.webm;*.jpg;*.jpeg;*.png;*.mp3;*.wav;*.m4a)",
                        "Všechny soubory (*.*)"),
        )
        return list(result or [])


# Pevný port, aby si prohlížeč pamatoval nastavení (localStorage patří ke konkrétnímu portu).
DEFAULT_PORT = 8765


def app_browser() -> str | None:
    """Edge nebo Chrome, které umí otevřít stránku jako samostatné okno (--app)."""
    if sys.platform == "win32":
        roots = [os.environ.get(k) for k in ("ProgramFiles(x86)", "ProgramFiles", "LOCALAPPDATA")]
        rel = [r"Microsoft\Edge\Application\msedge.exe", r"Google\Chrome\Application\chrome.exe"]
        for r in rel:
            for root in roots:
                if root and os.path.isfile(os.path.join(root, r)):
                    return os.path.join(root, r)
        return None
    return shutil.which("microsoft-edge") or shutil.which("google-chrome") or shutil.which("chromium")


def open_window(url: str, plain_browser: bool) -> None:
    exe = None if plain_browser else app_browser()
    if exe:
        try:
            subprocess.Popen([exe, f"--app={url}", "--window-size=1440,880"])
            return
        except OSError:
            pass
    webbrowser.open(url)


def running_klipko(port: int) -> bool:
    """Neběží už na tomhle portu Klipko? (Druhý dvojklik nemá spouštět druhý server.)"""
    try:
        with urllib.request.urlopen(f"http://127.0.0.1:{port}/", timeout=1.5) as r:
            return b"Klipko" in r.read(4096)
    except OSError:
        return False


def start_server(port: int | None):
    if port is not None:
        return server.start(port)
    if running_klipko(DEFAULT_PORT):
        return None
    try:
        return server.start(DEFAULT_PORT)
    except OSError:
        if running_klipko(DEFAULT_PORT):
            return None
        return server.start(0)  # port je obsazený něčím jiným – vezmeme volný


def main() -> None:
    # Výpisy s diakritikou nesmí Klipko shodit, ani když konzole na Windows neumí UTF-8.
    for stream in (sys.stdout, sys.stderr):
        if stream is not None and hasattr(stream, "reconfigure"):
            stream.reconfigure(encoding="utf-8", errors="replace")
    parser = argparse.ArgumentParser(description="Klipko – jednoduchý střih videa")
    parser.add_argument("--browser", action="store_true", help="otevřít v prohlížeči místo okna")
    parser.add_argument("--no-open", action="store_true", help="jen spustit server")
    parser.add_argument("--port", type=int, default=None)
    args = parser.parse_args()

    httpd = start_server(args.port)
    if httpd is None:
        print("Klipko už běží – otevírám jeho okno.")
        if not args.no_open:
            open_window(f"http://127.0.0.1:{DEFAULT_PORT}/", args.browser)
        return
    url = f"http://127.0.0.1:{httpd.server_address[1]}/"

    if not args.browser and not args.no_open:
        try:
            import webview
        except ImportError:
            pass  # bez pywebview → okno v Edge/Chrome, viz níže
        else:
            api = WindowApi()
            api.window = webview.create_window(
                "Klipko", url, js_api=api, width=1440, height=880, min_size=(1100, 680),
                background_color="#0B0B14",
            )
            webview.start()
            return

    print(f"Klipko běží na {url}")
    print("Tohle okno nech otevřené. Až budeš hotový, zavři ho – tím se Klipko vypne.")
    if not args.no_open:
        open_window(url, args.browser)
    try:
        while True:
            time.sleep(1)
    except KeyboardInterrupt:
        sys.exit(0)


if __name__ == "__main__":
    main()
