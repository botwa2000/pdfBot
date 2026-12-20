# BoniPDF security

BoniPDF opens PDFs it did not create. Any of them could be crafted by an attacker. This page describes what BoniPDF does about that.

Report security problems privately through GitHub's **Report a vulnerability** (Security tab). Please don't open a public issue.

## What we protect

- Your documents. BoniPDF only writes to a file when you save it, and writes are atomic, so a crash never leaves a half-written PDF.
- Your PC. Opening a hostile PDF must not run code or reach the network.
- Redacted content. When you redact something, it must really be gone from the saved file.

## Threats and countermeasures

| # | Threat | What BoniPDF does |
|---|---|---|
| 1 | **Malicious PDF** exploiting a parser or font bug | PDFs are parsed and rendered only in Chromium's **sandboxed renderer** (PDF.js with `isEvalSupported: false`), never in the main process. The main process only reads and writes bytes. |
| 2 | **JavaScript inside PDFs**, or links that launch programs | PDF scripts are never run. Links in documents open only `http`, `https` and `mailto` URLs, and only after you confirm. `file:`, `javascript:` and launch actions are ignored. |
| 3 | **Cross-site scripting** via file names, metadata, bookmarks, form values or comments | All text is HTML-escaped. A strict **Content-Security-Policy** applies (`script-src 'self' 'wasm-unsafe-eval'`, no inline script, `connect-src 'self'`). The window has **no Node.js** (`sandbox`, `contextIsolation`, `nodeIntegration: false`) and only a narrow, validated bridge. |
| 4 | **Abusing the main process over IPC** | Every handler checks that the sender is the app's own top frame (`app://pdfbot`). Every argument is validated by type, size and range. Saving over a file works only for a document you opened yourself (by its ID, never a path from the window). Other saves always go through the system save dialog. |
| 5 | **Path traversal** through custom protocols | The UI is served from `app://pdfbot`, restricted to the app folder. `pdfb://` serves only recent-document thumbnails (by ID) and in-memory print pages. |
| 6 | **Network exfiltration / tracking** | BoniPDF is offline. A request filter blocks everything except the app's own protocols. Downloads, pop-ups, `<webview>`, navigation and all permission prompts are denied, except sanitized clipboard writes for copy and paste. The only external link is the project page in Settings. |
| 7 | **Windows NTLM leaks** via UNC paths | Network paths (`\\server\share`) passed on the command line or dropped onto the window are refused. |
| 8 | **Incomplete redaction** (black boxes over text that is still in the file, a classic leak) | Pages with redactions are rasterized with the boxes burned in, so the original text, pictures and annotations on that page are dropped. The structure tree is removed, and links, form fields and bookmarks that point at removed objects are rewritten or pruned. Unused objects are garbage-collected before saving. Unit tests check that redacted text is absent from every stream of the saved file. |
| 8b | **Edited text still readable** under its replacement | When you edit existing text, the replaced characters are removed from the page's content stream when you save. They are not hidden under a box, so they can't be found, selected or copied. Text that BoniPDF cannot remove this way (text inside embedded form objects, vertical writing) falls back to a cover box. Use Redact for anything that must be gone. |
| 8c | **Recovery copies** | Unsaved documents are copied to `recovery` in the data folder (only your user can read it) so a crash doesn't lose work. Passwords are never written there. The folder is emptied when BoniPDF exits normally or a document is saved or closed. |
| 8d | **OCR** | Text recognition runs in a separate sandboxed worker with language data shipped in the app; nothing is downloaded. Recognized words under redaction, whiteout or edited text are not written to the saved file. |
| 9 | **Weak passwords on protected PDFs** | Encryption is **AES-256** (PDF 2.0, revision 6). |
| 10 | **Living off Electron** (the exe used as a Node interpreter or debugger target, or its code swapped) | Electron **fuses** are set at build time: `RunAsNode` off, `NODE_OPTIONS` ignored, `--inspect` off, **ASAR integrity validation** on, and the app loads only from the ASAR. CI verifies the fuses. DevTools are disabled in release builds. |
| 11 | **Supply chain** | Runtime dependencies are pdf.js, pdf-lib, fontkit and Tesseract only. `npm ci` installs from the lockfile, CI audits dependencies; the PDF libraries are vendored into the app at build time, so the package ships no node_modules, Actions are pinned to full commit SHAs, the token is read-only, and Dependabot proposes updates. Releases ship SHA-256 checksums. |

## Tests

- `test/unit`: the exporter and page model. Covers saving, reordering, rotation, deletion and garbage collection, every object type, forms and flattening, true redaction, merging, encryption, watermark, header/footer and bookmarks. `textedit.test.mjs` checks that edited text is removed from the content stream (standard and embedded fonts, kerning, partial lines) while the surrounding text keeps its exact position.
- `test/e2e.mjs`: drives the real app. It opens a PDF, adds text, edits a line and a paragraph of existing text, draws, highlights, fills a form, finds text, organizes pages, saves and verifies the file, then runs merge, split, compress, pictures to PDF and signature, and fails on any console error.
