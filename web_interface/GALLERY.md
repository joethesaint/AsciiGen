# Drive gallery

`https://joethesaint.github.io/AsciiGen/?gallery=1` shows the **10 newest** images of a private
Google Drive folder, one after another, 12 s each (`&seconds=20` to change; 3 to 120), with the
particles moving and the camera swinging. New photos replace the oldest within about 10-15 minutes.

## How it works
1. `.github/workflows/gallery-sync.yml` runs every 10 minutes (and on demand).
2. `scripts/sync-drive-gallery.js` signs in as a Google **service account**, lists the folder
   (newest first), downloads the 10 newest jpg/png/webp, applies the EXIF rotation, shrinks each
   to 1600 px or less, and writes `web_interface/gallery/*.jpg` + `gallery.json`.
3. Only if the list changed it commits to `main` and starts the Pages deploy.
4. The page reads `gallery/gallery.json` from its own origin: no key in the browser, and no CORS
   problem (a cross-origin image would taint the canvas and the pixel sampler could not read it).

The folder stays private: only the service account's email is added to it, as Viewer.
Without the secret, the sync does nothing and `?gallery=1` cycles the built-in `roman_bust.png` and
`heart.jpg`.

## Setup on your phone (once, about 15 minutes)
Folder: **AsciiGen show**, id `1sFr5VzOF4SOX_0U3WSNCfmF6wdNyXz-D`.

1. **Service account.** Open https://console.cloud.google.com (request the desktop site). Pick or
   create a project. Menu > APIs & Services > Library > search **Google Drive API** > **Enable**.
2. Menu > IAM & Admin > **Service Accounts** > Create service account. Name `asciigen-gallery`,
   skip the optional steps, Done. Open it and copy its **email** (looks like
   `asciigen-gallery@<project>.iam.gserviceaccount.com`).
3. On that service account: **Keys** tab > Add key > Create new key > **JSON** > Create. A `.json`
   file downloads. (If key creation is blocked by your organisation, tell Q*; there is a
   fallback.)
4. **Share the folder.** Drive app > the folder AsciiGen show > Share > add the service account
   email > role **Viewer** > uncheck "Notify" > Share. Keep general access **Restricted**.
5. **GitHub secret.** github.com/joethesaint/AsciiGen > Settings > Secrets and variables > Actions >
   **Secrets** > New repository secret. Name `DRIVE_SA_KEY`. Value: open the downloaded `.json` in
   your Files app, select all, copy, paste the whole text. Save. Then delete the downloaded file.
6. **GitHub variable.** Same page > **Variables** > New repository variable. Name `DRIVE_FOLDER_ID`,
   value `1sFr5VzOF4SOX_0U3WSNCfmF6wdNyXz-D`.
7. **First run.** Actions tab > "Sync Drive gallery" > Run workflow. When green, wait for the
   "Deploy web build to Pages" run it starts, then open `.../AsciiGen/?gallery=1`.

Each snap you upload to the folder appears in 10-15 minutes. Delete one from Drive and it drops out
once there are 10 newer images (or at the next change of the list).

## Good to know
- **Cost of the repo:** each change of the list commits up to 10 images of roughly 0.2-0.5 MB. Old
  ones are removed from the folder but stay in git history.
- **iPhone photos:** Drive uploads HEIC unchanged on some settings; HEIC is skipped. In the Drive app
  set Settings > Photos > upload as most compatible (JPEG), or share from the camera as JPEG.
- **Schedule:** GitHub pauses scheduled workflows after 60 days with no repo activity. Gallery
  commits count as activity, so it keeps itself alive while you add photos.
- **Errors:** the run log says why: `403/404` means the folder is not shared with the service
  account or the id is wrong; `sign-in failed` means `DRIVE_SA_KEY` was pasted incompletely.
- **Tests:** `npm test` (mock Google, key signing, empty-folder guard) and
  `node web_interface/tests/e2e/gallery.test.js` (browser).
