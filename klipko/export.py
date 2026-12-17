"""Export hotového videa.

Z časové osy poskládá jeden příkaz pro FFmpeg (filter_complex):
  1. každý klip ořízne, zrychlí/zpomalí, obarví filtrem a zmenší/doplní černými pruhy
     na cílové rozlišení,
  2. klipy spojí za sebe (concat, s přechody xfade + acrossfade),
     a přidá efekty kamery ze stopy Efekty (přiblížení, posun, otřes),
  3. přimíchá hudbu a zvukové efekty (amix) a ztiší hudbu pod řečí (volume),
  4. přeloží přes video animované nálepky (overlay),
  5. stejně přeloží texty a titulky – jako obrázky, které nakreslilo rozhraní
     (ui/js/textimg.js); drawtext v mnoha sestaveních FFmpegu chybí a neumí emoji.
"""
from __future__ import annotations

import base64
import binascii
import math
import shutil
import sys
import time
import uuid
from pathlib import Path
from typing import Optional

from . import jobs
from .ffmpeg_tools import FFmpegError, encoder_args, pick_encoder, run_with_progress
from .media import Library
from .paths import EXPORT_DIR, STICKER_DIR, TMP_DIR

FPS = 30
FORMATS = {
    # formát: (šířka, výška) pro kvalitu „hd“; „fast“ je zmenšená na 2/3
    "landscape": (1920, 1080),
    "portrait": (1080, 1920),
    "square": (1080, 1080),
}

# svislý střed textu jako část výšky videa (top v .tx.classic/.tiktok/.title ve style.css)
TEXT_TOP = {"classic": 0.86, "tiktok": 0.62, "title": 0.5}

# druh přechodu v projektu → název přechodu ve filtru xfade
TRANSITIONS = {"fade": "fade", "black": "fadeblack", "slide": "slideleft"}

def _even(v: float) -> int:
    v = int(round(v))
    return v - v % 2


def resolution(fmt: str, quality: str) -> tuple:
    w, h = FORMATS.get(fmt, FORMATS["landscape"])
    if quality == "fast":
        w, h = _even(w * 2 / 3), _even(h * 2 / 3)
    return w, h


def _speed(clip: dict) -> float:
    return float(clip.get("speed") or 1)


def _src_len(clip: dict) -> float:
    """Kolik sekund zdrojového souboru klip použije."""
    return max(0.05, float(clip["out"]) - float(clip["in"]))


def _dur(clip: dict) -> float:
    """Délka klipu na časové ose – stejně jako dur() v ui/js/store.js."""
    return _src_len(clip) / _speed(clip)


def _atempo(speed: float) -> str:
    """Zrychlení/zpomalení zvuku bez změny výšky hlasu (atempo umí 0,5–100×, menší se řetězí)."""
    if abs(speed - 1) < 1e-6:
        return ""
    parts = []
    while speed < 0.5:
        parts.append("atempo=0.5")
        speed /= 0.5
    parts.append(f"atempo={speed:.4f}")
    return ",".join(parts) + ","


GAP_EPS = 0.02  # menší mezera se bere jako „klipy navazují“ – stejně jako GAP_EPS v ui/js/store.js


def transition_dur(prev: Optional[dict], clip: dict) -> float:
    """Stejné pravidlo jako transitionDur() v ui/js/store.js – max. půlka kratšího klipu."""
    tr = clip.get("transition") or {}
    if prev is None or tr.get("type") not in TRANSITIONS:
        return 0.0
    return max(0.0, min(float(tr.get("duration", 0.8)), _dur(prev) / 2, _dur(clip) / 2))


