# @js-draw/pdf-insert

An opt-in toolbar widget for [js-draw](https://github.com/personalizedrefrigerator/js-draw)
that lets users choose a PDF, preview and select pages, choose a rasterization
resolution (PPI), and insert the selected pages into the canvas as ordinary
raster image objects.

- Each selected page becomes one `ImageComponent`, stacked vertically and
  centered in the viewport.
- Inserting is a single undo step; the inserted pages are selected afterward.
- Only rasterized PNG images are stored — the PDF itself is never kept or linked.
- The widget is **not** added by `editor.addToolbar().addDefaults()`; add it
  explicitly when you want PDF insertion.

## Installation

```sh
npm install @js-draw/pdf-insert pdfjs-dist
```

`@js-draw/pdf-insert` has peer dependencies on `js-draw`, `@js-draw/math`, and
`pdfjs-dist` (v5). The `pdfjs-dist` version used by your app must match the
version of the pdf.js worker file **exactly**.

## Setup

The widget does not import pdf.js at runtime. Instead, pass the loaded
`pdfjs-dist` module as `pdfjsLib` and configure a worker (either globally on
`pdfjsLib.GlobalWorkerOptions` or through the widget's `workerSrc`/`workerPort`
options).

```ts
import * as jsdraw from 'js-draw';
import * as pdfjsLib from 'pdfjs-dist';
import { InsertPdfWidget } from '@js-draw/pdf-insert';
import 'js-draw/styles';
import '@js-draw/pdf-insert/styles';

pdfjsLib.GlobalWorkerOptions.workerSrc = '/pdfjs/pdf.worker.min.mjs';

const editor = new jsdraw.Editor(document.body);
const toolbar = editor.addToolbar();

toolbar.addWidget(
  new InsertPdfWidget(editor, {
    pdfjsLib,
    workerSrc: '/pdfjs/pdf.worker.min.mjs', // optional if already set globally
    cMapUrl: '/pdfjs/cmaps/',
    standardFontDataUrl: '/pdfjs/standard_fonts/',
  }),
);
```

Plain-CSS consumers can import `@js-draw/pdf-insert/InsertPdf.css` instead of
`@js-draw/pdf-insert/styles`.

### Copying pdf.js assets

Copy `pdf.worker.min.mjs` from `pdfjs-dist/build/`, plus the `cmaps/` and
`standard_fonts/` directories, into your app's static assets. A prebuild script
can do this automatically:

```js
// tools/prebuild.cjs
const fs = require('node:fs/promises');
const path = require('node:path');

const copyPdfJsAssets = async () => {
  const pdfjsRoot = path.resolve(path.dirname(require.resolve('pdfjs-dist')), '..');
  const outDir = path.join(__dirname, '..', 'dist');
  await fs.mkdir(outDir, { recursive: true });
  await fs.copyFile(
    path.join(pdfjsRoot, 'build', 'pdf.worker.min.mjs'),
    path.join(outDir, 'pdf.worker.min.mjs'),
  );
  await fs.cp(path.join(pdfjsRoot, 'cmaps'), path.join(outDir, 'cmaps'), { recursive: true });
  await fs.cp(path.join(pdfjsRoot, 'standard_fonts'), path.join(outDir, 'standard_fonts'), {
    recursive: true,
  });
};

// The js-draw build-tool awaits the default export.
module.exports = { default: copyPdfJsAssets() };
```

The worker file must match the installed `pdfjs-dist` version exactly. For
non-Latin text, also copy `cmaps/` and `standard_fonts/` and pass their URLs via
`cMapUrl` and `standardFontDataUrl`; without them, some text may not render.

## Options

`new InsertPdfWidget(editor, options)`:

| Option                | Default           | Description                                                                                                        |
| --------------------- | ----------------- | ------------------------------------------------------------------------------------------------------------------ |
| `pdfjsLib`            | **required**      | The loaded `pdfjs-dist` module (`import * as pdfjsLib from 'pdfjs-dist'`).                                         |
| `workerSrc`           | —                 | Sets `pdfjsLib.GlobalWorkerOptions.workerSrc` before loading. Optional if a worker is already configured globally. |
| `workerPort`          | —                 | Sets `pdfjsLib.GlobalWorkerOptions.workerPort` (alternative to `workerSrc`).                                       |
| `defaultPpi`          | `150`             | Initial rasterization resolution in pixels per inch.                                                               |
| `defaultFormat`       | `'image/png'`     | Initial output image format (`'image/webp'`, `'image/png'`, or `'image/jpeg'`).                                    |
| `minPpi`              | `36`              | Minimum allowed PPI.                                                                                               |
| `maxPpi`              | `600`             | Maximum allowed PPI.                                                                                               |
| `maxPixelsPerPage`    | `24_000_000`      | Maximum canvas pixels for any single selected page.                                                                |
| `maxTotalPixels`      | `128_000_000`     | Maximum total canvas pixels for all selected pages.                                                                |
| `softWarningPixels`   | `64_000_000`      | Total pixel count above which a "large insertion" warning is shown.                                                |
| `pageGap`             | `12`              | Vertical gap between inserted pages, in PDF points.                                                                |
| `cMapUrl`             | —                 | URL of pdf.js cMaps (for non-Latin text).                                                                          |
| `standardFontDataUrl` | —                 | URL of pdf.js standard fonts.                                                                                      |
| `showPdfPicker`       | —                 | Optional custom file picker callback; returns `File[] \| null` and receives `{ setOnCancelCallback }`.             |
| `localization`        | English defaults  | Partial `PdfInsertLocalization` overrides.                                                                         |
| `icon`                | built-in PDF icon | Optional custom toolbar icon `Element`.                                                                            |

PPI changes raster detail only; the on-canvas page size is always kept constant
in PDF points, so a page's physical size is the same at 72 and 300 PPI. The
modal shows each page's pixel dimensions (updated as the rasterization
resolution changes), lets the user choose between WebP, PNG, and JPEG output,
and estimates the total image size from actually encoded pages (all selected
pages for small selections, or a deterministic sample extrapolated to the full
selection for larger ones). It warns above the soft threshold and blocks
insertion when a per-page or total pixel cap is exceeded (showing the maximum
PPI that would fit).

All selected pages are rendered and encoded before anything is inserted, so a
failure or cancellation never leaves a partial insertion.

## Localization

Generic file-input strings come from the editor's `localization`. PDF-specific
strings use package-local English defaults (`defaultPdfInsertLocalization`) and
can be overridden through the `localization` option:

```ts
new InsertPdfWidget(editor, {
  pdfjsLib,
  localization: {
    insertPdf: 'PDF',
    insertPdfTitle: 'PDF einfügen',
  },
});
```

## Limitations

- Raster only: inserted pages have no text selection/search, links, or
  interactive form fields. Visible annotations and filled forms are flattened
  into the raster.
- Password-protected/encrypted PDFs are not supported.
- Large or high-PPI PDFs may be blocked by the pixel caps to avoid excessive
  memory use and huge SVG files.
- WebP images are embedded as inline data URLs and work in modern browsers,
  including Joplin desktop/mobile, but some external SVG editors may not support
  embedded WebP.
- The widget is DOM-only and requires a browser environment.

## Licensing

`@js-draw/pdf-insert` is licensed under the MIT license. It uses
[pdf.js](https://mozilla.github.io/pdf.js/) (`pdfjs-dist`) as a peer dependency;
pdf.js is licensed under the Apache-2.0 license.
