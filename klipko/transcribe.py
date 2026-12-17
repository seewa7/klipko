"""Automatický přepis řeči na titulky pomocí whisper.cpp.

whisper.cpp běží čistě na procesoru a offline – ideální pro školní PC.
Stačí do bin/ nakopírovat whisper-cli(.exe) a do models/ model
ggml-large-v3-turbo-q5_0.bin (~550 MB). Menší modely (base, small) jsou rychlejší,
ale češtinu z mobilu přepisují špatně.

Časování: whisper umí metodou DTW říct, kdy zazní každé slovo (přesnost ~0,1 s).
Titulky se pak řídí slovy – naskočí se začátkem věty a zmizí chvíli po jejím konci.
"""
from __future__ import annotations

import json
import math
import os
import re
import subprocess
from pathlib import Path
from typing import Optional

from . import jobs
from .ffmpeg_tools import NO_WINDOW, FFmpegError, ToolMissing, find_tool, run, tool
from .paths import MODELS_DIR, TMP_DIR

# Místo řeči (hudba, tón, potlesk) whisper občas píše poznámky typu „[Hudba]“, „*Skřícící*“
# nebo „♪“ – to nejsou titulky, vyhodíme je.
NON_SPEECH = re.compile(r"^\s*([\[(*♪♫].*[\])*♪♫]|[\W_]*)\s*$")
# Typické „halucinace“ – whisper se učil i na filmech s titulky, takže v tichu nebo hudbě
# občas „slyší“ podpis překladatele („Titulky vytvořil JohnyX.“) nebo webovou adresu.
HALLUCINATION = re.compile(r"titulky\s+(vytvořil|připravil|přeložil)|překlad\s*:|www\.|\.(cz|com)\b|amara\.org", re.I)

# Na skutečné řeči z mobilu (tichá, s ruchy) base i small píšou nesmysly, turbo ji přepíše
# správně. Na 1 minutu řeči potřebuje turbo ~24 s na Apple M4 (4 vlákna, bez GPU),
# školní i5 bude asi 4–6× pomalejší. Viz README, sekce Přepis řeči.
MODEL_PREFERENCE = ["ggml-large-v3-turbo-q5_0.bin", "ggml-large-v3-turbo.bin", "ggml-small.bin",
                    "ggml-base.bin", "ggml-base-q5_1.bin", "ggml-tiny.bin"]
# Pro DTW musí whisper znát „hlavy pozornosti“ daného modelu – název modelu → předvolba.
DTW_PRESETS = {"large-v3-turbo": "large.v3.turbo", "large-v3": "large.v3", "medium": "medium",
               "small": "small", "base": "base", "tiny": "tiny"}
TRANSCRIPT_VERSION = 2  # 2 = s časy slov; starší uložené přepisy se udělají znovu

WORDS_PER_SUBTITLE = 5
LEAD = 0.15        # s – titulek naskočí kousek před slovem (DTW hlásí slovo ~0,1 s po začátku)
HOLD = 0.4         # s – po posledním slově zůstane chvíli vidět, ať se dá dočíst
MIN_SHOW = 0.8     # s – kratší titulek by jen problikl
PAUSE_SPLIT = 0.7  # s – delší pauza mezi slovy = nový titulek
SENTENCE_END = ".!?…"


def whisper_binary() -> Optional[str]:
    return find_tool("whisper-cli") or find_tool("whisper")


def whisper_model() -> Optional[Path]:
    for name in MODEL_PREFERENCE:
        if (MODELS_DIR / name).exists():
            return MODELS_DIR / name
    found = sorted(MODELS_DIR.glob("ggml-*.bin"))
    return found[0] if found else None


def available() -> bool:
    return bool(whisper_binary() and whisper_model())


def dtw_preset(model: Path) -> Optional[str]:
    """„ggml-large-v3-turbo-q5_0.bin“ → „large.v3.turbo“ (kvantizace „-q5_0“ na tom nic nemění)."""
    name = re.sub(r"-q\d_\d$", "", model.name.removeprefix("ggml-").removesuffix(".bin"))
    return DTW_PRESETS.get(name)


# ------------------------------------------------------------ z výstupu whisperu

def _segments(data: dict) -> list:
    """JSON z whisper-cli → [{start, end, text, words?}].

    words = [{start, end, text}] podle DTW. Slovo začíná tokenem s mezerou na začátku,
    tečky a čárky se jen přilepí (jejich čas bývá posunutý do pauzy, proto ho nebereme).
    """
    out = []
    for s in data.get("transcription", []):
        words: list = []
        for tok in s.get("tokens", []):
            text, t = tok["text"], tok.get("t_dtw", -1) / 100
            if text.startswith("[_"):  # speciální tokeny ([_BEG_], [_TT_123])
                continue
            has_letter = re.search(r"\w", text) is not None
            if words and (not text.startswith(" ") or not has_letter):
                words[-1]["text"] += text.strip() if not has_letter else text
                if has_letter and t >= 0:
                    words[-1]["end"] = t
            elif has_letter:
                words.append({"start": t, "end": t, "text": text.strip()})
        seg = {"start": s["offsets"]["from"] / 1000, "end": s["offsets"]["to"] / 1000, "text": s["text"].strip()}
        if words and all(w["start"] >= 0 for w in words):
            seg["words"] = [{**w, "start": round(w["start"], 2), "end": round(w["end"], 2)} for w in words]
        out.append(seg)
    return out