def look_filter(m: Optional[list]) -> str:
    """Filtr obrazu: barevná matice 3×4 z ui/js/looks.js → FFmpeg colorchannelmixer.

    Posun (4. sloupec) jde přes alfa kanál: u neprůhledného obrazu je alfa = 1,
    takže „ra=0.05“ znamená „k červené přičti 5 %“. Stejná čísla dostane
    v náhledu SVG filtr feColorMatrix, proto výsledek vypadá stejně.
    """
    if not m or len(m) != 12:
        return ""
    names = ["rr", "rg", "rb", "ra", "gr", "gg", "gb", "ga", "br", "bg", "bb", "ba"]
    return "format=rgba,colorchannelmixer=" + ":".join(f"{n}={float(v):.5f}" for n, v in zip(names, m)) + ","


# efekty kamery → výchozí síla (stejné jako EFFECTS v ui/js/effects.js)
EFFECT_AMOUNT = {"zoom-in": 0.15, "zoom-out": 0.15, "push": 0.25, "pan-left": 0.2, "pan-right": 0.2, "shake": 0.06}
PUSH_RAMP = 0.35  # s – jak rychle rychlý zoom najede a odjede (PUSH_RAMP v effects.js)


def effect_expr(clip: dict) -> tuple:
    """Efekt jako výrazy FFmpegu (z, fx, fy) v čase t celého videa.

    Vzorce musí odpovídat effectState() v ui/js/effects.js.
    """
    kind = clip["effect"]
    a = min(1.0, max(0.0, float(clip.get("amount", EFFECT_AMOUNT[kind]))))
    x, y = f"{float(clip.get('x', 0.5)):.3f}", f"{float(clip.get('y', 0.5)):.3f}"
    s = float(clip["start"])
    u = f"(t-{s:.3f})"
    p = f"min(1,max(0,{u}/{max(_dur(clip), 0.001):.3f}))"
    z = f"{1 + a:.4f}"
    if kind == "zoom-in":
        return f"(1+{a:.4f}*{p})", x, y
    if kind == "zoom-out":
        return f"(1+{a:.4f}*(1-{p}))", x, y
    if kind == "pan-left":
        return z, f"(1-{p})", y
    if kind == "pan-right":
        return z, p, y
    if kind == "shake":
        return z, f"(0.5+0.5*sin(2*PI*7*{u}))", f"(0.5+0.5*sin(2*PI*9*{u}+1))"
    # push: rychle najede, drží, na konci rychle odjede – plynule (smoothstep q²·(3 − 2q))
    d = _dur(clip)
    ramp = max(min(PUSH_RAMP, d / 3), 0.001)
    q_in, q_out = f"min(1,max(0,{u}/{ramp:.3f}))", f"min(1,max(0,({d:.3f}-{u})/{ramp:.3f}))"
    ease = lambda q: f"({q}*{q}*(3-2*{q}))"  # noqa: E731
    return f"(1+{a:.4f}*{ease(q_in)}*{ease(q_out)})", x, y


def effects_filter(effects: list, total: float, W: int, H: int) -> str:
    """Všechny efekty jako jeden filtr na hotové video: zvětšit z-krát a vyříznout W×H tak,
    aby bod (fx, fy) zůstal na místě (jako transform-origin v náhledu).

    Mimo efekty je z = 1 a scale pak snímek jen propustí, takže to skoro nic nestojí.
    Překrývající se efekty: platí později začatý, proto ho testujeme první.
    """
    active = sorted((c for c in effects if c.get("effect") in EFFECT_AMOUNT and float(c["start"]) < total),
                    key=lambda c: float(c["start"]), reverse=True)
    if not active:
        return ""
    parts = [(f"between(t,{float(c['start']):.3f},{float(c['start']) + _dur(c):.3f})", effect_expr(c)) for c in active]

    def pick(i: int, default: str) -> str:
        expr = default
        for cond, values in reversed(parts):  # od nejstaršího, nejnovější skončí jako vnější podmínka
            expr = f"if({cond},{values[i]},{expr})"
        return expr

    z, fx, fy = pick(0, "1"), pick(1, "0.5"), pick(2, "0.5")
    return (f"scale=w='{W}*{z}':h='{H}*{z}':eval=frame,"
            f"crop={W}:{H}:x='(iw-{W})*{fx}':y='(ih-{H})*{fy}'")


