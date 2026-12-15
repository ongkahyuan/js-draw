// eslint-disable-next-line @typescript-eslint/no-require-imports
const fs = require('node:fs/promises');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const path = require('node:path');

// Copies the pdf.js worker, cMaps, and standard fonts into ./dist so the example
// can load them without a bundler plugin.
const copyPdfJsAssets = async () => {
	const pdfjsRoot = path.resolve(path.dirname(require.resolve('pdfjs-dist')), '..');
	const outDir = path.join(__dirname, '..', 'dist');
	await fs.mkdir(outDir, { recursive: true });

	await fs.copyFile(
		path.join(pdfjsRoot, 'build', 'pdf.worker.min.mjs'),
		path.join(outDir, 'pdf.worker.min.mjs'),
	);
	await fs.cp(path.join(pdfjsRoot, 'cmaps'), path.join(outDir, 'cmaps'), {
		recursive: true,
	});
	await fs.cp(path.join(pdfjsRoot, 'standard_fonts'), path.join(outDir, 'standard_fonts'), {
		recursive: true,
	});
};

module.exports = { default: copyPdfJsAssets() };