# ------------------------------------------------------------ úpravy

def _snap_to_voice(segments: list, voice: Optional[list], snap: bool = True) -> list:
    """Kousek, kde podle silencedetect (media.voice) nikdo nemluví, je halucinace – vyhodíme ho.

    snap=True navíc přichytí hrubé časy whisperu (třeba „0–4 s“, i když se mluví až
    od 1,5 s) k úsekům řeči. S časy slov z DTW to netřeba – ty jsou přesnější
    a silencedetect navíc přehlédne tichá nebo krátká slova („Čus!“ za 0,2 s).
    voice=None znamená „řeč se ještě nehledala“ – pak necháme všechno, jak je.
    """
    if voice is None:
        return segments
    out = []
    for seg in segments:
        hits = [v for v in voice if v[1] > seg["start"] and v[0] < seg["end"]]
        if not hits:
            continue
        s, e = max(seg["start"], hits[0][0]), min(seg["end"], hits[-1][1])
        if snap and e - s >= 0.3:
            seg = {**seg, "start": s, "end": e}
        out.append(seg)
    return out


def _merge_sentences(segments: list) -> list:
    """Whisper občas utne větu doprostřed („…jak se“ | „stříhá video“). Slepíme ji zpátky,
    ať se pak dělí podle čárek a teček, ne náhodně."""
    out: list = []
    for seg in segments:
        prev = out[-1] if out else None
        if prev and prev["text"][-1:] not in SENTENCE_END and seg["start"] - prev["end"] < 0.5:
            prev["text"] = f"{prev['text']} {seg['text']}"
            prev["end"] = seg["end"]
            if "words" in prev:
                prev["words"] = prev["words"] + seg.get("words", [])
        elif seg["text"]:
            out.append({**seg, "words": list(seg["words"])} if "words" in seg else dict(seg))
    return out


def _chunk_words(words: list) -> list:
    """Rozdělí slova na titulky.

    1. Kousky = věty; delší pauza mezi slovy (PAUSE_SPLIT) začne nový kousek.
    2. Kousek delší než WORDS_PER_SUBTITLE se rozdělí na stejně dlouhé části (9 slov → 4 + 5,
       ne 5 + 4 s osamělým „škole.“). Řez se posune o slovo, když tím padne za čárku.
    """
    pieces: list = []
    cur: list = []
    for w in words:
        if cur and w["start"] - cur[-1]["end"] > PAUSE_SPLIT:
            pieces.append(cur)
            cur = []
        cur.append(w)
        if w["text"][-1] in SENTENCE_END:
            pieces.append(cur)
            cur = []
    if cur:
        pieces.append(cur)

    chunks: list = []
    for p in pieces:
        parts = math.ceil(len(p) / WORDS_PER_SUBTITLE)
        cuts, prev = [], 0
        for j in range(1, parts):
            ideal = round(len(p) * j / parts)
            commas = [c for c in (ideal - 1, ideal, ideal + 1) if prev < c < len(p) and p[c - 1]["text"][-1] in ",;:"]
            cut = min(commas, key=lambda c: abs(c - ideal)) if commas else ideal
            cuts.append(cut)
            prev = cut
        bounds = [0, *cuts, len(p)]
        chunks += [p[a:b] for a, b in zip(bounds, bounds[1:]) if b > a]
    return chunks


def _timed_subtitles(segments: list) -> list:
    """Titulky podle časů slov: od prvního slova (o LEAD dřív) do posledního (+ HOLD),
    nejméně MIN_SHOW, ale nikdy přes začátek dalšího titulku."""
    chunks = [c for seg in segments for c in _chunk_words(seg["words"])]
    out: list = []
    for k, chunk in enumerate(chunks):
        start = max(0.0, chunk[0]["start"] - LEAD, out[-1]["end"] if out else 0.0)
        end = max(chunk[-1]["end"] + HOLD, start + MIN_SHOW)
        if k + 1 < len(chunks):
            end = min(end, max(start + 0.3, chunks[k + 1][0]["start"] - LEAD))
        out.append({"start": round(start, 3), "end": round(end, 3), "text": " ".join(w["text"] for w in chunk)})
    return out