def sticker_key(emoji: str) -> str:
    """„🔥“ → „1f525“ – stejné jako stickerKey() v ui/js/stickers.js."""
    return "-".join(f"{ord(ch):x}" for ch in emoji)


def sticker_anim(clip: dict, u: str) -> dict:
    """Animace nálepky jako výrazy pro FFmpeg; u = výraz pro čas od začátku nálepky.

    Vzorce musí odpovídat stickerState() v ui/js/stickers.js:
    k = zvětšení, dx = posun v šířkách videa, rot = otočení v radiánech.
    """
    D = _dur(clip)
    anim = clip.get("anim", "pop")
    if anim == "pop":
        tin, tout = min(0.45, D * 0.4), min(0.25, D * 0.3)
        q = f"(min(1,{u}/{tin:.3f})-1)"
        return {"k": f"(1+2.70158*pow({q},3)+1.70158*pow({q},2))*clip(({D:.3f}-{u})/{tout:.3f},0,1)"}
    if anim == "shake":
        return {"k": f"min(1,{u}/0.15)", "rot": f"0.2*sin(2*PI*5*{u})"}
    if anim == "fly":
        x = float(clip.get("x", 0.5))
        tin, tout = min(0.6, D * 0.4), min(0.4, D * 0.3)
        return {"dx": (f"if(lt({u},{tin:.3f}),-{x + 0.3:.4f}*pow(1-{u}/{tin:.3f},3),"
                       f"if(gt({u},{D - tout:.3f}),{1.3 - x:.4f}*pow(({u}-{D - tout:.3f})/{tout:.3f},3),0))")}
    return {}


def text_anim(clip: dict, s: float, h: int) -> tuple:
    """Animace nástupu textu jako filtry FFmpegu; musí odpovídat .anim-* ve style.css.

    Vrací (filtry pro obrázek textu, výraz x, výraz y pro overlay).
    Ve filtrech obrázku je t čas od začátku textu, v overlay čas celého videa.
    """
    x, y = "(W-w)/2", f"H*{TEXT_TOP.get(clip.get('style'), TEXT_TOP['classic']):.3f}-h/2"
    g = f"(t-{s:.3f})"
    anim = clip.get("anim")
    if anim == "pop":  # z 30 % velikosti „vyskočí“ s mírným překmitem (--spring)
        q = "(min(1,t/0.5)-1)"
        k = f"(0.3+0.7*(1+2.70158*pow({q},3)+1.70158*pow({q},2)))"
        return f"scale=w='max(2,iw*{k})':h=-1:eval=frame,fade=t=in:st=0:d=0.3:alpha=1,", x, y
    if anim == "slide":  # přijede zespodu o 40 % své výšky
        return "fade=t=in:st=0:d=0.55:alpha=1,", x, f"{y}+{0.4 * h:.1f}*pow(1-min(1,{g}/0.55),4)"
    if anim == "fade":
        return "fade=t=in:st=0:d=0.5:alpha=1,", x, y
    if anim == "type":
        # Psací stroj: text se odkrývá zleva ve 24 krocích. Obrázek doplníme zleva průhlednem,
        # okno vlastní šířky v něm posouváme doprava a overlay ho posouvá zpět,
        # takže písmena stojí na místě a jen přibývají.
        f = lambda u: f"floor(min(1,{u}/0.9)*24)/24"  # noqa: E731
        return (f"pad=w=2*iw:h=ih:x=iw:y=0:color=black@0,crop=w=iw/2:h=ih:x='ow*{f('t')}':y=0,",
                f"(W-w)/2-w*(1-{f(g)})", y)
    return "", x, y


def _png_size(data: bytes) -> tuple:
    if data[:8] != b"\x89PNG\r\n\x1a\n" or data[12:16] != b"IHDR":
        raise ValueError("není PNG")
    return int.from_bytes(data[16:20], "big"), int.from_bytes(data[20:24], "big")


