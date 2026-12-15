# example-pdf-insert

[example.html](./example.html) | [example.ts](./example.ts)

This example adds the opt-in `InsertPdfWidget` from `@js-draw/pdf-insert` to a
js-draw toolbar. It renders PDF pages with pdf.js and inserts the selected pages
as raster images. A small two-page `example.pdf` fixture is included.

To run the example, build it from the monorepo root:

```sh
yarn workspace @js-draw/example-pdf-insert build
```

Then serve this directory (for example with `python3 -m http.server`) and open
`example.html`. The prebuild script copies `pdf.worker.min.mjs`, `cmaps/`, and
`standard_fonts/` from `pdfjs-dist` into `./dist`.

PDF rendering is powered by [pdf.js](https://mozilla.github.io/pdf.js/), which is
licensed under the Apache-2.0 license.
