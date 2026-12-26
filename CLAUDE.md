# Notes for Claude

## Microsoft Store packages

- Store name **BoniPDF** (publisher Bonifatus, package `Bonifatus.BoniPDF`, Store ID `9PDFNJ4GBHXD`). Version 1.0.0, the first submission, went to certification on 2026-12-26
  by hand in Partner Center and goes public by itself once it passes. Submit only after the owner's explicit yes; a pushed `v*` tag submits by itself.
- CI (`.github/workflows/build.yml`) builds the Store package on every push to main: artifact `BoniPDF-store`, an `.msix`.
- The owner keeps the packages to upload on their Windows PC in
  `%USERPROFILE%\OneDrive\Documents\Biz\pdfbot\packages\<version>\`.
  `scripts/get-store-package.ps1` creates that folder and downloads the latest successful build's `.msix` into it.
  When a new package is ready for upload, point the owner to that script (or, with access to their computer, run it there).
- Partner Center refuses packages with MinVersion 10.0.17134.0 or lower; keep `build.appx.minVersion` at 10.0.17763.0 or higher.
- Raise `version` in package.json for every Store update. It must not start with 0.
- Listing texts are in `store/listing.md`, screenshots in `store/screenshots/` (`node test/store-shots.mjs`, invented documents).
- Partner Center → Properties → "Windows can include this product's data in automatic backups to OneDrive" stays off: the data folder holds rescue copies of unsaved documents.

## Introduction slides

`src/renderer/js/intro.js` and `css/intro.css` are shared with BoniDMS and BoniGallery: keep the copies the same. Only `slides.js` (texts and pictures) differs. They are not shown when BoniPDF is started with a file.