DUCK_CHUNK = 20  # tolik úseků řeči do jednoho výrazu – s víc stovkami FFmpeg výraz nezpracuje


def duck_filters(duck: Optional[dict], start: float, end: float) -> list:
    """Obálka ztišení hudby jako řetěz filtrů volume (t = čas celého videa).

    Stejný vzorec jako duckGain() v ui/js/ducking.js: každý úsek řeči [a, b] má
    váhu 0–1 s náběhem `attack` před a doběhem `release` po. Úseky se nepřekrývají
    (UI je slévá), takže váhy stačí sečíst.

    Úseky dělíme po DUCK_CHUNK do samostatných filtrů, které jsou zapnuté jen ve svém
    časovém okně (enable). V každém okamžiku tak ztišuje nejvýš jeden z nich.
    """
    if not duck or not duck.get("regions"):
        return []
    att, rel, cut = float(duck["attack"]), float(duck["release"]), 1 - float(duck["amount"])
    regions = [r for r in duck["regions"] if r[1] + rel > start and r[0] - att < end]  # jen úseky v klipu
    out = []
    for i in range(0, len(regions), DUCK_CHUNK):
        chunk = regions[i:i + DUCK_CHUNK]
        terms = "+".join(
            f"clip((t-{a - att:.3f})/{att:.3f},0,1)*clip(({b + rel:.3f}-t)/{rel:.3f},0,1)" for a, b in chunk
        )
        window = f"between(t,{chunk[0][0] - att:.3f},{chunk[-1][1] + rel:.3f})"
        out.append(f"volume='1-{cut:.3f}*({terms})':eval=frame:enable='{window}'")
    return out


def _join_clips(clips: list, filters: list):
    """Spojí připravené klipy [v0][a0], [v1][a1]… za sebe.

    Bez přechodů stačí jeden concat. S přechody je řetězíme po dvou:
    přechod = xfade (obraz) + acrossfade (zvuk), jinak concat dvou kusů.
    Vrací názvy výstupů a celkovou délku.
    """
    n = len(clips)
    if not any(transition_dur(clips[k - 1], clips[k]) for k in range(1, n)):
        pairs = "".join(f"[v{k}][a{k}]" for k in range(n))
        filters.append(f"{pairs}concat=n={n}:v=1:a=1[vcat][acat]")
        return "[vcat]", "[acat]", sum(_dur(c) for c in clips)

    cur_v, cur_a, length = "[v0]", "[a0]", _dur(clips[0])
    for k in range(1, n):
        td = transition_dur(clips[k - 1], clips[k])
        if td > 0:
            name = TRANSITIONS[clips[k]["transition"]["type"]]
            offset = length - td  # přechod začne td sekund před koncem dosavadního videa
            filters.append(f"{cur_v}[v{k}]xfade=transition={name}:duration={td:.3f}:offset={offset:.3f}[jv{k}]")
            filters.append(f"{cur_a}[a{k}]acrossfade=d={td:.3f}[ja{k}]")
            length = offset + _dur(clips[k])
        else:
            filters.append(f"{cur_v}{cur_a}[v{k}][a{k}]concat=n=2:v=1:a=1[jv{k}][ja{k}]")
            length += _dur(clips[k])
        cur_v, cur_a = f"[jv{k}]", f"[ja{k}]"
    return cur_v, cur_a, length


