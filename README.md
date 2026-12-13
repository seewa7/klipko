# ✂️ Klipko

Jednoduchý střihový program pro lidi, kteří video nikdy nestříhali.
Má funkce drahých programů (titulky, efekty, animace), ale ovládá se
intuitivně a běží i na slabších školních počítačích (Intel i5, 8 GB RAM,
integrovaná grafika).

---

## Stažení pro studenty

**👉 [seewa7.github.io/klipko](https://seewa7.github.io/klipko/)** – hotové Klipko pro Windows 10/11.
Stačí ZIP rozbalit a poklepat na `Spustit Klipko.bat`. Nic se neinstaluje, Python, FFmpeg
i automatické titulky jsou přibalené. Bez pywebview se Klipko otevře jako samostatné okno
v Edge (režim aplikace).

### Jak se balíček vydává

Balíček skládá `packaging/build_windows.py` (přenosný Python z python.org, FFmpeg, whisper.cpp,
model a runtime Visual C++; u všeho stahovaného kontroluje SHA-256). Oficiální vydání sestavuje
GitHub Actions na Windows, kde ho hned i otestuje (`packaging/smoke_test.py`: spuštění, nahrání
videa, přepis řeči, export) a nahraje do Releases:

```bash
git tag v0.1.1 && git push origin v0.1.1
```

Web ke stažení je ve složce `docs/` (GitHub Pages) a odkaz na stažení vede vždy na poslední vydání.

## Spuštění ze zdrojového kódu

### Windows (školní PC)

1. Nainstaluj **Python 3.9+** z python.org (zaškrtni „Add Python to PATH“).
2. Stáhni **FFmpeg** (build „essentials“ z gyan.dev) a z jeho složky `bin`
   nakopíruj `ffmpeg.exe` a `ffprobe.exe` do složky `bin/` tady v projektu.
3. V téhle složce spusť:

```bash
pip install -r requirements.txt
```

```bash
python run.py
```

Otevře se okno programu. Okno používá **Edge WebView2**, který je ve Windows 10/11
už nainstalovaný, takže je mnohem lehčí než Electron.

### Vývoj / ladění v prohlížeči

```bash
python run.py --browser
```

## Přepis řeči (automatické titulky)

Volitelné. Používá **whisper.cpp**, který běží offline jen na procesoru:

1. **Program:**
   - *Windows:* ze stránky vydání whisper.cpp na GitHubu (ggml-org/whisper.cpp) stáhni
     `whisper-bin-x64.zip` a `whisper-cli.exe` (i s `.dll` soubory) nakopíruj do `bin/`.
   - *Mac:* `brew install whisper-cpp` (Klipko si `whisper-cli` najde samo).
2. **Model:** stáhni `ggml-large-v3-turbo-q5_0.bin` (547 MB) z Hugging Face, repozitář
   `ggerganov/whisper.cpp`, a dej ho do `models/`.
   Kontrolní součet SHA-1: `e050f7970618a659205450ad97eb95a18d69c9ee`.
3. Restartuj Klipko. Tlačítko **✨ Auto titulky** i krok titulků v „Udělej to za mě“ teď fungují.

Když je v `models/` víc modelů, Klipko vezme ten nejlepší (pořadí je v `MODEL_PREFERENCE`
v `transcribe.py`). Po přidání lepšího modelu se uložené přepisy udělají znovu.

**Proč turbo a ne menší model.** Porovnání na skutečném videu z mobilu (tichý zvuk,
průměr −38 dB, věta „Raz, dva, raz, dva. Tohle je zkouška. Čus!“) a na čisté řeči
(hlas Zuzana z macOS). Měřeno na Apple M4 jen procesorem, 4 vlákna (bez GPU):

| Model | Velikost | Video z mobilu | Čistá řeč | 1 min řeči trvá |
|---|---|---|---|---|
| base | 148 MB | „Raz dva razda je skoužka. Čuž.“ ❌ | „vítejte umého videa“ (drobná chyba) | 2,6 s |
| small | 466 MB | „R2x2 tohle je skouška. Čus.“ ❌ | bez chyby | 10 s |
| **turbo** | 547 MB | **„Raz, dva, raz, dva. Tohle je zkouška. Čus!“** ✅ | bez chyby | 24 s |

Školní i5 bude asi 4–6× pomalejší než M4, takže turbo potřebuje zhruba 1,5–2,5 minuty
na minutu videa. To je odhad, ne měření. Hlasitější zvuk (normalizace `loudnorm`
před přepisem) výsledky nezlepšil, proto ho Klipko nedělá.

---

## Jak to funguje (architektura)

> Podrobný popis architektury (vrstvy, API, datový model, toky dat, export) je
> v samostatném dokumentu **[ARCHITEKTURA.md](ARCHITEKTURA.md)**.

```
┌──────────────── okno (pywebview / WebView2) ────────────────┐
│  UI v HTML + CSS + JavaScript   (ui/)                       │
│  úvodní obrazovka · knihovna · náhled · časová osa · export │
└───────────────┬─────────────────────────────────────────────┘
                │  HTTP na 127.0.0.1 (JSON API + soubory)
┌───────────────▼─────────────────────────────────────────────┐
│  Python backend   (klipko/)                                 │
│  server.py   – API, posílání videí s podporou přeskakování  │
│  media.py    – import, náhledy, vlnovky, proxy soubory      │
│  export.py   – poskládá časovou osu do příkazu FFmpeg       │
│  transcribe.py – přepis řeči přes whisper.cpp               │
│  jobs.py     – úlohy na pozadí (jen jedna těžká naráz)      │
└───────────────┬─────────────────────────────────────────────┘
                │
        FFmpeg · whisper.cpp   (bin/)
```

| Složka / soubor | Co obsahuje |
|---|---|
| `run.py` | spuštění programu |
| `klipko/` | Python backend |
| `ui/index.html`, `ui/css/style.css` | vzhled a rozvržení |
| `ui/js/store.js` | stav projektu, historie Zpět/Znovu, automatické ukládání |
| `ui/js/timeline.js` | časová osa: přesouvání, ořezávání, přichytávání |
| `ui/js/player.js` | náhled: synchronizace videa, zvuků a titulků |
| `ui/js/panels.js`, `inspector.js` | levý panel (média, text, zvuky) a vlastnosti klipu |
| `ui/js/actions.js` | akce: rozdělit, smazat, import, auto titulky |
| `ui/js/exporter.js` | okno „Uložit video“ |
| `ui/js/stickers.js` | nálepky: obrázek emoji a animace |
| `ui/js/textimg.js` | texty a titulky jako obrázky pro export |
| `ui/js/effects.js` | efekty kamery: přiblížení, rychlý zoom, posun, otřes |
| `ui/js/guide.js` | jednoduchý režim: průvodce „Krok za krokem“ |
| `ui/js/ducking.js` | úseky řeči a ztišení hudby pod řečí |
| `ui/js/silence.js` | Odstranit ticho |
| `ui/js/magic.js` | Udělej to za mě |
| `ui/js/looks.js` | filtry obrazu (barevná matice) |
| `ui/js/util.js` | drobnosti: formát času, české tvary slov, okna, toasty |
| `assets/sfx/`, `assets/music/` | zvukové efekty a hudba (vygenerované FFmpegem) |
| `workspace/` | projekt, náhledy a hotová videa (vytvoří se samo, smazat se dá kdykoliv) |

### Jak to zvládá slabé PC

- **Proxy soubory:** po importu se na pozadí vytvoří malá kopie videa (480p).
  S tou se plynule pracuje a až export použije originál v plné kvalitě.
- **Hardwarové kódování:** export si sám vyzkouší Intel Quick Sync (`h264_qsv`),
  a když nefunguje, přepne se na procesor (`libx264`).
- **Jedna těžká úloha naráz:** příprava videí, přepis i export jdou do fronty.
- **Animace jen přes `transform` a `opacity`:** ty zvládá i integrovaná grafika.
  Žádné rozmazávání pozadí.
- **Úsporný režim 🍃:** jedním tlačítkem vypne animované pozadí a efekty.
- **Přenosnost:** vše se ukládá do `workspace/` vedle programu, takže jde spustit i z flashky.

### Bezpečnost lokálního serveru

Server poslouchá jen na `127.0.0.1`, takže se na něj nedostane nikdo z jiného počítače.
Jenže webová stránka otevřená v prohlížeči na stejném PC by se na `127.0.0.1` obrátit mohla
(třeba aby nechala importovat cizí soubor). Proto server odmítne (chyba 403) každý požadavek,
který nemá adresu `127.0.0.1`/`localhost` v hlavičce `Host` (obrana proti podvrženému DNS jménu),
nebo který přišel z jiné stránky, než je Klipko samo (hlavička `Origin`).

### Jak funguje průvodce „Krok za krokem“

Úvodní obrazovka se ptá jen na jednu věc: **Krok za krokem** (jednoduchý režim),
nebo **Rovnou do editoru** (pokročilý). Formát videa se nevybírá, nastaví se sám
podle prvního přidaného záběru (`appendClips()` v `actions.js`). Průvodce je stejný editor,
jen s jiným rozvržením: třída `.guided` na `#app` schová levý panel a vlastnosti,
vlevo ukáže `#guide`. Jen kroky, kde se pracuje v čase, ukážou dole **zjednodušenou
časovou osu** s potřebnými stopami (`tracks` u kroku → atribut `data-gtracks`, CSS ostatní
stopy schová): stříhání jen Video, efekty Video + Efekty, hudba Video + Nálepky + Zvuk.
Klipy se na ní zkracují za kraje a posouvají a efekty se na ni přetahují z karet průvodce
stejně jako v plném editoru. Ostatní kroky osu nemají, aby začátečníka nemátla. Všechny
kroky volají stejné akce jako editor (`actions.js`, `silence.js`, `magic.js`), takže
po přechodu do plného editoru všechno zůstane a jde dál upravovat.

| Krok | Co uživatel udělá | Pustí dál, když |
|---|---|---|
| 1. Materiál | nahraje videa a fotky, kliknutím je přidá nebo odebere (✓) | je ve videu aspoň jeden záběr |
| 2. Pořadí | přetáhne záběry nebo použije šipky ↑ ↓, ✕ záběr odebere | zůstal aspoň jeden záběr |
| 3. Stříhání | „Vystřihni ticho za mě“, nebo „Sám“: posuvníky začátek a konec záběru | vždy |
| 4. Přechody | jeden druh přechodu pro všechny spoje, hned se přehraje | vždy |
| 5. Titulky | styl, titulky z řeči, nepovinný nadpis na začátek | nepíšou se zrovna titulky |
| 6. Efekty | „Přidej zoomy za mě“, nebo klik na efekt na místě posuvníku | vždy |
| 7. Hudba | hudba do pozadí (sama se ztiší pod řečí), nálepky, zvukové efekty | vždy |
| 8. Hotovo | shrnutí, Pustit celé, Uložit video, Pokračovat v plném editoru | – |

Každá změna se hned ukáže v náhledu (přechod, titulky, zoomy se rovnou přehrají).
Hotové kroky jdou nahoře proklikat zpátky. Rozdělaný krok se pamatuje v `localStorage`
(`klipko-guide`), takže „Pokračovat v rozdělaném projektu“ vrátí uživatele tam, kde skončil.
Tlačítko 🎛️ Plný editor nahoře průvodce kdykoli ukončí.

### Jak fungují přechody

Přechod patří ke klipu, *do kterého* se přechází (`transition: { type, duration }`).
Klipy se o délku přechodu na časové ose překrývají. Přesně tak to dělá i filtr
`xfade` ve FFmpegu, takže náhled a export počítají čas stejně. Přechod nikdy nesmí sníst víc
než půlku kratšího klipu (`transitionDur()` v JS a `transition_dur()` v Pythonu).

- **Náhled:** dvě vrstvy obrazu se střídají (sudé klipy v jedné, liché ve druhé).
  Během přechodu hrají obě a mění se jim průhlednost nebo posun. Mimo přechod
  se v druhé vrstvě dopředu načítá další klip, takže i ostrý střih je plynulý.
- **Export:** obraz se spojuje filtrem `xfade` (`fade`, `fadeblack`, `slideleft`)
  a zvuk filtrem `acrossfade`. Spoje bez přechodu jdou přes `concat`. Všechny klipy
  dostanou `settb=AVTB`, protože jinak `xfade` odmítne vstup z `concat` (jiná časová základna).

### Jak fungují nálepky

FFmpeg neumí kreslit barevné emoji. Rozhraní proto každé emoji vykreslí do PNG
(`<canvas>`, písmo Segoe UI Emoji) a stejný obrázek použije v náhledu i pošle do Pythonu
pro export (`workspace/stickers/`). Nálepka tak vypadá v náhledu i ve videu stejně.

Animace je čistá funkce času, která vrací zvětšení, posun a otočení. Je napsaná dvakrát
se stejnými vzorci: v JS (`stickerState()` v `ui/js/stickers.js`) pro náhled
a v Pythonu jako výrazy pro FFmpeg (`sticker_anim()` v `export.py`). V exportu je to řetězec
`rotate` → `scale` (s `eval=frame`, velikost se mění každý snímek) → `setpts` (posun na
správný čas) → `overlay`. U `rotate` je nutné `c=black@0`, protože s `c=none` by
po sobě nechávalo stopy z předchozích snímků.

### Jak fungují efekty kamery (zoom)

Efekty mají vlastní kategorii **Efekty** v levém panelu a vlastní stopu **Efekty** na časové
ose hned pod videem. Efekt se přetáhne na stopu (nebo na video), délka se nastaví tažením
za kraj, stejně jako u textu. Platí pro to, co je zrovna ve videu pod ním, i přes střihy
a přechody. Klip efektu je `{ start, in, out, effect, amount, x, y }`:
obraz se zvětší z-krát kolem bodu (fx, fy), který zůstává na místě.

| Efekt | Zvětšení z během efektu | Bod |
|---|---|---|
| Přiblížit | 1 → 1 + síla, pomalu po celou dobu | zvolený |
| Oddálit (pull out) | 1 + síla → 1 | zvolený |
| Rychlý zoom (push in) | za 0,35 s plynule 1 → 1 + síla, drží, posledních 0,35 s zpátky na 1 (u krátkého efektu třetiny) | zvolený |
| Posun doleva / doprava | pořád 1 + síla | vodorovně jede 1 → 0 / 0 → 1 |
| Otřes | pořád 1 + síla | kmitá: sin 7 Hz vodorovně, 9 Hz svisle |

Když se efekty překrývají, platí ten, který začal později.

**Náhled:** obě vrstvy obrazu jsou v jednom obalu `#vlayers`, který dostane CSS
`transform: scale(z)` s `transform-origin` (fx, fy). Zvětšuje se tak celý obraz najednou,
i během přechodu, a co přeteče, ořízne `.stage`.

**Export** (`effects_filter()` v `export.py`): jeden filtr na už spojené video.
`scale` s `eval=frame` snímek zvětší a `crop` z něj vyřízne původní velikost s posunem
`(iw − W) · fx`, takže bod fx zůstane na místě, přesně jako `transform-origin`.
Všechny efekty jsou v jednom výrazu `if(between(t, začátek, konec), …, if(…, 1))`,
nejpozději začatý je vnější podmínka. Mimo efekty je z = 1 a `scale` snímek jen propustí.
Změřeno na 10 s videa 1080×1920: s výrazem 0,17 s, bez filtru 0,26 s (v rámci šumu měření),
s plynulým přiblížením po celou dobu o 0,4 s déle. Školní PC to tedy nezdrží.

„Udělej to za mě“ přidá efekty podle triku z YouTube: po vystřižení ticha jsou za sebou
kousky téhož záběru a každý střih „poskočí“. Každý druhý kousek proto dostane rychlý
zoom (zvětšení 1,2), takže střih nepůsobí jako chyba, ale jako záměr.
Fotky se střídavě přibližují a oddalují, delší samostatné mluvení se nenápadně přiblíží.
Odstranit ticho a přechody posouvají efekty spolu s videem.

### Jak se titulky dostanou do videa

FFmpeg umí psát text jen filtrem `drawtext`, který v řadě sestavení chybí (třeba v brew
na Macu) a ani tam, kde je, neumí barevné emoji. Klipko ho proto vůbec nepoužívá:
těsně před exportem rozhraní nakreslí každý text do průhledného PNG (`ui/js/textimg.js`)
v přesném rozlišení videa, stejným písmem, velikostí, obrysem a stínem jako v náhledu
(`.tx` ve `style.css`), a pošle ho s projektem. Python obrázky uloží do pracovní složky
exportu a přeloží je přes video stejně jako nálepky (`overlay`). Zalomení řádků,
diakritika i emoji tak vypadají ve videu přesně jako v náhledu.

Animace nástupu (`text_anim()` v `export.py`) napodobují CSS `.anim-*`:

| Animace | Ve FFmpegu |
|---|---|
| Objeví se | `fade` na průhlednosti, 0,5 s |
| Vyskočí | `scale` s `eval=frame` z 30 % s překmitem + `fade` |
| Přiletí | `fade` + `overlay` posouvá `y` zespodu |
| Psací stroj | obrázek se zleva doplní průhlednem, `crop` v něm posouvá okno a `overlay` ho posouvá zpět, takže písmena stojí a jen přibývají (24 kroků za 0,9 s) |

Změřeno: 60 s video ve vysoké kvalitě se 45 titulky se exportuje 9,1 s místo 8,5 s
bez nich (+7 %), kreslení obrázků trvá 0,1 s.

### Jak funguje ztišení hudby (ducking)

1. **Hledání řeči:** při importu videa projde FFmpeg zvuk jen v pásmu lidského hlasu
   (`highpass=150, lowpass=3800`) a filtr `silencedetect` najde ticho. Řeč je zbytek.
   Výsledek se uloží k médiu (`voice`) a počítá se jen jednou.
2. **Úseky na časové ose:** `ui/js/ducking.js` přepočítá úseky podle ořezu klipů a slije
   ty, mezi kterými je méně než 0,8 s, aby hudba mezi větami „nepumpovala“.
3. **Obálka:** před řečí se hudba za 0,15 s ztiší, po řeči se za 0,45 s vrátí.
   Náhled tím násobí hlasitost `<audio>`, export použije stejný vzorec ve filtru `volume`
   s `eval=frame` (hlasitost se mění v čase).

Proč ne `sidechaincompress`? Kompresor reaguje na hlasitost průběžně, takže by se náhled
v prohlížeči nedal udělat stejně. Takhle je obálka předem spočítaná, je vidět na ose
a náhled i export znějí stejně. Změřeno: s nastavením „Hodně“ (25 %) je hudba při řeči
o 11,9 dB tišší (teorie: 12,0 dB).

Jeden výraz pro FFmpeg nesmí být moc dlouhý (se 400 úseky selže na „Cannot allocate memory“),
proto se úseky dělí po 20 do řetězu filtrů `volume`. Každý z nich je zapnutý jen ve svém
časovém okně. Kdyby byl celý graf filtrů delší než 20 000 znaků (Windows má limit délky
příkazu), uloží se do souboru a načte přes `-/filter_complex`.

### Jak funguje rychlost klipu

Klip má `speed` a jeho délka na ose je `(out − in) / speed`. `in` a `out` zůstávají
ve zdrojovém čase. Všechno, co převádí čas na ose na čas ve zdroji, jde přes dvě funkce
v `ui/js/store.js`: `dur()` a `srcTime()`. V Pythonu jim odpovídají `_dur()` a `_src_len()`.

- **Náhled:** `video.playbackRate` / `audio.playbackRate`. Prohlížeč sám zachová výšku hlasu.
- **Export:** obraz přes `setpts=(PTS-STARTPTS)/rychlost` a potom `fps=30` (dopočítá nebo
  vynechá snímky). Zvuk přes `atempo`, který mění tempo bez změny výšky. Pod 0,5× se řetězí.
- **Změřeno:** v exportu 2× odpovídá snímek v čase 2 s zdrojové 4. sekundě (PSNR 51 dB,
  bez rychlosti by to bylo 17 dB). Tón 220 Hz zůstane po zrychlení na 220 Hz.

### Jak funguje Odstranit ticho

Používá stejné úseky řeči jako ztišení hudby (`media.voice` z `silencedetect`).
Celé je to jen úprava časové osy v `ui/js/silence.js`, takže náhled i export souhlasí
automaticky a export se kvůli tomu nemusel měnit.

1. Z každého video klipu, ve kterém se mluví, se nechají jen kousky s řečí. Rezerva je
   0,15 s před slovem a 0,25 s po něm, aby slova nebyla useknutá. Pauzy kratší než 0,6 s
   se nestříhají, aby střih nebyl „trhaný“. Klipy bez řeči (fotky, záběry krajiny) zůstanou.
2. První kousek si nechá původní id i přechod, další jsou nové klipy.
3. Funkce `map()` přepočítá čas ze staré osy na novou. Texty a nálepky se posunou
   (a když leží celé v pauze, zmizí), hudba a efekty posunou jen začátek.
4. Všechno je jeden `commit()`, takže Ctrl+Z vrátí najednou klipy, texty i nálepky.

Změřeno na exportu: pauzy 1,5 s se zkrátily na 0,4 s (= rezervy). Titulek, který byl
uprostřed věty v čase 5,0 s, je po střihu na 2,553 s, tedy pořád na stejném slově.

### Jak funguje „Udělej to za mě“

Skládá dohromady funkce, které už program umí (`ui/js/magic.js`). Každý krok má `check()`,
který předem řekne, co udělá nebo proč ho přeskočí, a `run()`. Na pořadí záleží:

1. **Ticho** jako první, protože mění celou osu.
2. **Přechody** (prolnutí 0,6 s) jen mezi *různými* záběry. Mezi kousky stejného videa po
   vystřižení ticha ne, prolnutí uprostřed věty by „snědlo“ slova. Přechody posouvají klipy,
   proto se s nimi posunou i texty, nálepky a zvuky.
3. **Titulky** až po přechodech, jinak by se rozjely s řečí.
4. **Hudba:** přednost má hudba z knihovny, jinak vestavěná. Opakuje se, dokud nepokryje
   celé video, a ztiší se pod řečí.
5. **Nadpis** s názvem projektu na první 2,5 s.

Aby šlo všechno vrátit jedním Ctrl+Z, `store.js` umí `beginBatch()` / `endBatch()`.
Všechny `commit()` mezi nimi uloží do historie jen jeden snímek.

Vestavěná hudba je pomocí FFmpeg filtru `aevalsrc` (matematický výraz → zvuk) vygenerovaná
smyčka: akordy C–G–Am–F, basa, arpeggio, kopák a hi-hat. Má `builtin: "music"`,
zatímco efekty mají `builtin: true`, takže se hudba ztišuje a efekty ne.

### Jak funguje přepis na titulky

`klipko/transcribe.py`: FFmpeg vytáhne zvuk (16 kHz mono WAV) →
`whisper-cli -l cs -ojf --dtw large.v3.turbo -nfa` → JSON s větami a **časem každého slova**.
Surový přepis se uloží k médiu, takže se nemusí dělat znovu. Pak:

1. **Pryč s ne-řečí:** whisper u hudby nebo tónu píše poznámky typu `[Hudba]` nebo
   `*Skřícící*` (halucinace). Regulární výraz `NON_SPEECH` je vyhodí. Velký model si
   v tichu zase „vymyslí“ podpis z filmových titulků („Titulky vytvořil JohnyX.“), ty
   chytí `HALLUCINATION`. Věta mimo všechny úseky řeči ze `silencedetect` se zahodí
   a video, ve kterém se nemluví vůbec, se whisperu ani neposílá.
2. **Celé věty:** whisper občas utne větu doprostřed, tak se segmenty bez tečky slepí.
3. **Rozdělit:** každá věta je samostatný titulek, delší pauza začne nový. Věta delší
   než 5 slov se rozdělí na stejně dlouhé části (9 slov → 4 + 5), řez radši za čárkou.
4. **Načasovat podle slov:** titulek naskočí 0,15 s před prvním slovem a zmizí 0,4 s
   po posledním (aby se dal dočíst), nejméně na 0,8 s, ale nikdy přes další titulek.

**Proč časy slov (DTW).** Whisper sám dává čas jen celé věty, a to hrubě: na videu
z mobilu „0,0–4,58 s“, i když se mluvilo v 0,80–4,50 s. Titulky uvnitř věty se pak
musely odhadovat podle délky textu a nesedily. DTW (dynamic time warping) zarovná
každé slovo se zvukem podle toho, kam se model „díval“ při jeho psaní. Ověřeno
proti hlasitosti zvuku po 20 ms:

| Titulek | Mluví se (změřeno) | Titulek se ukáže |
|---|---|---|
| Raz, dva, raz, dva. | 0,80–1,55 s | 0,87–1,95 s |
| Tohle je zkouška. | 2,00–3,15 s | 1,95–3,50 s |
| Čus! | 4,30–4,50 s | 4,23–5,03 s |

Dřívější přichytávání k `silencedetect` tu selhalo: tiché a krátké „Čus!“ (0,2 s)
detekce řeči vůbec nenašla. DTW funguje jen bez „flash attention“ (`-nfa`), rychlost
přepisu se tím nezmění. U modelu bez DTW předvolby (`DTW_PRESETS`) Klipko použije
starý způsob (přichytit k řeči, čas podle délky textu).

Ztlumená videa se nepřepisují. Detekce řeči ví, kde končí zvuková stopa (bývá kratší
než video). Když se `detect_voice()` změní, zvýší se `VOICE_VERSION` a stará data
se přepočítají samy.

### Jak fungují filtry obrazu

CSS `brightness()` a FFmpeg `eq` počítají jas každý jinak (jeden násobí, druhý přičítá),
takže by náhled neodpovídal exportu. Klipko proto každý vzhled (předvolba × síla, potom
jas, kontrast, sytost) složí v `ui/js/looks.js` do **jedné barevné matice 3×4**:
nové R, G, B = kombinace starých + posun.

- **Náhled:** SVG filtr `<feColorMatrix>` s `color-interpolation-filters="sRGB"` na videu
  nebo fotce (ne na černých okrajích).
- **Export:** FFmpeg `colorchannelmixer` se stejnými čísly. Posun (4. sloupec) jde přes
  alfa kanál, který je u neprůhledného obrazu vždy 1. Filtr se dělá až po zmenšení
  (míň pixelů, rychlejší) a před doplněním černých okrajů.
- **Předvolby** jsou poskládané z jednoduchých operací (násobení kanálů, posun, sytost
  se stejnými koeficienty jako CSS `saturate()`, sépie, kontrast, „vybledlé“ černé).

**Změřeno** porovnáním pixelů (canvas se stejným SVG filtrem vs. snímek z exportu) na
4 místech a 4 vzhledech: rozdíl 1–3 úrovně z 255, stejně jako u videa bez filtru
(to je chyba kódování H.264). Filtry přitom barvy mění o 15–125 úrovní.

### Proč tyhle technologie

| Volba | Proč |
|---|---|
| Python | snadno se učí, dobře se v něm volá FFmpeg |
| HTML/CSS/JS rozhraní | animace a moderní vzhled se v něm dělají mnohem snáz než v Qt |
| pywebview místo Electronu | používá WebView2 ze systému, takže zabere o stovky MB RAM méně |
| FFmpeg | zdarma, extrémně rychlý, používá ho skoro každý střihový program |
| whisper.cpp | přepis řeči offline, na CPU, bez placeného API |

---

## Co už funguje ✅

- **Dva režimy hned na úvodu:** „Krok za krokem“ provede začátečníka v 8 krocích od nahrání
  videí po uložení (pak může pokračovat v plném editoru), „Rovnou do editoru“ ukáže všechno najednou
- Formát videa (na výšku / na šířku / čtverec) se nastaví sám podle prvního záběru,
  i u videa z mobilu natočeného na výšku (otočení z metadat bere `probe()` v úvahu)
- Import přetažením souborů nebo tlačítkem, náhledy a vlnovky zvuku
- Časová osa s 5 stopami (Video, Efekty, Text, Nálepky, Zvuk): magnetická video stopa,
  přesouvání, ořez za kraje, přichytávání, přiblížení. Překrývající se klipy se samy
  rozdělí do pruhů nad sebou.
- Rozdělení (S), mazání (Delete), Zpět/Znovu (Ctrl+Z / Ctrl+Y)
- Náhled se synchronizovaným videem, hudbou, efekty a titulky
- Titulky ve 3 stylech (Titulek, TikTok, Nadpis) a 4 animacích, při exportu se vypálí do videa
- **Efekty kamery** s vlastní stopou: pomalé přiblížení a oddálení, rychlý zoom (push in tam
  a zpátky), posun do strany a otřes. Přetáhnou se na časovou osu, délka jde tažením za kraj, síla
  a bod přiblížení vpravo. V „Udělej to za mě“ skryjí skoky po vystřižení ticha.
- **Přechody** mezi klipy: prolnutí, zatmění a posun. Stačí je přetáhnout na spoj
  nebo kliknout, délka jde nastavit a jedním tlačítkem je dáš mezi všechny klipy.
- **Nálepky a emoji** (48 kusů ve 4 skupinách) s animacemi Vyskočí, Třese se a Přiletí.
  V náhledu se posouvají myší, velikost jde nastavit.
- **Automatické ztišení hudby, když se mluví** (ducking). Program při importu sám najde
  řeč ve videu, na časové ose ukáže zelené proužky řeči a tmavé „zářezy“ v hudbě.
  Síla jde nastavit (Trochu / Hodně / Skoro úplně), zvukové efekty se neztišují.
- **Rychlost klipu** 0,5× / 1× / 1,5× / 2× / 4× u videí i hudby. Výška hlasu zůstává
  stejná, na ose je u klipu štítek 🐢 / 🐇.
- **Odstranit ticho:** jedním tlačítkem vystřihne pauzy, kde nikdo nemluví. Před střihem
  ukáže, kolik pauz a sekund najde, posune titulky, nálepky i zvuky a Ctrl+Z vše vrátí.
- **✨ Udělej to za mě:** jedním kliknutím odstraní ticho, přidá přechody mezi záběry, zoomy,
  titulky z řeči, hudbu do pozadí a úvodní nadpis. Předem ukáže, co udělá (kroky jdou vypnout),
  pak je animovaně odškrtává a Ctrl+Z vrátí všechno jedním krokem.
- Vestavěná podkresová hudba „Pohoda“ (16s smyčka vygenerovaná FFmpegem, žádná autorská práva)
- **Filtry obrazu:** 8 předvoleb (Teplý, Studený, Živý, Retro, Film, Sen, Černobílý, Noir)
  s náhledem na vlastním klipu, síla filtru a ruční jas, kontrast a sytost.
  Jedním klikem jdou použít na všechny klipy.
- 6 zvukových efektů jedním kliknutím
- Formát na šířku / na výšku / čtverec
- Export do MP4 (720p nebo 1080p) s průběhem a konfetami 🎉
- Automatické ukládání projektu
- Automatické titulky z řeči (po doinstalování whisper.cpp). Časy jsou přichycené k řeči,
  halucinace se vyhazují a přepis se ukládá.

## Plán dalšího vývoje 🛠️

1. **Další přechody** (zoom, rozmazání, stírání), stačí přidat do `TRANSITIONS` v `export.py`
   a k nim animaci v `player.js`
2. **Vlastní obrázky jako nálepky** (logo, PNG s průhledností), stejnou cestou jako emoji
3. **Plynulé zpomalení** (dopočítání mezisnímků filtrem `minterpolate`, na slabém PC ale pomalé)
4. **Přesnější hledání řeči** podle přepisu z whisper.cpp (pozná řeč i v hlučném prostředí)
5. **Střih přes text**: smažeš slovo v přepisu a zmizí i z videa
6. **Volba citlivosti** u Odstranit ticho (jen dlouhé pauzy / i krátké nádechy)
7. **Vlastní LUT filtry** (soubory `.cube` z Photoshopu nebo DaVinci), ve FFmpegu `lut3d`
8. **Víc vestavěné hudby** (veselá, napínavá, klidná) a výběr nálady v „Udělej to za mě“

## Známá omezení

- Jeden projekt naráz (ukládá se do `workspace/project.json`).
