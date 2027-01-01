# Changelog

All notable changes to EchoRecall are documented here.

## v2.6.0 — January 1, 2027

Earlier Previews are no longer out of reach: play them again, make another take of
the same text, and put the one you liked best back into the Composer.

### ✨ New Features

- **Earlier Previews**: A new button next to the Preview button opens the list of
  the Previews made for the current text or Queue item. Under All you find every
  stored Preview, also those made with v2.5.0. Playing them is free. After you
  reload the page, the Previews of a text not yet in the Queue are only under All.
- **New take**: This button at the bottom of the list makes another Preview of the
  same text and settings, so you can compare several. Each take is a new, paid
  request to the Gateway. The newest one is used unless you restore another.
- **Restore a Preview**: Restore puts an earlier Preview's text, voice settings and
  audio back into the Composer without paying again. The Tags stay as they are. If
  the text now in the Composer would be lost, EchoRecall asks first. For a text not
  yet in the Queue, the restored voice settings also stay for the next text.

Previews that were deleted, by your limits in Settings or after generating, are not
in the list and cannot be restored.

### ⚠️ Changes

- **Warning for a Voice the Model does not offer**: It is now also shown for a text
  not yet in the Queue. Until now only a Queue item being edited had it.

### 🐛 Fixes

- **A Preview finished after saving is kept**: If you saved a Queue item while its
  Preview was being made, then closed it or went on writing, the finished audio was
  lost although it was paid for. The saved item now gets it.

## v2.5.0 — December 31, 2026

Previews are now kept on the server, so a saved Queue gets its audio back when you
load it. Settings lets you limit how much is kept.

### ✨ New Features

- **A loaded Queue keeps its audio**: Save the Queue, and after loading the file the
  items you made a Preview of can be played again and count as $0.00. Generating
  them uses the audio you heard, without paying for it twice. If some of that audio
  is no longer available, a message says for how many items; those are generated as
  usual. The audio itself is not in the file, so this works only with the
  EchoRecall server that made it, and only for Queues saved from this version on.
- **Limit the stored Previews**: The new Previews section in Settings shows how many
  Previews are stored and how much space they take. You can limit them by age in
  days and by size in MB, where 0 means never delete. If a new limit would delete
  Previews, EchoRecall asks first; after that it deletes without asking.
- **Delete Previews after generating**: With this switch in the same section, a run
  deletes the Previews of the items it made a Recording of. It is off by default.
  A Queue file saved earlier then loads those items without audio.

### ⚠️ Changes

- **Previews take up disk space**: Every Preview is stored in the `previews/` folder
  of the data folder, and nothing is deleted until you set a limit or turn on the
  switch. Until now Previews were never stored. Recordings are not affected by
  either setting.
- **Adding a text waits for its Preview**: While the Preview of a text is being made,
  that text cannot be added to the Queue. Until now it was added without the audio
  and paid for twice.

## v2.4.0 — December 30, 2026

Longer Queues are easier to work with: move items with arrows, correct them one
after the other, and choose what a batch import adds. The sidebar can be
collapsed to make room for the page.

### ✨ New Features

- **Reorder the Queue with arrows**: Every Queue item has ↑ and ↓ arrows and a
  dotted handle to drag it by. While you drag, a dashed slot shows where the item
  will go. Alt+↑ and Alt+↓ (⌥ on a Mac) still work.
- **Step between items while editing**: Arrows above the Composer's text load the
  previous or the next Queue item, so you can correct several in a row. The
  header shows the position in the Queue and whether your changes are saved.
- **Choose the items of a batch import**: Every valid item in the import preview
  has a checkbox, and only the selected ones are added to the Queue. All are
  selected at first, so importing the whole file works as before.
- **Long texts in the Queue scroll**: A text of more than 6 lines gets a box that
  scrolls and that you can resize by its corner, so one long item no longer fills
  the Queue.
- **Collapsible sidebar**: The button in the bottom left corner reduces the
  sidebar to icons, and the page gets the space. The browser remembers your
  choice. In a window narrower than 1024 px the sidebar shows only icons, as
  before, and has no button.

### ⚠️ Changes

- **Save keeps the Queue item open**: Until now it ended the editing. Press Close
  when you are done. Save is available only when there is something to save.

## v2.3.0 — December 28, 2026