def build_command(project: dict, lib: Library, quality: str, out_path: Path, work_dir: Path,
                  duck: Optional[dict] = None, looks: Optional[dict] = None, texts: Optional[dict] = None):
    W, H = resolution(project.get("format", "landscape"), quality)
    tracks = project.get("tracks", {})
    video_clips = tracks.get("video", [])
    if not video_clips:
        raise FFmpegError("Na časové ose není žádné video ani fotka. Přidej tam aspoň jeden klip.")

    inputs: list = []
    filters: list = []
    warnings: list = []
    idx = 0

    # --- 1) videa a fotky za sebou
    # Chybějící klip nesmíme jen přeskočit – všechno za ním by se posunulo a titulky by neseděly.
    for clip in video_clips:
        media = lib.get(clip["mediaId"])
        if not media or not Path(media["path"]).exists():
            name = media["name"] if media else "?"
            raise FFmpegError(f"Soubor „{name}“ se nepodařilo najít. Nepřesunul jsi ho jinam? "
                              "Vrať ho zpátky, nebo klip z časové osy smaž.")
    # Bez magnetu můžou být mezi klipy mezery – ty vyplníme černým obrazem s tichem
    # (pseudo-klip bez mediaId), aby všechno za mezerou zůstalo na svém místě.
    clips = []
    cursor = 0.0
    for clip in video_clips:
        gap = float(clip.get("start", cursor)) - cursor
        if gap > GAP_EPS and not clip.get("transition"):
            clips.append({"id": f"gap{len(clips)}", "gap": True, "in": 0.0, "out": gap})
        clips.append(clip)
        cursor = max(cursor, float(clip.get("start", cursor)) + _dur(clip))

    for k, clip in enumerate(clips):
        if clip.get("gap"):
            d = _dur(clip)
            filters.append(f"color=c=black:s={W}x{H}:r={FPS}:d={d:.3f},format=yuv420p,setsar=1,settb=AVTB[v{k}]")
            filters.append(f"anullsrc=r=48000:cl=stereo,atrim=duration={d:.3f}[a{k}]")
            continue
        media = lib.get(clip["mediaId"])
        d = _dur(clip)
        if media["kind"] == "image":
            inputs += ["-loop", "1", "-framerate", str(FPS), "-t", f"{d:.3f}", "-i", media["path"]]
        else:
            inputs += ["-ss", f"{float(clip['in']):.3f}", "-t", f"{_src_len(clip):.3f}", "-i", media["path"]]
        sp = _speed(clip) if media["kind"] != "image" else 1.0
        filters.append(
            f"[{idx}:v]scale={W}:{H}:force_original_aspect_ratio=decrease,"
            # filtr obrazu až po zmenšení (míň pixelů = rychlejší) a před černými okraji
            + look_filter((looks or {}).get(clip["id"]))
            + f"pad={W}:{H}:(ow-iw)/2:(oh-ih)/2:color=black,setsar=1,"
            # rychlost: časy snímků vydělíme rychlostí, fps pak dopočítá/vyhodí snímky na 30 za sekundu
            + (f"setpts=(PTS-STARTPTS)/{sp:.4f}," if sp != 1 else "")
            + f"fps={FPS},format=yuv420p,"
            f"trim=duration={d:.3f},setpts=PTS-STARTPTS,"
            # settb=AVTB: concat a xfade musí počítat čas ve stejných jednotkách, jinak xfade spadne
            + f"settb=AVTB[v{k}]"
        )
        if media["hasAudio"]:
            vol = float(clip.get("volume", 1))
            filters.append(
                f"[{idx}:a]aformat=sample_rates=48000:channel_layouts=stereo,volume={vol:.2f},{_atempo(sp)}"
                f"apad,atrim=duration={d:.3f},asetpts=PTS-STARTPTS[a{k}]"
            )
        else:
            filters.append(f"anullsrc=r=48000:cl=stereo,atrim=duration={d:.3f}[a{k}]")
        idx += 1

    v_out, a_out, total = _join_clips(clips, filters)

    # efekty kamery na hotovém videu – stejně jako v náhledu zvětšují obraz i během přechodu
    fx = effects_filter(tracks.get("effect", []), total, W, H)
    if fx:
        filters.append(f"{v_out}{fx}[vfx]")
        v_out = "[vfx]"

    # --- 2) hudba a zvukové efekty
    mix = []
    for clip in tracks.get("audio", []):
        media = lib.get(clip["mediaId"])
        if float(clip["start"]) >= total:
            continue
        if not media or not Path(media["path"]).exists():
            warnings.append(f"Zvuk „{media['name'] if media else '?'}“ se nepodařilo najít, ve videu chybí.")
            continue
        d = _dur(clip)
        delay = int(float(clip["start"]) * 1000)
        vol = float(clip.get("volume", 1))
        inputs += ["-ss", f"{float(clip['in']):.3f}", "-t", f"{_src_len(clip):.3f}", "-i", media["path"]]
        ducked = duck_filters(duck, float(clip["start"]), float(clip["start"]) + d) \
            if clip.get("duck", media.get("builtin") is not True) else []  # efekty (builtin=True) ne
        filters.append(
            f"[{idx}:a]aformat=sample_rates=48000:channel_layouts=stereo,volume={vol:.2f},{_atempo(_speed(clip))}"
            f"adelay={delay}|{delay}"
            # po adelay je čas t už čas celého videa, takže obálka sedí na úseky řeči
            + "".join(f",{f}" for f in ducked)
            + f"[m{idx}]"
        )
        mix.append(f"[m{idx}]")
        idx += 1
    if mix:
        filters.append(f"{a_out}{''.join(mix)}amix=inputs={len(mix) + 1}:duration=first:normalize=0[amix]")
        a_out = "[amix]"

    # --- 3) nálepky (obrázek emoji: otočit → změnit velikost → posunout v čase → přeložit přes video)
    missing = False
    for clip in tracks.get("sticker", []):
        s = float(clip["start"])
        png = STICKER_DIR / f"{sticker_key(clip.get('sticker', ''))}.png"
        if s >= total:
            continue
        if not png.exists():
            missing = True
            continue
        d = _dur(clip)
        local = sticker_anim(clip, "t")                # čas od začátku nálepky (vlastní stopa obrázku)
        glob = sticker_anim(clip, f"(t-{s:.3f})")      # totéž, ale v overlay, kde t je čas celého videa
        rot = "rot" in local
        # Otočený obrázek má větší plátno (úhlopříčka), aby se rohy neořízly – zvětšíme ho o √2.
        base = float(clip.get("size", 0.24)) * min(W, H) * (math.sqrt(2) if rot else 1)
        x, y = float(clip.get("x", 0.5)), float(clip.get("y", 0.5))
        inputs += ["-loop", "1", "-framerate", str(FPS), "-t", f"{d:.3f}", "-i", str(png)]
        chain = f"[{idx}:v]format=rgba,"
        if rot:
            # c=black@0: průhledné pozadí; s c=none by po sobě nechávalo stopy z předchozích snímků
            chain += f"rotate=a='{local['rot']}':c=black@0:ow='hypot(iw,ih)':oh=ow,"
        chain += (f"scale=w='max(2,{base:.1f}*{local.get('k', '1')})':h=-1:eval=frame,"
                  f"setpts=PTS+{s:.3f}/TB[sk{idx}]")
        filters.append(chain)
        filters.append(
            f"{v_out}[sk{idx}]overlay=x='W*{x:.4f}-w/2+W*{glob.get('dx', '0')}':y='H*{y:.4f}-h/2':"
            f"eval=frame:enable='between(t,{s:.3f},{s + d:.3f})'[so{idx}]"
        )
        v_out = f"[so{idx}]"
        idx += 1
    if missing:
        warnings.append("Některé nálepky se nepodařilo připravit, ve videu chybí.")

    # --- 4) texty a titulky (PNG z ui/js/textimg.js → animace nástupu → přeložit přes video)
    missing = False
    for clip in tracks.get("text", []):
        s = float(clip["start"])
        if not clip.get("text", "").strip() or s >= total:
            continue
        try:
            png = base64.b64decode((texts or {})[clip["id"]], validate=True)
            _w, h = _png_size(png)
        except (KeyError, TypeError, ValueError, binascii.Error):
            missing = True
            continue
        d = _dur(clip)
        # Obrázek leží v pracovní složce (FFmpeg v ní běží), cestu tak není třeba nijak escapovat.
        (work_dir / f"text{idx}.png").write_bytes(png)
        inputs += ["-loop", "1", "-framerate", str(FPS), "-t", f"{d:.3f}", "-i", f"text{idx}.png"]
        anim, x, y = text_anim(clip, s, h)
        filters.append(f"[{idx}:v]format=rgba,{anim}setpts=PTS+{s:.3f}/TB[tx{idx}]")
        filters.append(
            f"{v_out}[tx{idx}]overlay=x='{x}':y='{y}':eval=frame:enable='between(t,{s:.3f},{s + d:.3f})'[to{idx}]"
        )
        v_out = f"[to{idx}]"
        idx += 1
    if missing:
        warnings.append("Některé texty se nepodařilo připravit, ve videu chybí.")

    encoder = pick_encoder()
    tail = ["-map", v_out, "-map", a_out, "-c:a", "aac", "-b:a", "160k",
            "-movflags", "+faststart", "-shortest", str(out_path)]
    graph = ";".join(filters)
    if len(graph) > 20000:
        # Windows má limit délky příkazu (~32 tisíc znaků) – dlouhý graf dáme do souboru.
        # „-/volba soubor“ = načti hodnotu volby ze souboru (FFmpeg 7+).
        (work_dir / "graph.txt").write_text(graph, "utf-8")
        args = inputs + ["-/filter_complex", "graph.txt"]
    else:
        args = inputs + ["-filter_complex", graph]
    return args, tail, encoder, total, warnings


