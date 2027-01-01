# EchoRecall

A self-hosted studio that turns text into spoken audio and keeps the results as a tagged, browsable library.

## Language

### Producing audio

**Generate** _(Magyar UI: Generálás; menu label: Létrehozás)_:
The act of turning the text of a **Queue item** into a **Recording** through the **Gateway**.
_Avoid_: Create, synthesize, render

**Queue** _(Magyar UI: Sor)_:
The ordered list of **Queue items** waiting to be **generated** in one run.
_Avoid_: Batch, job list

**Queue item** _(Magyar UI: Tétel)_:
One entry in the **Queue**: text plus voice settings and **Tags**, not yet a **Recording**.
_Avoid_: Recording, clip, row

**Composer** _(Magyar UI: no name of its own)_:
The place on Generate where the text, voice settings and **Tags** of one **Queue item** are written or edited.
_Avoid_: Editor, form, script box; the `composer` tag (Zeneszerző) is unrelated

**Preview** _(Magyar UI: Előhallgatás)_:
The audio of the **Composer**'s text, made through the **Gateway** to be heard before the text is **generated**; it is not a **Recording**, but a **Queue item** can carry it and become one from it. It is kept until a limit or the "delete after generating" switch set by the user removes it, while a **Recording** stays in the **Library**.
_Avoid_: Sample, draft, demo

**Restore** _(Magyar UI: Visszaállítás)_:
Putting an earlier **Preview**'s text, voice settings and audio back into the **Composer**; its **Tags** stay as they are.
_Avoid_: Load, reuse, undo

**Gateway** _(Magyar UI: Átjáró)_:
The OpenAI-compatible text-to-speech endpoint that every **Generate** request goes through.
_Avoid_: Provider, proxy, backend

**Model** _(Magyar UI: Modell)_:
A speech engine offered by the **Gateway** that turns text into audio.
_Avoid_: Engine, provider

**Voice** _(Magyar UI: Hang)_:
A narrator that a **Model** can speak as; a **Voice** always belongs to a **Model**.
_Avoid_: Speaker, profile

**Tempo** _(Magyar UI: Tempó)_:
How fast the voice speaks, as a multiplier of its normal pace (1×).
_Avoid_: Speed, rate, pace

**Markup** _(Magyar UI: Szövegjelölő)_:
An instruction in square brackets inside the text, such as `[pause 1s]` or `[slow]…[/slow]`, that shapes how the text is spoken and is never spoken itself.
_Avoid_: Tag, SSML, control code

**Reaction** _(Magyar UI: Reakció)_:
A non-verbal sound written in square brackets inside the text, such as `[laughter]` or `[sigh]`, that the voice performs; only some models can.
_Avoid_: Tag, emotion, sound effect

### Keeping audio

**Recording** _(Magyar UI: Felvétel)_:
One generated audio file in the **Library**, carrying its **Tags** and **Source text**.
_Avoid_: Generation (as a noun), clip, track, file

**Source text** _(Magyar UI: Forrásszöveg)_:
The exact text a **Recording** was **generated** from; it never changes afterwards.
_Avoid_: Transcript, script, notes

**Library** _(Magyar UI: Könyvtár)_:
The permanent collection of all **Recordings**.
_Avoid_: Archive, history

**Tags** _(Magyar UI: Címkék)_:
The metadata written into a **Recording** (title, artist, album, genre, date, languages, comment and custom fields).
_Avoid_: Metadata, labels, ID3 fields

**Re-read** _(Magyar UI: Tagek újrabeolvasása)_:
Updating a **Recording**'s **Tags** in EchoRecall from the tags carried by its file. The file is never written during a Re-read.
_Avoid_: Rescan, sync, synchronize, drift check

**Defaults** _(Magyar UI: Alapértékek)_:
The voice settings and **Tags** pre-filled into every new **Queue item**.
_Avoid_: Presets, templates