You can now hear a text before it is generated, change items that are already in
the Queue, and switch between Generate and the Library without losing your work.

### ✨ New Features

- **Preview**: The round button in the Voice bar reads the Composer's text aloud
  with the settings shown, without saving anything. Playing it again is free. If
  you add the text to the Queue with the same settings, the audio you heard
  becomes the Recording and is not paid for twice. Such an item is marked with
  headphones and counts as $0.00 in the cost estimates.
- **Edit a Queue item**: Click an item in the Queue, or press Enter on its text,
  to load it into the Composer. Change its text, voice settings or Tags, then save
  it, or add it as a new item. The text you had not added yet comes back
  afterwards.
- **Pages keep their state**: Generate keeps the Queue, the text and the Tags while
  you are on another page, and the Library keeps the search, the filters, the
  selection, the open Recording and unsaved Tags. Reloading the browser still
  starts clean.
- **Runs you can leave**: A Generate run goes on while you are on another page. The
  sidebar shows its progress, and a message tells you when it ends.
- **Filter by any genre or language**: The Genre and Language filters offer the
  values of the whole Library, not only of the pages you have seen.

### 🐛 Fixes

- **No audio lost to a shared file name**: Two Recordings saved or renamed to the
  same name at the same time each get a file of their own. A new Recording also no
  longer takes the file name of one whose file is missing; until now, deleting
  that one deleted the new audio too.
- **Overlapping edits**: Two edits of the same Recording at the same time, for
  example in two browser tabs, no longer lose one of them or refuse each other.
- **Cleared comments stay cleared**: A comment cleared in EchoRecall no longer
  comes back on a Re-read after a tool such as ffmpeg has rewritten the FLAC or
  Opus file. If the tool left a different description in the file, that can still
  come in as the comment once; clear it again.
- **Track and disc totals in MP3**: A custom field such as `TotalTracks` is written
  as part of the track number (`2/5`), and a Re-read no longer changes the track
  because of it. Deleting the field removes the total from the file. A track `0/5`
  that an earlier Re-read added stays until you clear it.
- **Track number of a failed item**: A failed Queue item keeps its track number
  when you change a Tag before retrying it.

### ⚠️ Changes

- **The round button no longer opens openai.fm**: It makes a Preview instead, which
  sends a request to the Gateway and can cost money.
- **MP3 totals that do not fit are left out**: An MP3 has room for one total, and
  only next to a track or disc number. Any other total stays in the Library but
  not in the file, and EchoRecall does not show a message about it.
- **Filtering through the API**: `GET /api/generations` now matches `genre` and
  `language` exactly; spaces around the value are no longer removed.

## v2.2.0 — December 24, 2026

The Library now follows Tags you edit in the audio files with another tool, and
EchoRecall no longer overwrites such edits without telling you.

### ✨ New Features

- **Re-read at startup**: Each time EchoRecall is loaded, it checks the Library's
  files and brings in the Tags that were changed outside it, without a message.
  The files themselves are not changed. You can turn this off in Settings,
  Library, with "Re-read tags at startup"; it is on by default.
- **Re-read selected Recordings**: Select Recordings in the Library and press
  "Re-read tags". A list shows for each one whether it was updated, had no
  change, or could not be read. You can stop the run, and retry what was
  unreadable or not read.
- **Re-read in the background**: Close the dialog during a run and it goes on,
  also when you leave the Library. The "Re-read tags" button shows the progress
  and opens the dialog again.
- **Custom fields and URLs too**: A Re-read also brings in custom fields changed,
  added or removed with another tool, and in MP3 and WAV custom URLs. Rating and
  Source text are never changed.

### 🐛 Fixes

- **Fields stored under the same name**: Some fields share one name in the file,
  such as the album artist and a custom field called `Album Artist`, or `UPC` and
  `EAN`. All their values are now written to the file; until now only one was. A
  Recording saved earlier is corrected the next time you edit its Tags. Some
  players show only the first value.

### ⚠️ Changes

- **The file wins**: A Re-read replaces the Tags in the Library with those in the
  file, and this cannot be undone. A Tag missing from the file is cleared.
- **Cleared Tags may come back once**: Tags you cleared in EchoRecall before
  v2.1.1 may still be in the file, and the first Re-read brings them back. You can
  clear them again.
