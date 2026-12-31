# Notes for Claude

## Microsoft Store packages

- Store name **BoniPDF** (publisher Bonifatus, package `Bonifatus.BoniPDF`, Store ID `9PDFNJ4GBHXD`). Live in the Store since the first submission of 2026-12-26. Submit only after the owner's explicit yes; a pushed `v*` tag submits by itself.
- CI (`.github/workflows/build.yml`) builds the Store package on every push to main: artifact `BoniPDF-store`, an `.msix`.
- The owner keeps the packages to upload on their Windows PC in
  `%USERPROFILE%\OneDrive\Documents\Biz\pdfbot\packages\<version>\`.
  `scripts/get-store-package.ps1` creates that folder and downloads the latest successful build's `.msix` into it.
  When a new package is ready for upload, point the owner to that script (or, with access to their computer, run it there).
- Partner Center refuses packages with MinVersion 10.0.17134.0 or lower; keep `build.appx.minVersion` at 10.0.17763.0 or higher.
- Raise `version` in package.json for every Store update. It must not start with 0.
- Listing texts are in `store/listing.md`, screenshots in `store/screenshots/` (`node test/store-shots.mjs`, invented documents).
- Partner Center → Properties → "Windows can include this product's data in automatic backups to OneDrive" stays off: the data folder holds rescue copies of unsaved documents.
- **Upload a package without Partner Center** (the browser tools take only 10 MB): `gh workflow run store-draft.yml --ref main -f step=draft -f build=<run ID of the build>`
  replaces the open draft with that package and the texts of `store/listing.md`; the privacy, website and support links can only be changed in Partner Center → Properties (the API ignores them). Submits nothing. `-f step=submit` starts certification: only after the owner's explicit yes.
- Public links (privacy policy, website, support) go to bonitool.com, never to GitHub: the repository becomes private.
  The policy exists twice, `PRIVACY.md` here and `content/privacy/<language>/bonipdf.md` in the repository `bonitool`: change both. CI keeps build files for one day only.

## Introduction slides

`src/renderer/js/intro.js` and `css/intro.css` are shared with BoniDMS and BoniGallery: keep the copies the same. Only `slides.js` (texts and pictures) differs. They are not shown when BoniPDF is started with a file.

## Activation keys

`src/main/keys.js` checks keys from bonitool.com offline; `keys.json` holds the public half of the signing key. `keys.js` and `test/unit/keys.test.js` are the same in BoniDMS, BoniGallery and BoniPDF: keep the copies the same. The site makes the keys (`src/keys.js` in the repository `bonitool`).

## Free and Plus

`src/main/plus.js` (the same in all three apps) decides whether the free version's limits apply; `plus.json` holds them: text recognition and Word files up to 5 pages; watermarks, page numbers and "Smaller"/"Smallest" need Plus.
**`"on": false` means nothing is limited. Turn it on only when buying works (Stripe) and the owner says so.** `BONI_PLUS=on` shows the limits in a development run; `test/plus-e2e` checks them.
Rules agreed with the owner: opening, searching, saving, exporting and backups are never limited; no reminders, the price page is offered only when a limit is reached; whoever used the app before keeps every feature.
The link `bonipdf://key/<key>` enters a key (registered through `build.protocols` in the Store package).
