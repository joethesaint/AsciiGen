# Drive gallery: how it works and how J03 sets it up

`https://joethesaint.github.io/AsciiGen/?gallery=1` shows the images of a Google Drive folder one
after another, 12 s each (`&seconds=20` to change, 3 to 120), with the particles moving and the
camera swinging. No code change per image: drop a file in the folder, and within 6 hours (or
straight away, see step 6) it is on the site.

## Why this design (evidence)
The engine reads every pixel of an image (canvas `getImageData`). A cross-origin image without CORS
headers taints the canvas and the read throws. Tested from this repo's CI container:
- `lh3.googleusercontent.com/d/<id>`: sends `access-control-allow-origin: *` (even on an error reply).
  Looks usable, BUT it only serves files shared "Anyone with the link", can rate-limit (HTTP 429) on
  repeated loads from one visitor, and the success case could not be tested without a real shared file.
- Drive API `files.list` with a key: sends CORS for the page's origin, so the list can be read in the
  browser; the images themselves would still come from lh3 or `alt=media`.
- Chosen: **sync at deploy time**. `scripts/sync-drive-gallery.js` copies the folder's images into
  `gallery/` of the published site and writes `gallery/gallery.json`. Every image is then a same-origin
  file: no CORS, no key in the browser, no Drive quota hit by visitors, and a Drive outage cannot break
  the site (the last deploy keeps its copies). Cost: a delay of up to 6 hours (the schedule), or the
  few minutes a manual run takes.

The key is only ever a GitHub secret. Images in `gallery/` are never committed to the repo.

## Steps on your phone (about 10 minutes)
1. **Drive folder.** Drive app > New > Folder (name it e.g. `AsciiGen gallery`). Open it > menu (three
   dots) > Share > General access > **Anyone with the link: Viewer**. Copy the link. The long
   code after `/folders/` and before any `?` is the folder id.
2. **API key.** Open https://console.cloud.google.com in the phone browser (desktop site if needed).
   Create a project (any name). Menu > APIs & Services > Library > search **Google Drive API** > Enable.
   Then APIs & Services > Credentials > Create credentials > **API key**. Under *API restrictions*
   choose **Restrict key > Google Drive API** and save. Copy the key.
3. **GitHub secret.** github.com/joethesaint/AsciiGen > Settings > Secrets and variables > Actions >
   **Secrets** tab > New repository secret: name `DRIVE_API_KEY`, value = the key.
4. **GitHub variable.** Same page > **Variables** tab > New repository variable: name
   `DRIVE_FOLDER_ID`, value = the folder id from step 1 (not secret).
5. **Pages source.** Settings > Pages > Source must be **GitHub Actions** (it already is if the site is live).
6. **Run it once now.** Actions tab > "Deploy web build to Pages" > Run workflow > main. After it
   goes green, open `.../AsciiGen/?gallery=1`. In the run log, the step "Pull the Google Drive
   gallery" prints `N image(s) written`.

Add images later: just drop them in the folder (jpg, png, webp; up to 15 MB each; subfolders are ignored).
Remove an image: delete it from the folder; it disappears at the next deploy.

## Notes
- Without the secret the step is skipped and `?gallery=1` cycles the built-in `images/roman_bust.png`
  and `images/heart.jpg`. `event-artwork.jpg` is never in the built-in list.
- If the Drive call fails the deploy still goes ahead; the log says why (403 = folder not shared
  publicly or API key restricted to another API; 400 = wrong folder id).
- Test locally: `node --test web_interface/tests/gallery.test.js` (mock Drive) and
  `node web_interface/tests/e2e/gallery.test.js` (browser).