- **Saving Tags can be refused**: If the file or the saved Tags changed in the
  meantime, nothing is saved and your edits are kept. Press "Re-read tags", then
  save again. This also happens when the same Tag was changed in another browser
  tab, although the message speaks of a change outside EchoRecall. Bulk tagging
  skips files that changed and says how many.
- **Existing Recordings need one Re-read**: Until a Recording made before this
  version has been Re-read, its Tags cannot be edited. The first startup does this
  by itself; if you turn the switch off, use "Re-read tags". Restoring or copying
  the audio files can make a Re-read necessary again.
- **Editing Tags through the API**: `PATCH /api/generations/:id` now changes only
  the Tags you send. Send `null` to clear one; until now a Tag left out was
  cleared.

## v2.1.1 — December 23, 2026

The Tags in the audio file now follow what you enter in EchoRecall: cleared Tags
are removed, and custom fields with accented names are kept.

### 🐛 Fixes

- **Cleared Tags leave the file too**: Clearing a Tag in the Library removes it
  from the MP3, WAV, FLAC or Opus file. Until now it disappeared only from the
  Library, and other players still showed it. Tags added with another tool are
  kept. A Tag you cleared before this version stays in the file.
- **Custom fields with accented names**: A field such as `Vendég` is written to
  MP3 and WAV files under its own name. Until now the name was garbled there, and
  the field was missing from FLAC and Opus files. A Recording saved earlier is
  corrected the next time you edit its Tags.
- **Track totals are kept**: A track such as `2/5` is written to the file in full,
  not only as `2`.

### ⚠️ Changes

- **Field names without accents in FLAC and Opus**: These formats only allow plain
  English letters, digits and common signs in field names, so `Vendég` is stored
  there as `VENDEG`. A custom text field whose name cannot be written this way,
  such as `Гость`, is left out of the file, and EchoRecall does not show a message
  about it. The Library keeps the original name and value.

## v2.1.0 — December 21, 2026

EchoRecall now says why there is no Model to choose in Settings, and no longer
imports a batch while nothing can be generated.

### ✨ New Features

- **Settings says why no Model is offered**: When the Model menu in Settings,
  Defaults has no Models to choose from, a line below it names the reason: no
  address, no API key, a refused key, a Gateway that cannot be reached, or no
  speech Model. The menu is refreshed when you change the address or the key, or
  retest the connection.

### ⚠️ Changes

- **Import waits until you can generate**: Without an address, an API key or a
  speech Model, Import is disabled, like adding to the Queue. Until now such an
  import could add Queue items without a Model, or reject the items of a correct
  file. With an unreachable Gateway, Import still works as long as a Model is
  selected. A saved Queue file can always be loaded.

## v2.0.0 — December 21, 2026

EchoRecall now talks only to the Gateway you give it, and offers only the Models
that Gateway has.

### 💥 Breaking Changes

- **The Gateway address is required**: Without an address nothing is sent
  anywhere. Until now EchoRecall silently used the public OpenAI API. If you use
  OpenAI without an address, enter one in Settings, Connection, or set
  `NUXT_OPENAI_BASE_URL`. `https://api.openai.com/v1` can be entered, but we have
  not tried it, and the Model menu may then also list Models that are not for
  speech. The `OPENAI_BASE_URL` variable is not used.
- **Only the Gateway's Models**: `tts-1`, `tts-1-hd` and `gpt-4o-mini-tts` are no
  longer always in the Model menu, only when the Gateway offers them. Without a
  saved default, the Gateway's first Model is selected.
- **The API needs a Model**: `POST /api/generations` without a `model` is refused
  with `INVALID_MODEL`. Until now it used `gpt-4o-mini-tts`.

### ✨ New Features

- **Generate says what is missing**: Without an address, an API key or a speech
  Model, a notice names the reason and leads to Settings, and generating is
  disabled. If the Gateway cannot be reached or refuses the key, you only get a
  warning as long as a Model is selected.
- **Try again**: When the Gateway cannot be reached or offers no speech Model,
  "Try again" asks it for its Models without reloading the page.
- **Models that are gone are marked**: A Model the Gateway no longer offers stays
  where you use it, on Generate, in the Queue and in Settings, Defaults, marked
  as no longer available. You can still try to generate with it.
