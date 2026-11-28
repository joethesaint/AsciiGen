# Drive gallery

`https://joethesaint.github.io/AsciiGen/?gallery=1` cycles the 10 newest images of the public
Drive folder **AsciiGen show** (id `1sFr5VzOF4SOX_0U3WSNCfmF6wdNyXz-D`, "anyone with the link: Viewer").
`&every=40` sets the seconds per image (default 35, 5 to 600). Add pictures: upload them to that folder.

How: `.github/workflows/drive-sync.yml` runs every 10 minutes -> `scripts/sync-drive.mjs` lists the
folder (no API key: `drive.google.com/embeddedfolderview`), reads each file's modified time from a
1-byte Range request, downloads the newest 10, auto-rotates and shrinks them to 1600 px, writes
`web_interface/gallery/<id>.jpg` + `gallery.json`, removes files that left the folder -> commits only
if the list changed -> starts the Pages deploy (a push by `GITHUB_TOKEN` would not).
The page re-reads `gallery.json` every 5 minutes. Only jpg/png/webp (not HEIC). Delay: up to ~10 min
for the sync (GitHub may run schedules late) plus ~1 min for the deploy.

## Titles and artist captions
During the show a small museum-style label (title in italics, artist, year and medium) fades in 2 s after each picture and out after 8 s. `?captions=0` turns it off.
- **Easiest: rename the file in Drive** to `Title — Artist.jpg`. `Title - Artist.jpg` and `Title_by_Artist.jpg` also work. A name with no separator is a title only. Scanner and camera names (`Scanned_…`, `IMG_…`, `PXL_…`, `DSC…`) and slug names such as `event-artwork` show no label.
- **Year and medium:** add `web_interface/titles.json`, `{"<Drive file id>": {"title": "…", "artist": "…", "year": "2026", "medium": "Oil on canvas"}}`. It wins over the file name.
- A rename is picked up at the next sync (about 10 minutes) without re-downloading the picture.