def _free_name(base: str) -> Path:
    """„Video 2026-10-28 12-14.mp4“, a když už existuje, tak „… (2).mp4“ atd."""
    path = EXPORT_DIR / f"{base}.mp4"
    n = 2
    while path.exists():
        path = EXPORT_DIR / f"{base} ({n}).mp4"
        n += 1
    return path


def start_export(project: dict, lib: Library, quality: str, duck: Optional[dict] = None,
                 looks: Optional[dict] = None, texts: Optional[dict] = None) -> jobs.Job:
    safe = "".join(ch for ch in project.get("name", "video") if ch.isalnum() or ch in " -_").strip() or "video"

    def work(job: jobs.Job) -> dict:
        # Jméno a pracovní složku určujeme až při spuštění – úlohy čekají ve frontě,
        # takže dva exporty po sobě se nesmí navzájem přepsat.
        out_path = _free_name(f"{safe} {time.strftime('%Y-%m-%d %H-%M')}")
        work_dir = TMP_DIR / f"export-{uuid.uuid4().hex[:8]}"
        work_dir.mkdir(parents=True, exist_ok=True)
        try:
            # Chyba v sestavení příkazu (prázdná osa, chybějící soubor) jde rovnou k uživateli.
            args, tail, encoder, total, warnings = build_command(project, lib, quality, out_path, work_dir, duck, looks, texts)
            try:
                run_with_progress(args + encoder_args(encoder, quality) + tail, total, job.set_progress, cwd=work_dir)
            except FFmpegError:
                if encoder == "libx264":
                    raise
                # Hardwarový enkodér občas zlobí – zkusíme to znovu na procesoru.
                run_with_progress(args + encoder_args("libx264", quality) + tail, total, job.set_progress, cwd=work_dir)
        except Exception:
            out_path.unlink(missing_ok=True)  # nedodělané video v exportech nenecháme
            raise
        finally:
            shutil.rmtree(work_dir, ignore_errors=True)
        return {"file": out_path.name, "path": str(out_path), "warnings": warnings}

    return jobs.submit("export", "Vytvářím video", work)


def reveal(path: Path) -> None:
    """Otevře složku s hotovým videem v průzkumníku / Finderu."""
    import subprocess
    if sys.platform == "win32":
        subprocess.Popen(["explorer", "/select,", str(path)])
    elif sys.platform == "darwin":
        subprocess.Popen(["open", "-R", str(path)])
    else:
        subprocess.Popen(["xdg-open", str(path.parent)])