- **Missing address in the sidebar and Settings**: The sidebar shows when no
  Gateway is set, and Settings marks the address as required.

The Library, playing and editing Tags work without a Gateway.

## v1.3.0 — December 21, 2026

Each Model now offers its own Voices, so a Voice always fits the Model it is
used with.

### ✨ New Features

- **Voices per Model**: The Voice menu on Generate shows the Voices of the
  selected Model, as the Gateway lists them in `model_info.voices`. A Model
  without a list offers the 13 built-in voices. See the README for the format.
- **Type in any voice id**: Type a voice id into the Voice menu's search field
  and pick "Use voice id …" to try a Voice that no list knows, on Generate and
  in Settings.
- **Voice names in the Queue**: The Queue and the batch preview show a Voice by
  its name instead of its id.

### ⚠️ Changes

- **Changing the Model can change the Voice**: If the new Model does not offer
  the selected Voice, its first Voice is selected. On page load, a Voice that
  belongs to another Model is replaced the same way once, with a warning line
  below the text. A typed-in voice id is kept.
- **The default Voice needs a default Model**: In Settings, Defaults, a Voice
  can only be chosen after a Model, from that Model's Voices. Clearing the Model
  clears the Voice; changing it may replace the Voice.
- **Batch items get their Model's Voice**: A YAML or JSON batch item that names
  a Model but no Voice gets that Model's first Voice if the voice bar's Voice is
  not on its list. A Voice named in the file is never changed.

## v1.2.1 — December 19, 2026

EchoRecall can now be installed as a ready-made Docker image. The app itself
works as before.

### ✨ New Features

- **Published Docker image**: Every release from this one on is a public image,
  `ghcr.io/pcsontos/echorecall`, under its version and as `latest`. It is for
  ARM machines (`linux/arm64`), such as Macs with Apple silicon.

### 🔧 Improvements

- **Checked before it is published**: The image must show the right version,
  generate an MP3 with a pause and Tags, and keep the Recording when the
  container is replaced.
- **Current Node version**: The image now runs on Node 26, the version used in
  development.

## v1.2.0 — December 19, 2026

Shape how a text is spoken: set the Tempo, and write pauses, slow, fast and
spelled-out passages and Reactions right into it.

### ✨ New Features

- **Tempo**: A pill in the voice bar sets how fast the voice speaks, from 0.25×
  to 4×. It is kept with each Queue item, remembered in your browser, and can be
  set in batch files as `speed`. `gpt-4o-mini-tts` takes no Tempo, so the pill is
  disabled for it.
- **Pauses**: `[pause]`, `[pause 1.5s]`, `[pause 800ms]` or `[pause 1m]` in the
  text becomes real silence, up to 1 minute each, with any model.
- **Slow, fast and spelled-out passages**: `[slow]…[/slow]` and `[fast]…[/fast]`
  change the Tempo of a passage, and `[spell]TV[/spell]` spells it out. With
  OmniVoice and a Hungarian voice the change of Tempo can be hard to hear in a
  short passage.
- **Reactions**: A menu inserts the 13 sounds OmniVoice can perform, such as
  `[laughter]` and `[sigh]`.
- **Toolbar above the text**: Buttons insert a pause at the cursor or wrap the
  selection, so there is no syntax to remember.
- **Warnings before you generate**: An unknown or badly written marker is named
  below the text, with what will happen to it. Warnings never stop you from
  adding to the Queue.

### 🔧 Improvements

- **Apply voice bar**: Give the selected Queue items the current Voice, Model,
  Format and Tempo in one step, for example to correct a failed item before a
  retry.
- **Clean titles, fair estimates**: Titles and file names leave the markers out,
  and the cost estimate counts only the text that is sent.

### ⚠️ Changes

- Changing the voice bar now affects only new Queue items. Waiting items keep
  the settings they were added with.
- Text that already holds `[pause]`, `[slow]`, `[fast]` or `[spell]` is no longer
  sent as it is: the instruction is carried out.
- Text with pauses, or with a change of Tempo inside it, can be generated as MP3,
  WAV or PCM, not as FLAC, Opus or AAC. An item can hold at most 50 such
  instructions.

---

## v1.1.0 — December 18, 2026

### ✨ New Features

