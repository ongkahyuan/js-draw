export interface PdfInsertLocalization {
	insertPdf: string;
	insertPdfTitle: string;
	insertPdfAction: string;
	choosePdfFile: string;
	chooseAnotherPdf: string;
	selectAll: string;
	selectNone: string;
	selectedPageCount: (selected: number, total: number) => string;
	pageLabel: (pageNumber: number) => string;
	pageDescription: (pageNumber: number, totalPages: number, filename: string) => string;
	resolutionPpi: string;
	presetPpi: (ppi: number) => string;
	imageFormat: string;
	formatWebp: string;
	formatPng: string;
	formatJpeg: string;
	formatWebpTooltip: string;
	formatPngTooltip: string;
	formatJpegTooltip: string;
	pageSize: (width: number, height: number) => string;
	pagePixelDimensions: (width: number, height: number) => string;
	estimatingSize: string;
	estimatedTotalSize: (megabytes: number) => string;
	sizeEstimateUnavailable: string;
	largeInsertionWarning: string;
	perPageLimitError: (page: number, megapixels: number, maxPpi: number) => string;
	totalLimitError: (megapixels: number, maxPpi: number) => string;
	loadingPdf: string;
	renderingPage: (page: number, total: number) => string;
	insert: string;
	cancel: string;
	errorNotPdf: string;
	errorEncryptedPdf: string;
	errorWorkerMissing: string;
	errorCorruptPdf: string;
	errorRenderFailed: (page: number, message: string) => string;
	errorEncodeFailed: (page: number) => string;
	errorNoPages: string;
	insertedPages: (count: number) => string;

	// Additional UI labels/validation messages.
	includePage: (pageNumber: number, width: number, height: number) => string;
	errorInvalidPpi: (min: number, max: number) => string;
	thumbnailUnavailable: string;
}

export const defaultPdfInsertLocalization: PdfInsertLocalization = {
	insertPdf: 'PDF',
	insertPdfTitle: 'Insert PDF',
	insertPdfAction: 'Inserted PDF pages',
	choosePdfFile: 'Choose PDF',
	chooseAnotherPdf: 'Click or tap to choose another PDF',
	selectAll: 'Select all',
	selectNone: 'Select none',
	selectedPageCount: (selected, total) => `${selected} of ${total} pages selected`,
	pageLabel: (pageNumber) => `Page ${pageNumber}`,
	pageDescription: (pageNumber, _totalPages, filename) => `Page ${pageNumber} of ${filename}`,
	resolutionPpi: 'Resolution (PPI)',
	presetPpi: (ppi) => `${ppi} PPI`,
	imageFormat: 'Image format',
	formatWebp: 'WebP',
	formatPng: 'PNG',
	formatJpeg: 'JPEG',
	formatWebpTooltip: 'WebP (Small size, good quality)',
	formatPngTooltip: 'PNG (Lossless, larger size)',
	formatJpegTooltip: 'JPEG (Small size, okay quality)',
	pageSize: (width, height) => `${width} × ${height} pt`,
	pagePixelDimensions: (width, height) => `${width} × ${height} px`,
	estimatingSize: 'Estimating size…',
	estimatedTotalSize: (megabytes) => `Estimated size: ~${megabytes.toFixed(1)} MB`,
	sizeEstimateUnavailable: 'Size estimate unavailable',
	largeInsertionWarning: 'Large insertion; this may take a while and create a large file.',
	perPageLimitError: (page, megapixels, maxPpi) =>
		`Page ${page} is ${megapixels.toFixed(1)} MP, above the per-page limit. Use ${maxPpi} PPI or lower, or deselect page ${page}.`,
	totalLimitError: (megapixels, maxPpi) =>
		`Selected pages total ${megapixels.toFixed(1)} MP, above the total limit. Use ${maxPpi} PPI or lower, or deselect some pages.`,
	loadingPdf: 'Loading PDF…',
	renderingPage: (page, total) => `Rendering page ${page} of ${total}…`,
	insert: 'Insert',
	cancel: 'Cancel',
	errorNotPdf: 'Please choose a PDF file.',
	errorEncryptedPdf: 'Password-protected PDFs are not supported.',
	errorWorkerMissing:
		'PDF support requires a pdf.js worker. Set `workerSrc` in the InsertPdfWidget options.',
	errorCorruptPdf: 'Unable to read this PDF. The file may be corrupt.',
	errorRenderFailed: (page, message) =>
		`Failed to render page ${page}. No pages were inserted.${message ? ` (${message})` : ''}`,
	errorEncodeFailed: (page) =>
		`Page ${page} is too large for this browser to encode. Lower the PPI or deselect pages.`,
	errorNoPages: 'This PDF has no pages.',
	insertedPages: (count) => `Inserted ${count} PDF page${count === 1 ? '' : 's'}.`,

	includePage: (pageNumber, width, height) =>
		`Include page ${pageNumber}, ${width} by ${height} points`,
	errorInvalidPpi: (min, max) => `PPI must be a number between ${min} and ${max}.`,
	thumbnailUnavailable: 'Preview unavailable',
};

export const mergePdfInsertLocalization = (
	overrides?: Partial<PdfInsertLocalization>,
): PdfInsertLocalization => ({
	...defaultPdfInsertLocalization,
	...overrides,
});