def _split(segments: list) -> list:
    """Bez časů slov (model bez DTW): dlouhé věty rozseká na krátké titulky.

    Láme se po WORDS_PER_SUBTITLE slovech, ale radši za čárkou nebo tečkou,
    a čas se rozdělí podle délky textu (dlouhá slova se říkají déle).
    """
    out = []
    for seg in segments:
        words = seg["text"].split()
        if not words:
            continue
        chunks, cur = [], []
        for w in words:
            cur.append(w)
            if len(cur) >= WORDS_PER_SUBTITLE or (len(cur) >= 3 and w[-1] in ",.!?;:"):
                chunks.append(cur)
                cur = []
        if cur:
            if chunks and len(cur) == 1:
                chunks[-1].append(cur[0])  # osamělé poslední slovo přilepíme k předchozímu
            else:
                chunks.append(cur)
        span = seg["end"] - seg["start"]
        total = sum(len(w) + 1 for w in words)
        t = seg["start"]
        for chunk in chunks:
            d = span * sum(len(w) + 1 for w in chunk) / total
            out.append({"start": round(t, 3), "end": round(t + d, 3), "text": " ".join(chunk)})
            t += d
    return out


def _subtitles(media: dict, raw: list) -> dict:
    """Ze surového přepisu udělá titulky: pryč s ne-řečí → (přichytit k řeči) → celé věty → rozdělit."""
    speech = [s for s in raw if not NON_SPEECH.match(s["text"]) and not HALLUCINATION.search(s["text"])]
    if speech and all("words" in s for s in speech):
        subs = _timed_subtitles(_merge_sentences(_snap_to_voice(speech, media.get("voice"), snap=False)))
    else:
        subs = _split(_merge_sentences(_snap_to_voice(speech, media.get("voice"))))
    return {"mediaId": media["id"], "segments": subs}


# ------------------------------------------------------------ úloha

def start_transcription(media: dict, language: str = "cs", on_done=None) -> jobs.Job:
    """Přepíše řeč z média. Hotový přepis se uloží k médiu (media["transcript"]),
    takže podruhé (třeba „Napsat titulky znovu“ v průvodci) už whisper nemusí poslouchat znovu.
    on_done(media) se zavolá po novém přepisu – server pak uloží knihovnu."""
    def work(job: jobs.Job) -> dict:
        binary, model = whisper_binary(), whisper_model()
        cached = media.get("transcript")
        # přepis z jiného (horšího) modelu nebo starší verze nepoužijeme – udělá se znovu
        if (cached and model and cached.get("language") == language and cached.get("model") == model.name
                and cached.get("v") == TRANSCRIPT_VERSION):
            job.message = "Přepis už mám hotový"
            return _subtitles(media, cached["segments"])

        if not binary or not model:
            raise ToolMissing("Přepis řeči zatím není nainstalovaný. Návod najdeš v README (sekce Přepis).")

        TMP_DIR.mkdir(parents=True, exist_ok=True)
        wav = TMP_DIR / f"{media['id']}.wav"
        out_base = TMP_DIR / f"{media['id']}-whisper"
        job.message = "Vytahuji zvuk…"
        res = run([tool("ffmpeg"), "-y", "-i", media["path"], "-vn", "-ar", "16000", "-ac", "1",
                   "-c:a", "pcm_s16le", str(wav)])
        if res.returncode != 0:
            raise FFmpegError("Nepodařilo se vytáhnout zvuk z videa.", res.stderr)

        job.message = "Poslouchám a píšu…"
        threads = str(max(1, (os.cpu_count() or 4) - 1))
        args = [binary, "-m", str(model), "-f", str(wav), "-l", language, "-t", threads,
                "-ojf", "-of", str(out_base), "-pp"]
        preset = dtw_preset(model)
        if preset:
            # časy slov (DTW) nefungují s „flash attention“ – vypneme ji (rychlost se nezmění)
            args += ["--dtw", preset, "-nfa"]
        proc = subprocess.Popen(
            args, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True,
            encoding="utf-8", errors="replace", creationflags=NO_WINDOW,
        )
        assert proc.stdout is not None
        tail = []
        for line in proc.stdout:
            tail = (tail + [line])[-20:]
            m = re.search(r"progress\s*=\s*(\d+)%", line)
            if m:
                job.set_progress(int(m.group(1)) / 100)
        proc.wait()
        wav.unlink(missing_ok=True)
        if proc.returncode != 0:
            raise FFmpegError("Přepis se nepovedl.", "".join(tail))

        json_file = out_base.with_suffix(".json")
        data = json.loads(json_file.read_text("utf-8"))
        json_file.unlink(missing_ok=True)
        segments = _segments(data)
        media["transcript"] = {"language": language, "model": model.name, "v": TRANSCRIPT_VERSION,
                               "segments": segments}
        if on_done:
            on_done(media)
        return _subtitles(media, segments)

    return jobs.submit("transcribe", f"Přepisuji {media['name']}", work)