- **Copy the source text**: A Copy button in the Library's tag inspector puts a
  recording's full source text on the clipboard. Browsers allow this only on
  HTTPS or localhost; elsewhere a message says why it did not work.

---

## v1.0.0 — December 17, 2026

A new EchoRecall from end to end. Generate, Library and Settings are rebuilt on
one design: a sidebar to move between them, one light and dark theme, and
screens shaped around the work: write and queue on Generate, browse and retag
on Library, and set everything up on a single Settings page.

### ✨ New Features

- **New app shell**: A sidebar takes you to Generate, Library and Settings. It
  shows how many recordings your Library holds, whether the speech gateway is
  reachable, a light/dark toggle, and the app version.
- **Generate, redesigned**: Type your text in the composer, pick the voice,
  model and format, and add it to the Queue beside it. Tags you set below the
  composer go onto new Queue items, and you choose which tag fields are shown.
- **Run the Queue your way**: Generate the whole Queue or only the items you
  selected. Follow the progress in a dialog, stop the run, and retry a failed
  item right from its row. Choose the first track number of a run, and reorder
  items by dragging.
- **Recently generated**: The newest recordings appear on Generate, ready to
  play inline.
- **Batch import**: Import a YAML, JSON or plain-text batch file, review the
  valid and rejected items in a preview, then add them to the Queue. A
  downloadable example and a format guide show how to write one.
- **Library, redesigned**: A table of your recordings with a tag inspector
  beside it. Search, filter with chips, choose and reorder columns, edit tags,
  select and delete recordings, and bulk-edit tags with a preview before
  anything is saved.
- **Player bar**: Play a recording from the Library in a player bar along the
  bottom of the screen.
- **Library cleanup**: Delete every recording that matches a voice and/or a
  date range in one step, with a live count of what will go.
- **Settings page**: Settings now have their own page: Appearance (theme and
  language), Connection (API key, gateway URL, connection status with a retest)
  and Defaults (generation and tag defaults, with a reset).
- **Third-party models and voices**: Connect a speech gateway (such as LiteLLM)
  by URL, and its voices and models join the built-in ones. The model's
  provider is shown next to it, and the composer estimates the cost of your
  text as you type.

### 🔧 Improvements

- **Title and track filled in for you**: Each generated recording gets its title
  and track number automatically, and its recording date defaults to the day it
  was generated.
- **Know the cost first**: Every Queue item shows its estimated cost, and the
  Queue shows the total.
- **Clear notice when the gateway list is missing**: If the gateway's voices and
  models cannot be loaded, Generate says so and keeps the built-in ones
  available.
- **Fixes**: Downloads no longer abort in Firefox, and gpt-4o-mini-tts is priced
  correctly instead of showing $0.

### ⚠️ Changes

- **New addresses**: The screens live at `/generate`, `/library` and
  `/settings`; the old `/v2/...` addresses and `/` redirect to them.
- **Speed control removed** from Generate.

---

## v0.6.0 — July 4, 2026

The Library, reimagined. The Library tab is now a desktop-style waveform
tag-editor — a sortable, multi-select file table on the left, a full tag editor
on the right, a filter bar across the top, and a waveform player and status bar
along the bottom. Organize and retag your whole library without leaving the
screen.

### ✨ New Features

- **Sortable, selectable file table**: Sort recordings by any column — filename,
  title, artist, album, year, track, or genre — and select them with checkboxes
  or by clicking a row. A Configure Columns dialog lets you show, hide, and
  reorder columns (filename always stays visible).
- **Library filter bar**: Narrow the entire library at once with a search-all box
  plus filters for audio format, recording-date range, genre, and language.
- **Full tag editor**: The inspector now edits the complete tag set — title,
  artist, album, comment, date, track number, genre, language, name, and more —
  with a Configure Visible Fields dialog to keep only the fields you use. Source
  text and Encoded-By are shown for reference (read-only).
- **Edits held safely until you save**: Your in-progress tag changes are kept per
  recording, so you can switch between files and come back without losing
  anything — nothing is written until you press Save.
- **Bulk tag edit & delete**: Apply a tag change — or a delete — to many selected
  recordings in a single action.
- **Status bar**: A new footer shows save state, how many files are loaded, your
  current selection, and encoding details (codec, bitrate, UTF-8).
- **Voice preview**: A preview link on the Generate screen lets you hear a sample
  of each voice before you choose one.

