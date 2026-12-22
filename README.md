# BoniPDF

A complete PDF editor for Windows that works entirely offline. It uses the same design language as BoniGallery: a clean sidebar, a gallery of your recent documents, and dark selection bars.

## Features

**Edit**
- **Edit existing text**: click a line, or drag across several lines to edit a whole paragraph. BoniPDF matches the font, size and colour. When you save, the old text is removed from the file itself (it is not just hidden under a white box), so it can no longer be found, selected or copied.
- **Add text**: pick from the standard PDF fonts or any installed Windows font (embedded on save). Size, bold, italic, underline, alignment, colour, background and opacity are all adjustable.
- **Colour and markup**: highlight, underline, strike-through, freehand drawing, and shapes (rectangle, ellipse, line, arrow) with outline and fill colours, thickness, opacity and a custom colour picker.
- **Pictures**: insert, paste or drop JPG/PNG pictures. Move, resize and rotate them.
- **Sign**: draw, type or use a picture of your signature. Saved signatures are remembered.
- **Stamps**: Approved, Draft, Confidential, a date stamp, and your own custom stamps.
- **Comments**: real PDF comments that other apps can read, listed in the sidebar.
- **Links**: drag over text or an area and link it to a web page, an e-mail address or another page.
- **Whiteout**, and **true redaction**: redacted content is permanently removed from the file, not just covered.
- **Forms**: fill in text fields, checkboxes, radio buttons and lists. Optionally flatten the form on save.
- **Find** text, then **Highlight all** or **Redact all** matches.
- **Crop** pages, and apply the same crop to all pages.
- Undo/redo for every change, copy/paste/duplicate, layering, and arrow-key nudging.

**Pages**
- **Organize pages** in a gallery: drag to reorder, multi-select, rotate, duplicate, delete, move, reverse, and extract to a new PDF.
- **Insert** blank pages (any size), pages from other PDFs (choose ranges), or pictures as pages.
- Drop PDFs or pictures onto an open document to insert them where you drop.

**Recognize text (OCR)**
- Makes scanned pages searchable, selectable and editable: English, German, French, Spanish, Italian, Russian and Ukrainian, in any combination. Runs offline on your PC.
- The recognized text is saved in the PDF as an invisible layer, so other apps can search and copy it too.

**Tools**
- **Merge** PDFs and pictures, choosing page ranges per file, with an optional bookmark per file.
- **Split** every N pages, by ranges, into single pages, or extract a set of pages.
- **Pictures to PDF**, with page size, orientation and margin options.
- **Compress**: a lossless clean-up, or 150/96 dpi re-rendering for the smallest files.
- **Protect and unlock**: AES-256 passwords with permissions (print, copy, change), and removing a password you know.

**Document**
- Watermark, page numbers, headers and footers (`{page}`, `{pages}`, `{date}`, `{title}`, `{file}`, Bates presets).
- Bookmarks (outline) editor, plus title, author, subject and keywords.
- Save, save as, save a copy, **save as Word (.docx)** with paragraphs, sizes and bold/italic kept, save pages as PNG/JPEG, export text, and print.
- **Crash recovery**: unsaved work is kept every 30 seconds. If BoniPDF or Windows stops unexpectedly, the next start offers to bring it back.
- Recent documents with thumbnails, favorites, search, list and grid views, and several documents open at once. Recent files also appear in the Windows taskbar jump list, and BoniPDF can reopen the documents you had open last time.
- Light and dark themes, keyboard shortcuts for everything, and the `.pdf` file association.
- **Introduction**: five short pages at the start. Skip them, tick "Don't show this again", or open them again under Settings → About.

## Privacy and security

Everything runs on your PC. There is no upload, no account and no telemetry. PDFs are parsed only in Chromium's sandboxed renderer. See [SECURITY.md](SECURITY.md) and [PRIVACY.md](PRIVACY.md).

## Development

```bash
npm ci
```

```bash
npm start
```

```bash
npm test
```

```bash
npm run test:e2e
```

On Linux, run the end-to-end test under `xvfb-run -a`. Screenshots are written to `test/.tmp/shots`.

```bash
npm run dist
```

This builds the Windows installer into `dist/`. CI does the same on every push to `main`, and a `v*` tag publishes a release.

### Code signing (no Windows warnings)

Windows shows "Windows protected your PC" for any installer that isn't signed by a publisher it trusts, whatever the file type (.exe or .msi). CI signs the installer and the app with [Azure Artifact Signing](https://learn.microsoft.com/azure/artifact-signing/) once these are set in the repository (Settings → Secrets and variables → Actions):

| Kind | Name | Value |
|---|---|---|
| Secret | `AZURE_TENANT_ID` | Directory (tenant) ID of the app registration |
| Secret | `AZURE_CLIENT_ID` | Application (client) ID of the app registration |
| Secret | `AZURE_CLIENT_SECRET` | A client secret of the app registration |
| Variable | `AZURE_SIGN_ENDPOINT` | The signing account's endpoint, e.g. `https://weu.codesigning.azure.net` |
| Variable | `AZURE_SIGN_ACCOUNT` | The signing account name |
| Variable | `AZURE_SIGN_PROFILE` | The certificate profile name |
| Variable | `AZURE_SIGN_PUBLISHER` | The publisher name exactly as in the certificate (its CN) |

The app registration needs the *Artifact Signing Certificate Profile Signer* role on the signing account. CI then checks that every file is validly signed.

### Microsoft Store

The Store is the free way to ship without the SmartScreen warning: Microsoft signs the package. CI builds the Store package (`BoniPDF-store` artifact, an `.msix` file) on every run. The app's Store identity (Store ID `9PDFNJ4GBHXD`, publisher Bonifatus) is already in `package.json` under `build.appx`, so every CI package is ready for Partner Center. To let CI submit updates by itself, add these secrets to the repository (Settings → Secrets and variables → Actions → New repository secret):

| Secret | Where to find it |
|---|---|
| `PARTNER_CENTER_TENANT_ID` | Partner Center → Account settings → User management → Microsoft Entra applications |
| `PARTNER_CENTER_CLIENT_ID` | Same page: the app's client ID (give it the Manager role) |
| `PARTNER_CENTER_CLIENT_SECRET` | Same page: Add new key |
| `PARTNER_CENTER_SELLER_ID` | Account settings → Legal info → Developer → Seller ID |

The first submission is done by hand in Partner Center: upload the `.msix` from the `BoniPDF-store` artifact, fill in the age rating, pricing and listing, and use this repository's [PRIVACY.md](PRIVACY.md) as the privacy policy URL. After that, pushing a tag such as `v1.0.1` builds the package and submits it for certification automatically (the `store` job).

To fetch the latest package on your PC, run `scripts\get-store-package.ps1` in PowerShell (needs the GitHub CLI). It saves the `.msix` in `%USERPROFILE%\OneDrive\Documents\Biz\pdfbot\packages\<version>\` and opens that folder.

Raise `version` in `package.json` for every Store update: the Store refuses a package whose version isn't higher than the last one.

Built with Electron, [PDF.js](https://mozilla.github.io/pdf.js/) (Apache-2.0) for rendering, and [pdf-lib](https://github.com/cantoo-scribe/pdf-lib) (MIT) for writing.
