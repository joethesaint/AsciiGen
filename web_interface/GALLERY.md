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