### 🔧 Improvements

- **Step through your whole library**: Previous/Next in the tag editor now moves
  across every recording — even spanning pages of results — so you can retag in
  sequence without returning to the table.
- **Reliable saves**: Saving tags renames and retags the file in one atomic step
  and reloads it, so the editor always matches the file on disk.
- **Show or hide the inspector**: Collapse the tag editor to give the file table
  the full width, and bring it back whenever you need it.

---

## v0.5.0 — June 24, 2026

The dashboard redesign. Generate and Library now share a single resizable
two-pane workspace built for speed: curate a queue and edit details side by
side, drive everything from one toolbar, and review recordings on a real
waveform player.

### ✨ New Features

- **Resizable two-pane workspace**: Generate and Library now show your list on
  one side and the selected item's editor on the other — no screen switching.
  Drag the divider to set the split, and it's remembered the next time you visit.
- **Centralized action toolbar**: Upload, previous/next, generate, save queue,
  open queue, and settings now live in one header toolbar. Previous/next step
  through the queue so you can edit every item without going back to the list.
- **Queue search & filters**: Find items fast in a long queue — search by
  filename or text, and filter by voice, format, album, recording date, and
  language. Clear the filters to restore the full list.
- **Multi-select and bulk delete**: A new checkbox column lets you select many
  queue items and delete them in a single confirmed action. A source column shows
  where each item came from — its uploaded filename, or "Text Entered."
- **Add text without a file**: Type a snippet straight into the Generate surface
  to add it to the queue as a "Text Entered" item, with no file to prepare or
  upload.
- **Recording-date picker**: New items default their recording date to tomorrow,
  changeable any time with a calendar picker.
- **Save & open your queue**: Export your current queue to a local file and
  re-open it later — your queue, managed by you, with nothing stored on a server.
- **Waveform review player**: The Library now shows the selected recording as a
  waveform you can play, zoom into, and mark loop regions on for focused
  listening. (Regions are a playback aid only — your audio is never altered.)

### 🔧 Improvements

- **Smarter Generate**: Generate now runs on your checked items, or the whole
  queue when nothing is checked. Successfully generated items leave the queue
  automatically (failures stay so you can retry them), and you can still download
  the whole batch you just generated as a single archive.
- **Library workspace parity**: The Library gains the same two-pane layout, with
  an audio-tags panel and previous/next navigation so you can edit tags across
  recordings without returning to the table.
- **Generation defaults bar**: Set a default voice, model, format, and speed once
  and every new queue item inherits them — each item stays individually editable.
- **Customizable columns**: Choose which queue columns are visible from a small
  settings dialog; your choice is remembered across sessions.
- **Settings in a modal**: Settings now open as a dialog over your current screen
  from the toolbar, keeping your place — the standalone Settings tab has been
  removed.

---

## v0.3.0 — June 22, 2026

A polish-focused release: a refreshed, consistent interface across the whole app
plus the ability to set your default audio-tag values right in Settings.

### ✨ New Features

- **Default tag values in Settings**: Set your preferred defaults for audio tags
  (artist, album, and more) once in the Settings tab, and every new generation
  starts pre-filled — no more retyping the same values each time.

### 🔧 Improvements

- **Refreshed interface**: The Generate, Library, and Settings screens now share a
  cleaner, more consistent look and feel, with unified inputs, dropdowns, dialogs,
  and the library table.
- **New date-range filter in the Library**: Filter your recordings by date using a
  calendar popover instead of typing dates by hand — pick a start and end date
  visually.
- **Instant language switching**: Dropdown and picker labels now update immediately
  when you change the app language.

### 🐛 Fixes

- **Dark mode dialogs**: Confirmation and bulk-clean dialogs no longer flash a
  hardcoded white background in dark mode.
- **Screen reader support**: Confirmation dialog messages are now properly announced
  to assistive technologies.
- **Keyboard navigation**: The hidden file-upload control on the Generate screen no
  longer interrupts the keyboard tab order.

---

## v0.2.0 — June 20, 2026

Studio enhancements: batch generation with multi-format audio export
(MP3, WAV, FLAC, Opus, AAC, PCM), audio tagging, an improved library with
server-side search/sort/filter/pagination, and an in-app OpenAI key.
