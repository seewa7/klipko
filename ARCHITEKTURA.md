# 🏗️ Architektura programu Klipko

Klipko je jednoduchý střihový program pro začátečníky. Musí běžet i na slabých školních
počítačích a nesmí potřebovat internet. Tento dokument popisuje, z jakých částí se program
skládá, jak spolu ty části mluví a proč je to postavené právě takhle.

> Rychlý přehled pro uživatele (spuštění, ovládání, co už funguje) je v [README.md](README.md).
> Tady jde o to, **jak je program postavený uvnitř**.

---

## Obsah

1. [Ve zkratce](#1-ve-zkratce)
2. [Použité technologie](#2-použité-technologie)
3. [Celkový pohled: tři vrstvy](#3-celkový-pohled-tři-vrstvy)
4. [Struktura složek](#4-struktura-složek)
5. [Backend (Python)](#5-backend-python)
6. [Frontend (JavaScript)](#6-frontend-javascript)
7. [Datový model: projekt jako JSON](#7-datový-model-projekt-jako-json)
8. [Hlavní toky dat](#8-hlavní-toky-dat)
9. [Jak vzniká výsledné video (export)](#9-jak-vzniká-výsledné-video-export)
10. [Náhled = export](#10-náhled--export)
11. [Výkon na slabém počítači](#11-výkon-na-slabém-počítači)
12. [Bezpečnost](#12-bezpečnost)
13. [Kde jsou uložená data](#13-kde-jsou-uložená-data)
14. [Jak přidat novou funkci](#14-jak-přidat-novou-funkci)

---

## 1. Ve zkratce

Klipko funguje jako malý **lokální webový server s rozhraním v okně**:

- **Python** spustí malý HTTP server jen na adrese `127.0.0.1`, tedy jen pro tenhle počítač.
  Stará se o soubory a o všechny těžké výpočty.
- **Rozhraní** je obyčejná webová stránka (HTML, CSS, JavaScript). Otevře se v okně programu
  (pywebview), nebo při vývoji v prohlížeči.
- **FFmpeg** dělá veškerou práci s videem: zjistí, co je soubor zač, udělá zmenšené kopie
  a nakonec vyrenderuje výsledné video.
- **whisper.cpp** přepíše řeč na titulky, offline a jen na procesoru.

Celý program dodržuje čtyři zásady:

| Zásada | Co to znamená v praxi |
|---|---|
| **Žádný internet, žádný cloud** | Všechno běží na počítači uživatele. Videa nikam neodcházejí. |
| **Jednoduché technologie** | Žádný framework, žádná databáze, žádný build krok. Kód jde rovnou spustit. |
| **Šetrnost k výkonu** | Editace probíhá nad malou kopií videa. Těžké úlohy jdou jedna po druhé. |
| **Přenosnost** | Všechna data jsou ve složce `workspace/` vedle programu. Jde to spustit i z flashky. |

---

## 2. Použité technologie

| Technologie | Kde | K čemu | Proč zrovna tahle |
|---|---|---|---|
| **Python 3.9+** (jen standardní knihovna) | `klipko/`, `run.py` | server, správa médií, sestavení exportu | snadno se čte, dobře se z něj volají jiné programy |
| `http.server` (`ThreadingHTTPServer`) | `server.py` | lokální HTTP server | je přímo v Pythonu, nic se nemusí instalovat |
| **pywebview** | `run.py` | okno programu | používá prohlížeč, který už je v systému (WebView2), a zabere o stovky MB RAM míň než Electron |
| **HTML + CSS** | `ui/index.html`, `ui/css/style.css` | vzhled, rozvržení, animace | moderní vzhled se tu dělá mnohem snáz než v Qt nebo Tkinteru |
| **JavaScript (ES moduly)** bez frameworku | `ui/js/` | celé rozhraní a logika editoru | prohlížeč moduly načte sám, není potřeba npm ani bundler |
| `<video>`, `<audio>`, Web Audio API | `player.js`, `ducking.js` | náhled a ztišování hudby | umí to každý prohlížeč |
| `<canvas>` | `textimg.js`, `stickers.js` | vykreslení textů a emoji do PNG | FFmpeg barevné emoji kreslit neumí |
| **FFmpeg / ffprobe** | `ffmpeg_tools.py`, `media.py`, `export.py` | analýza, proxy, náhledy, export | zdarma, extrémně rychlý, standard v oboru |
| **whisper.cpp** | `transcribe.py` | přepis řeči na titulky | offline, na CPU, bez placeného API |
| **JSON soubory** | `workspace/` | uložení projektu a knihovny médií | čitelné, jednoduché, databáze by tu byla zbytečná |

Jediná knihovna, kterou je potřeba doinstalovat, je `pywebview` (`requirements.txt`).
Bez ní se program otevře v prohlížeči.

---

## 3. Celkový pohled: tři vrstvy

```
┌──────────────────────── okno programu (pywebview) / prohlížeč ─────────────────────────┐
│                                                                                         │
│   ROZHRANÍ  (ui/)       HTML + CSS + JavaScript                                         │
│                                                                                         │
│   úvodní volba ─┬─► průvodce „Krok za krokem“ (guide.js)                                │
│                 └─► plný editor: levý panel · náhled · vlastnosti · časová osa          │
│                                                                                         │
│   stav projektu (store.js) ── události ──► všechny části rozhraní se překreslí          │
│                                                                                         │
└──────────────┬──────────────────────────────────────────────────▲──────────────────────┘
               │ JSON API  (/api/…)                                │ soubory (/files/…)
               │ uložit projekt, import, export, přepis            │ proxy videa, náhledy,
               ▼                                                   │ vlnky, hotová videa
┌──────────────────────────────────────────────────────────────────┴──────────────────────┐
│                                                                                         │
│   BACKEND  (klipko/)    Python, HTTP server jen na 127.0.0.1                            │
│                                                                                         │
│   server.py ── media.py (knihovna) ── export.py ── transcribe.py                        │
│                       │                   │              │                              │
│                       └──────── jobs.py (fronta úloh na pozadí) ───┘                    │
│                                                                                         │
└──────────────┬──────────────────────────────────────────────────────────────────────────┘
               │ spouští jako samostatné procesy
               ▼
┌─────────────────────────────────────────────────────────────────────────────────────────┐
│   NÁSTROJE  (bin/ nebo systém)      ffmpeg · ffprobe · whisper-cli   +  models/        │
└─────────────────────────────────────────────────────────────────────────────────────────┘
```

**Rozdělení práce:**

- **Rozhraní** řeší všechno, co uživatel vidí a dělá: časovou osu, náhled, Zpět/Znovu,
  průvodce a chytré funkce typu „Odstranit ticho“. Projekt drží v paměti jako objekt.
- **Backend** řeší všechno, co sahá na disk nebo je výpočetně náročné: import souborů,
  zmenšené kopie, hledání řeči, přepis a export.
- **Nástroje** (FFmpeg, whisper.cpp) jsou hotové programy, které backend jen spouští
  se správnými parametry.

---

## 4. Struktura složek

```
seminarka/
├── run.py                  spuštění: server + okno (nebo prohlížeč)
├── requirements.txt        pywebview
├── README.md               návod a přehled funkcí
├── ARCHITEKTURA.md         tento dokument
│
├── klipko/                 BACKEND (Python, ~1 600 řádků)
│   ├── server.py           HTTP server: JSON API + posílání souborů
│   ├── media.py            knihovna médií: import, náhledy, vlnky, proxy, řeč
│   ├── ffmpeg_tools.py     obal nad FFmpeg: probe, enkodér, průběh, detekce řeči
│   ├── export.py           převod časové osy na jeden příkaz FFmpeg
│   ├── transcribe.py       přepis řeči na titulky (whisper.cpp)
│   ├── jobs.py             fronta úloh na pozadí
│   └── paths.py            všechny cesty na jednom místě
│
├── ui/                     ROZHRANÍ (~5 300 řádků)
│   ├── index.html          kostra celé aplikace
│   ├── css/style.css       vzhled, barvy, animace
│   └── js/                 18 modulů (popis níže)
│
├── assets/                 vestavěné zvuky (sfx/) a hudba (music/)
├── bin/                    ffmpeg, ffprobe, whisper-cli (na Windows)
├── models/                 model pro přepis řeči (ggml-*.bin)
│
└── workspace/              DATA UŽIVATELE (vytvoří se samo)
    ├── project.json        aktuální projekt
    ├── library.json        seznam importovaných médií
    ├── media/<id>/         proxy.mp4, thumb.jpg, wave.png pro každé médium
    ├── uploads/            soubory přetažené do okna
    ├── stickers/           PNG nálepek pro export
    ├── exports/            hotová videa
    └── tmp/                pracovní soubory exportu
```

---

## 5. Backend (Python)

### 5.1 Moduly

| Modul | Odpovědnost | Hlavní funkce |
|---|---|---|
| `run.py` | Spustí server a otevře okno. V okně nabídne nativní dialog pro výběr souborů. | `main()`, `WindowApi.pick_files()` |
| `server.py` | Přijímá požadavky z rozhraní a posílá soubory. Nic sám nepočítá, jen předává práci dál. | `Handler.do_GET/PUT/POST`, `start()` |
| `media.py` | Knihovna médií. Pamatuje si každý importovaný soubor a připraví k němu podklady. | `Library.import_path()`, `_prepare()`, `file_for()` |
| `ffmpeg_tools.py` | Jediné místo, které ví, jak spouštět FFmpeg. | `probe()`, `pick_encoder()`, `detect_voice()`, `run_with_progress()` |
| `export.py` | Z projektu (JSON) sestaví jeden příkaz FFmpeg a spustí ho. | `build_command()`, `start_export()` |
| `transcribe.py` | Pustí whisper.cpp a z výsledku udělá titulky. | `start_transcription()`, `available()` |
| `jobs.py` | Fronta úloh na pozadí s průběhem v procentech. | `submit()`, `get()`, `active()` |
| `paths.py` | Cesty ke složkám. | `ensure_dirs()` |

### 5.2 API mezi rozhraním a backendem

Rozhraní mluví s Pythonem přes jednoduché HTTP API. Data jsou v JSON.

| Metoda | Adresa | Co dělá |
|---|---|---|
| `GET` | `/api/state` | Při startu vrátí všechno najednou: projekt, média, běžící úlohy, zvuky, hudbu a dostupné funkce (je FFmpeg? je whisper?). |
| `GET` | `/api/media` | Aktuální stav knihovny (průběh přípravy médií). |
| `GET` | `/api/jobs/<id>` | Stav jedné úlohy na pozadí (průběh, chyba, výsledek). |
| `PUT` | `/api/project` | Uloží projekt do `workspace/project.json`. |
| `POST` | `/api/upload?name=…` | Nahraje soubor přetažený do okna. |
| `POST` | `/api/import-paths` | Importuje soubory podle cesty na disku (z nativního dialogu). |
| `POST` | `/api/import-sfx`, `/api/import-music` | Přidá vestavěný zvuk nebo hudbu do knihovny. |
| `POST` | `/api/sticker-image?key=…` | Uloží PNG nálepky vykreslené rozhraním. |
| `POST` | `/api/transcribe` | Spustí přepis řeči jednoho videa. |
| `POST` | `/api/export` | Spustí export. Pošle se projekt, kvalita a podklady (ztišení hudby, filtry, PNG textů). |
| `POST` | `/api/reveal` | Ukáže hotové video ve Finderu nebo Průzkumníkovi. |
| `GET` | `/files/<id>/original\|proxy\|thumb\|wave` | Soubory médií, s podporou `Range`. |
| `GET` | `/sfx/<soubor>`, `/exports/<soubor>` | Vestavěné zvuky a hotová videa. |
| `GET` | ostatní | Statické soubory rozhraní ze složky `ui/`. |

> **Proč `Range`?** Prohlížeč si u videa říká jen o kousek souboru („pošli mi bajty
> 5 000 000 až 6 000 000“). Díky tomu jde v náhledu okamžitě skočit kamkoli,
> aniž by se stahovalo celé video.

### 5.3 Úlohy na pozadí (`jobs.py`)

Některé věci trvají dlouho: příprava proxy, přepis řeči, export. Kdyby běžely přímo
v požadavku, rozhraní by zamrzlo. Proto jdou do **fronty úloh**:

```
rozhraní                        server                         fronta (1 vlákno)
   │  POST /api/export  ─────────►  jobs.submit(...)  ──────────►  [ export ]
   │  ◄──────── { id, status: "queued" }                          [ proxy  ]  čeká
   │                                                                   │
   │  GET /api/jobs/<id>  (každých 0,4 s)                               │ běží FFmpeg,
   │  ◄──────── { status: "running", progress: 0.42 }  ◄────────────── │ hlásí průběh
   │  …                                                                 ▼
   │  ◄──────── { status: "done", result: { file: "Moje video.mp4" } }
```

- Fronta má **jen jedno pracovní vlákno**. Na slabém PC tak běží vždy jen jedna těžká
  úloha a počítač zůstane použitelný.
- Každá úloha má stav `queued → running → done / error` a průběh 0–1.
- Chyby se převádějí na srozumitelné české hlášky. Technický výpis z FFmpegu se schová
  do `detail` (pro ladění).

### 5.4 Životní cyklus média (`media.py`)

Každý importovaný soubor projde těmito stavy:

```
   import                 ve frontě                 příprava                    hotovo
 ──────────►  queued  ──────────────►  processing  ──────────────►  ready
                                           │
                                           ├── thumb.jpg   náhledový obrázek
                                           ├── wave.png    vlnka zvuku pro časovou osu
                                           ├── voice       úseky, kde se mluví
                                           └── proxy.mp4   480p kopie pro plynulý náhled
                                           │
                                           └──(chyba)──►  error

 soubor zmizel z disku (odpojená flashka) ──► missing ──(soubor je zpátky)──► znovu queued
```

- **`probe()`** zjistí typ (video, fotka, zvuk), délku, rozlišení a jestli má zvuk.
  Počítá i s otočením videa z mobilu (na výšku natočené video se tváří jako na šířku
  s příznakem „otoč o 90°“).
- **Detekce řeči** (`detect_voice`) nechá ze zvuku jen pásmo lidského hlasu
  (150–3800 Hz) a filtr `silencedetect` najde ticho. Řeč je všechno ostatní.
  Na tom pak staví ztišení hudby, „Odstranit ticho“ i časování titulků.
- Knihovna se ukládá do `workspace/library.json`. Po restartu programu se nedokončená
  příprava sama spustí znovu.

### 5.5 Přepis řeči (`transcribe.py`)

1. FFmpeg vytáhne ze videa zvuk (16 kHz mono WAV).
2. `whisper-cli` ho přepíše a vrátí JSON s časem **každého slova** (metoda DTW).
3. Python vyhodí nesmysly (`[Hudba]`, „Titulky vytvořil…“ apod.).
4. Slova se poskládají do krátkých titulků. Ty naskočí se začátkem věty a zmizí chvíli
   po jejím konci.
5. Výsledek se uloží k médiu, takže druhý přepis stejného videa je okamžitý.

---

## 6. Frontend (JavaScript)

### 6.1 Moduly podle vrstev

Rozhraní je rozdělené do 18 modulů. Spodní vrstvy nevědí nic o horních.

```
┌─ VSTUP ───────────────────────────────────────────────────────────────────────┐
│  app.js         start, úvodní volba režimu, hlavička, klávesové zkratky       │
└───────────────────────────────────────────────────────────────────────────────┘
┌─ OBRAZOVKY ───────────────────────────────────────────────────────────────────┐
│  guide.js       průvodce „Krok za krokem“ (8 kroků)                           │
│  timeline.js    časová osa: kreslení, přesouvání, ořezávání, přetahování     │
│  player.js      náhled: přehrávání osy, přechody, efekty, nálepky, texty      │
│  panels.js      levý panel: Média, Text, Zvuky, Přechody, Efekty, Nálepky     │
│  inspector.js   pravý panel: vlastnosti vybraného klipu                       │
│  exporter.js    okno „Uložit video“                                           │
└───────────────────────────────────────────────────────────────────────────────┘
┌─ CHYTRÉ FUNKCE ───────────────────────────────────────────────────────────────┐
│  magic.js       zoomy a hudba do pozadí pro průvodce                          │
│  silence.js     Odstranit ticho                                               │
│  actions.js     akce uživatele: přidat, rozdělit, smazat, import, titulky    │
└───────────────────────────────────────────────────────────────────────────────┘
┌─ OBSAH (čistá logika, bez kreslení) ──────────────────────────────────────────┐
│  effects.js     efekty kamery: vzorce zoomu a posunu                          │
│  looks.js       filtry obrazu jako barevná matice                             │
│  ducking.js     úseky řeči → obálka hlasitosti hudby                          │
│  stickers.js    emoji → PNG, animace nálepek                                  │
│  textimg.js     texty a titulky → PNG pro export                              │
└───────────────────────────────────────────────────────────────────────────────┘
┌─ ZÁKLAD ──────────────────────────────────────────────────────────────────────┐
│  store.js       stav projektu, události, Zpět/Znovu, automatické ukládání     │
│  api.js         volání backendu, čekání na úlohy                              │
│  util.js        formát času, české tvary slov, toasty, modální okna, konfety │
└───────────────────────────────────────────────────────────────────────────────┘
```

### 6.2 Stav a události (`store.js`)

Celý program má **jeden centrální stav** `S`:

```js
S = {
  project,     // projekt (JSON, viz kapitola 7)
  media,       // Map: id → informace o médiu z backendu
  selected,    // id vybraného klipu
  time,        // pozice přehrávací hlavy v sekundách
  playing,     // přehrává se?
  guided,      // jsme v průvodci?
  zoom,        // přiblížení časové osy (pixelů na sekundu)
}
```

Moduly spolu nemluví napřímo, ale přes **události** (jednoduchý vzor publish/subscribe):

```
   uživatel přetáhne klip
           │
           ▼
   commit(p => { …změna… })        ← každá změna projektu jde přes commit()
           │
           ├─► uloží snímek pro Zpět
           ├─► normalize()          dopočítá pozice na magnetické stopě
           └─► emit('project')  ──┬──► timeline.js  překreslí osu
                                  ├──► player.js    obnoví náhled
                                  ├──► inspector.js obnoví vlastnosti
                                  ├──► guide.js     obnoví krok průvodce
                                  └──► save()       za 0,7 s uloží na disk
```

Výhoda: když přibude nová část rozhraní, stačí ji přihlásit k události `project`.
Ostatní moduly se měnit nemusí.

**Zpět/Znovu:** před každou změnou se uloží kopie projektu (JSON řetězec) do zásobníku
`past`. Rychlé změny za sebou (psaní textu, tažení posuvníku) se slijí do jednoho kroku.
Vrácení je pak jen `JSON.parse`, takže se mezi kroky nic nesdílí odkazem.

**Automatické ukládání:** 0,7 s po poslední změně se projekt pošle na `PUT /api/project`.
Když se okno zavře dřív, uloží se hned.

### 6.3 Dva režimy

```
               ┌──────────────────────┐
               │   Jak chceš stříhat? │   úvodní obrazovka (app.js)
               └─────┬──────────┬─────┘
                     │          │
       Krok za krokem│          │Plný editor
                     ▼          ▼
   ┌─────────────────────┐   ┌──────────────────────────────────┐
   │ PRŮVODCE (guide.js)  │   │ PLNÝ EDITOR                       │
   │ 1 Materiál           │   │ levý panel · náhled · vlastnosti  │
   │ 2 Pořadí             │   │ časová osa se všemi 5 stopami     │
   │ 3 Stříhání   ▤ osa   │   │                                   │
   │ 4 Přechody           │   │                                   │
   │ 5 Titulky            │──►│  (kdykoliv tlačítkem „Plný editor“)│
   │ 6 Efekty     ▤ osa   │   │                                   │
   │ 7 Hudba      ▤ osa   │   │                                   │
   │ 8 Hotovo             │   │                                   │
   └─────────────────────┘   └──────────────────────────────────┘
```

Oba režimy pracují **se stejným projektem a stejnými moduly**. Průvodce jen schová
části rozhraní (třída `.app.guided`) a ukáže zjednodušenou časovou osu jen s tím,
co je v daném kroku potřeba. Které stopy jsou vidět, řídí atribut `data-gtracks`.
Mezi režimy se tak dá kdykoli přejít a nic se neztratí.

### 6.4 Náhled (`player.js`)

Náhled nepřehrává jedno video, ale **skládá časovou osu za běhu**:

- Má **dvě vrstvy** (každá s `<video>` a `<img>`). Sudé klipy hrají ve vrstvě 0, liché
  ve vrstvě 1. Při přechodu tak hrají oba klipy současně a další klip se načte předem.
- Hodiny řídí `requestAnimationFrame` a čas prohlížeče. Videa se jen **dorovnávají**,
  když se rozjedou. Je to spolehlivé i na slabém PC, kde video občas zaškobrtne.
- Hudba a zvuky hrají v `<audio>` prvcích. Hlasitost hudby se řídí obálkou z `ducking.js`.
- Efekty kamery se dělají přes CSS `transform: scale()` na obalu obou vrstev.
- Nálepky a texty jsou HTML prvky nad videem, animované jen přes `transform` a `opacity`.

---

## 7. Datový model: projekt jako JSON

Celý projekt je jeden obyčejný JSON objekt. Stejný objekt se ukládá na disk, drží
v paměti, vrací přes Zpět/Znovu i posílá na export.

```jsonc
{
  "version": 1,
  "name": "Moje video",
  "format": "portrait",              // landscape 16:9 · portrait 9:16 · square 1:1
  "textStyle": "tiktok",             // vzhled titulků: classic · tiktok · title
  "ducking": { "enabled": true, "amount": 0.25 },
  "tracks": {
    "video": [                       // MAGNETICKÁ stopa – klipy jdou za sebou bez mezer
      { "id": "a1", "mediaId": "3f9c…", "start": 0, "in": 2.0, "out": 7.5,
        "speed": 1, "volume": 1 },
      { "id": "a2", "mediaId": "81b2…", "start": 5.0, "in": 0, "out": 4,
        "transition": { "type": "fade", "duration": 0.5 } }
    ],
    "effect":  [ { "id": "e1", "start": 1, "in": 0, "out": 2,
                   "effect": "push", "amount": 0.25, "x": 0.5, "y": 0.4 } ],
    "text":    [ { "id": "t1", "start": 0.4, "in": 0, "out": 2.1,
                   "text": "Ahoj!", "style": "tiktok", "anim": "pop" } ],
    "sticker": [ { "id": "s1", "start": 3, "in": 0, "out": 2,
                   "sticker": "🔥", "x": 0.8, "y": 0.2, "size": 0.2 } ],
    "audio":   [ { "id": "m1", "mediaId": "c0de…", "start": 0, "in": 0, "out": 16 } ]
  }
}
```

**Klíčové pojmy:**

| Pojem | Význam |
|---|---|
| `start` | Kde klip začíná na časové ose (v sekundách). |
| `in`, `out` | Jaký kus zdrojového souboru se použije. Ořez klipu jen mění tato čísla, soubor zůstává celý. |
| `speed` | Rychlost. Na ose zabere klip `(out − in) / speed`. |
| **magnetická stopa** | U stopy `video` se `start` nezadává ručně, dopočítá ho `normalize()`. Klipy na sebe navazují jako v iMovie. Tlačítkem **Magnet** jde vypnout (`magnet: false` v projektu): klipy pak leží volně, nesmí se jen překrývat, mezery export vyplní černou a tichem. Průvodce má magnet vždy zapnutý. |
| `transition` | Přechod **z předchozího klipu do tohoto**. Klipy se o jeho délku překrývají. |
| `mediaId` | Odkaz do knihovny médií. Projekt neobsahuje cesty k souborům, jen tyto odkazy. |

Pět stop jde od spodu nahoru: **video → efekty → text → nálepky → zvuk**.
Efekty platí pro to, co je ve videu pod nimi. Text a nálepky se kreslí přes video.

---

## 8. Hlavní toky dat

### 8.1 Import videa

```
uživatel přetáhne soubor do okna
  │
  ▼  api.upload()  (XHR kvůli průběhu nahrávání)
POST /api/upload  ──►  uloží do workspace/uploads/  ──►  Library.import_path()
                                                          │  probe()  (typ, délka, rozměry)
                                                          │  záznam do library.json
                                                          └► jobs: _prepare()  (náhled, vlnka, řeč, proxy)
  ◄── { id, status: "queued", … }
  │
  ▼  pollMedia()  se ptá na /api/media, dokud není vše „ready“
osa je prázdná?  ──►  ano: appendClips() rovnou dá videa na osu a nastaví formát
                       (na výšku / na šířku / čtverec) podle prvního videa
```

V okně programu (pywebview) jde vybrat soubory i nativním dialogem. Pak se nic
nenahrává, jen se pošle cesta (`/api/import-paths`) a soubor zůstane, kde je.

### 8.2 Úprava a uložení

```
akce uživatele ─► commit() ─► normalize() ─► emit('project') ─► překreslení
                                                     └─► za 0,7 s PUT /api/project ─► project.json
```

### 8.3 Automatické titulky

```
actions.generateSubtitles()
  ─► POST /api/transcribe  ─► jobs: whisper.cpp ─► titulky ve zdrojovém čase videa
  ─► čekání na úlohu (waitForJob)
  ─► rozhraní je přepočítá na čas osy podle ořezu a rychlosti klipů
  ─► commit(): nové klipy na stopě „text“
```

### 8.4 Export

```
exporter.js
  │  1. textImages()       každý text/titulek ─► PNG (canvas)
  │  2. uploadStickers()   každá nálepka ─► PNG ─► POST /api/sticker-image
  │  3. duckingForExport() obálka ztišení hudby
  │  4. looksForExport()   barevné matice filtrů
  ▼
POST /api/export { project, quality, duck, looks, texts }
  ─► jobs: export.build_command() ─► jeden příkaz FFmpeg ─► workspace/exports/Moje video.mp4
  ◄─ průběh v % ─► na konci konfety 🎉 a tlačítko „Ukázat soubor“
```

---

## 9. Jak vzniká výsledné video (export)

`export.py` převede celý projekt na **jeden příkaz FFmpeg** s takzvaným *filtergraphem*.
To je síť filtrů, kterými obraz a zvuk postupně protékají:

```
  vstupy (originály v plné kvalitě)
     │
     ▼
① VIDEA A FOTKY  každý klip: ořez in/out → zmenšit do formátu → filtr obrazu
     │            → černé okraje → rychlost → 30 fps
     ▼
   spojení za sebou: concat, nebo xfade tam, kde je přechod
     │
     ▼
② EFEKTY KAMERY  scale + crop s výrazem podle času (zoom, push, posun, otřes)
     │
     ▼
③ ZVUK           zvuk videí + hudba a efekty (adelay) + ztišení pod řečí → amix
     │
     ▼
④ NÁLEPKY        PNG emoji → otočit / zvětšit / posunout v čase → overlay
     │
     ▼
⑤ TEXTY          PNG z textimg.js → animace nástupu (fade, pop, slide, psaní) → overlay
     │
     ▼
  kodér H.264 (hardwarový, pokud jde) ─► MP4
```

Pár technických detailů:

- **Chybějící soubor** export zastaví s jasnou hláškou. Kdyby se klip jen přeskočil,
  všechno za ním by se posunulo a titulky by neseděly.
- **Dlouhý filtergraph** se zapíše do souboru (`-/filter_complex`), protože Windows má
  limit délky příkazu asi 32 000 znaků.
- **Hardwarový kodér** (Intel Quick Sync, AMD, NVIDIA, Apple VideoToolbox) si program
  vyzkouší už při startu. Když export s ním selže, zkusí to automaticky znovu na procesoru.
- **Dva exporty po sobě** se nepřepíšou: každý dostane vlastní jméno a pracovní složku.

---

## 10. Náhled = export

Náhled běží v prohlížeči, export ve FFmpegu. Jsou to dva úplně jiné světy, a přesto
musí výsledek vypadat stejně. Proto jsou důležité vzorce napsané **dvakrát a stejně**
a u každé dvojice je v kódu poznámka, kde je ta druhá:

| Funkce | Náhled (JavaScript) | Export (Python / FFmpeg) |
|---|---|---|
| Efekty kamery | `effects.js` → `effectState()`, CSS `scale` | `export.py` → `effect_expr()`, `scale` + `crop` |
| Přechody | `player.js`, dvě vrstvy přes sebe | `xfade` |
| Filtry obrazu | `looks.js` → CSS/SVG barevná matice | `colorchannelmixer` se stejnou maticí |
| Ztišení hudby | `ducking.js` → hlasitost `<audio>` | `volume` s výrazem v čase |
| Texty a titulky | HTML `.tx` ve `style.css` | **stejné** PNG vykreslené v `textimg.js` |
| Nálepky | `stickers.js` → PNG v `<img>` | **stejné** PNG přes `overlay` |
| Velikost výstupu | `textimg.js` → `exportSize()` | `export.py` → `resolution()` |

U textů a nálepek se nic nepřepočítává: rozhraní vykreslí PNG a FFmpeg ho jen přiloží.
Výsledek je tak pixel po pixelu stejný a funguje i barevné emoji, které FFmpeg sám kreslit neumí.

---

## 11. Výkon na slabém počítači

| Opatření | Kde | Efekt |
|---|---|---|
| **Proxy 480p** | `media.py` | Náhled přehrává malou kopii (30 fps, klíčový snímek každých 15 snímků, takže přeskakování je rychlé). Export bere originál. |
| **Jedna těžká úloha naráz** | `jobs.py` | Počítač se nezahltí, rozhraní zůstává svižné. |
| **Hardwarové kódování** | `ffmpeg_tools.pick_encoder()` | Export je na Intel grafice několikrát rychlejší. |
| **Filtry až po zmenšení** | `export.py` | Méně pixelů, rychlejší výpočet. |
| **Animace jen `transform` a `opacity`** | `style.css` | Zvládne je i integrovaná grafika. Žádné rozmazávání pozadí. |
| **Úsporný režim 🍃** | rozhraní | Vypne animované pozadí a efekty. |
| **Náhled řízený hodinami** | `player.js` | Když video zaškobrtne, náhled pokračuje a video se jen dorovná. |
| **Bez frameworku a bez build kroku** | `ui/js/` | Malé soubory, rychlý start, žádné závislosti. |
| **Přepis jen na CPU** | `transcribe.py` | Nepotřebuje grafickou kartu ani internet. |

---

## 12. Bezpečnost

- Server poslouchá **jen na `127.0.0.1`**, z jiného počítače se na něj nikdo nedostane.
- Každý požadavek musí mít hlavičku `Host` `127.0.0.1` nebo `localhost`. To chrání proti
  útoku přes podvržené DNS jméno (*DNS rebinding*).
- Požadavek z cizí webové stránky (hlavička `Origin` jiná než Klipko) server odmítne
  chybou 403. Cizí stránka otevřená ve stejném prohlížeči tak nemůže nic importovat
  ani přečíst.
- Statické soubory se posílají jen ze složky `ui/`. Cesta typu `../../` neprojde.
- Jména nahraných souborů se očistí od nebezpečných znaků. Nálepky mají omezený název
  i velikost (max 2 MB).

---

## 13. Kde jsou uložená data

| Soubor / složka | Obsah | Kdo ho píše |
|---|---|---|
| `workspace/project.json` | aktuální projekt | `store.js` přes `PUT /api/project` |
| `workspace/library.json` | importovaná média: cesta, rozměry, úseky řeči, přepis | `media.py` |
| `workspace/media/<id>/` | `proxy.mp4`, `thumb.jpg`, `wave.png` | `media.py` (FFmpeg) |
| `workspace/uploads/` | soubory přetažené do okna | `server.py` |
| `workspace/stickers/` | PNG nálepek | `server.py` |
| `workspace/exports/` | hotová videa | `export.py` |
| `localStorage` prohlížeče | rozpracovaný krok průvodce, úsporný režim | rozhraní |

Celou složku `workspace/` jde kdykoliv smazat. Program ji při dalším startu vytvoří
znovu (prázdnou). Originální videa uživatele se nikdy nemění.

---

## 14. Jak přidat novou funkci

Architektura je navržená tak, aby se nové věci přidávaly na předvídatelná místa.
Příklad: **nový efekt kamery** (třeba „rotace“):

1. `ui/js/effects.js`: přidat položku do `EFFECTS` (emoji, název, výchozí síla, délka)
   a větev do `effectState()`, jak vypadá v čase `u`.
2. `klipko/export.py`: přidat stejný vzorec do `effect_expr()` a výchozí sílu do `EFFECT_AMOUNT`.
3. `ui/css/style.css`: animace náhledu karty v panelu (`.fx-demo`).

Panel, časová osa, inspektor, průvodce i ukládání si nový efekt převezmou samy,
protože všechny čtou ze seznamu `EFFECTS`.

Obecné pravidlo, kam co patří:

| Chci… | Kam sáhnout |
|---|---|
| novou akci nad projektem | `actions.js`, vždy přes `commit()` |
| nový typ klipu nebo stopu | `store.js` (`TRACKS`, `normalize`), `timeline.js`, `player.js`, `export.py` |
| novou těžkou operaci | nová úloha přes `jobs.submit()` + adresa v `server.py` |
| nový krok průvodce | pole `STEPS` v `guide.js` |
| novou volbu ve vlastnostech | `inspector.js` |
