import { getPageCanvasSize, PdfPageSize } from './layout';
import { checkPixelLimits } from './limits';
import { OutputImageFormat } from './outputFormat';
import { createAbortError, isAbortError, PdfSource } from './PdfSource';
import { renderAndEncodePage, throwIfAborted, yieldToEventLoop } from './renderAndEncode';

/** Documents with at most this many selected pages are rendered in full. */
export const ESTIMATE_ALL_PAGES_MAX_COUNT = 2;
/** Documents whose selected pages contain at most this many pixels are rendered in full. */
export const ESTIMATE_ALL_PAGES_MAX_PIXELS = 8_000_000;
/** Maximum number of pages rendered for larger documents. */
export const ESTIMATE_MAX_SAMPLED_PAGES = 3;
/** Maximum number of pixels rendered across sampled pages. */
export const ESTIMATE_SAMPLE_PIXEL_BUDGET = 8_000_000;

export interface EstimationPageInput {
	readonly pageIndex: number;
	readonly size: PdfPageSize;
}

export interface PlannedEstimationPage {
	readonly pageIndex: number;
	readonly width: number;
	readonly height: number;
	readonly pixels: number;
}

export interface EstimationSamplingOptions {
	readonly allPagesMaxCount?: number;
	readonly allPagesMaxPixels?: number;
	readonly maxSampledPages?: number;
	readonly samplePixelBudget?: number;
}

export interface DocumentSizeEstimationPlan {
	readonly mode: 'all' | 'sampled';
	readonly totalPixels: number;
	/** Pages that should be rendered, sorted by page index. */
	readonly sampledPages: readonly PlannedEstimationPage[];
	readonly sampledPixels: number;
}

export interface DocumentSizeLimits {
	readonly maxPixelsPerPage: number;
	readonly maxTotalPixels: number;
}

export interface EstimateDocumentSizeOptions {
	readonly source: PdfSource;
	readonly selectedIndices: readonly number[];
	readonly ppi: number;
	readonly format: OutputImageFormat;
	readonly signal?: AbortSignal;
	readonly limits?: DocumentSizeLimits;
	readonly sampling?: EstimationSamplingOptions;
}

export interface ContentSizeEstimate {
	readonly estimatedBytes: number;
	readonly totalPixels: number;
	readonly sampledPixels: number;
	readonly sampledPageIndices: readonly number[];
	readonly mode: 'all' | 'sampled';
}

const findPageAtCumulativePixels = (
	pages: readonly PlannedEstimationPage[],
	targetPixels: number,
): PlannedEstimationPage => {
	let cumulative = 0;
	for (const page of pages) {
		cumulative += page.pixels;
		if (cumulative >= targetPixels) {
			return page;
		}
	}
	return pages[pages.length - 1];
};

/**
 * Selects the pages to render for an estimate. Small selections are rendered in full;
 * larger selections use deterministic sampling that includes the first and largest
 * selected pages and area-weighted quantile samples within the sample pixel budget.
 */
export const planDocumentSizeEstimation = (
	pages: readonly EstimationPageInput[],
	ppi: number,
	options: EstimationSamplingOptions = {},
): DocumentSizeEstimationPlan => {
	const allPagesMaxCount = options.allPagesMaxCount ?? ESTIMATE_ALL_PAGES_MAX_COUNT;
	const allPagesMaxPixels = options.allPagesMaxPixels ?? ESTIMATE_ALL_PAGES_MAX_PIXELS;
	const maxSampledPages = Math.max(1, options.maxSampledPages ?? ESTIMATE_MAX_SAMPLED_PAGES);
	const samplePixelBudget = options.samplePixelBudget ?? ESTIMATE_SAMPLE_PIXEL_BUDGET;

	const normalized = pages
		.filter((page) => Number.isInteger(page.pageIndex) && page.pageIndex >= 0)
		.map((page): PlannedEstimationPage => {
			const { width, height } = getPageCanvasSize(page.size, ppi);
			return {
				pageIndex: page.pageIndex,
				width,
				height,
				pixels: width * height,
			};
		})
		.filter((page) => page.pixels > 0)
		.sort((a, b) => a.pageIndex - b.pageIndex);

	if (normalized.length === 0) {
		return { mode: 'all', totalPixels: 0, sampledPages: [], sampledPixels: 0 };
	}

	const totalPixels = normalized.reduce((sum, page) => sum + page.pixels, 0);
	if (normalized.length <= allPagesMaxCount || totalPixels <= allPagesMaxPixels) {
		return {
			mode: 'all',
			totalPixels,
			sampledPages: normalized,
			sampledPixels: totalPixels,
		};
	}

	const candidates: PlannedEstimationPage[] = [];
	const addCandidate = (page: PlannedEstimationPage | undefined) => {
		if (page && !candidates.some((candidate) => candidate.pageIndex === page.pageIndex)) {
			candidates.push(page);
		}
	};

	// Deterministic priority: first page, largest page, then stratified area quantiles.
	addCandidate(normalized[0]);
	let largest = normalized[0];
	for (const page of normalized) {
		if (page.pixels > largest.pixels) {
			largest = page;
		}
	}
	addCandidate(largest);

	for (let slot = 1; slot <= maxSampledPages; slot++) {
		const fraction = slot / (maxSampledPages + 1);
		addCandidate(findPageAtCumulativePixels(normalized, totalPixels * fraction));
	}
	// If quantile targets collided with already-selected pages, fill remaining slots
	// with the largest remaining pages deterministically.
	const byArea = [...normalized].sort((a, b) => {
		if (b.pixels !== a.pixels) {
			return b.pixels - a.pixels;
		}
		return a.pageIndex - b.pageIndex;
	});
	for (const page of byArea) {
		addCandidate(page);
	}

	const sampledPages: PlannedEstimationPage[] = [];
	let sampledPixels = 0;
	for (const page of candidates) {
		if (sampledPages.length >= maxSampledPages) {
			break;
		}
		// Always sample at least one page, even if a single page exceeds the budget.
		const exceedsBudget =
			sampledPages.length > 0 && sampledPixels + page.pixels > samplePixelBudget;
		if (exceedsBudget) {
			continue;
		}
		sampledPages.push(page);
		sampledPixels += page.pixels;
	}
	sampledPages.sort((a, b) => a.pageIndex - b.pageIndex);

	return {
		mode: 'sampled',
		totalPixels,
		sampledPages,
		sampledPixels,
	};
};

/**
 * Estimates the total encoded size of the selected pages by rendering and encoding
 * actual pages with the selected PPI and format. Returns null when estimation cannot
 * run (invalid input/limits or a rendering/encoding failure) so callers can keep their
 * heuristic estimate. Throws an AbortError when cancelled.
 */
export const estimateDocumentSize = async (
	options: EstimateDocumentSizeOptions,
): Promise<ContentSizeEstimate | null> => {
	const { source, ppi, format, signal } = options;
	throwIfAborted(signal);

	if (!Number.isFinite(ppi) || ppi <= 0) {
		return null;
	}

	const selectedIndices = [...new Set(options.selectedIndices)]
		.filter((index) => Number.isInteger(index) && index >= 0 && index < source.pageCount)
		.sort((a, b) => a - b);
	if (selectedIndices.length === 0) {
		return null;
	}

	let pages: EstimationPageInput[];
	try {
		pages = selectedIndices.map((pageIndex) => ({
			pageIndex,
			size: source.getPageSize(pageIndex),
		}));
	} catch {
		return null;
	}

	if (options.limits) {
		const limitResult = checkPixelLimits(
			pages.map((page) => page.size),
			ppi,
			options.limits,
		);
		if (limitResult.perPageViolations.length > 0 || limitResult.overTotalLimit) {
			return null;
		}
	}

	const plan = planDocumentSizeEstimation(pages, ppi, options.sampling);
	if (plan.sampledPages.length === 0) {
		return null;
	}

	let sampledBytes = 0;
	let sampledPixels = 0;
	const sampledPageIndices: number[] = [];

	for (let i = 0; i < plan.sampledPages.length; i++) {
		throwIfAborted(signal);
		const page = plan.sampledPages[i];
		let encoded;
		try {
			encoded = await renderAndEncodePage({
				source,
				pageIndex: page.pageIndex,
				ppi,
				format,
				signal,
				includeDataUrl: false,
			});
		} catch (error) {
			if (isAbortError(error) || signal?.aborted) {
				throw createAbortError();
			}
			// Estimator failures fall back to the heuristic in the caller.
			return null;
		}

		throwIfAborted(signal);
		sampledBytes += encoded.bytes;
		sampledPixels += encoded.pixels;
		sampledPageIndices.push(page.pageIndex);

		if (i + 1 < plan.sampledPages.length) {
			await yieldToEventLoop();
		}
	}

	throwIfAborted(signal);
	if (sampledPixels <= 0) {
		return null;
	}

	const estimatedBytes =
		plan.mode === 'all'
			? sampledBytes
			: Math.round((sampledBytes / sampledPixels) * plan.totalPixels);

	return {
		estimatedBytes,
		totalPixels: plan.totalPixels,
		sampledPixels,
		sampledPageIndices,
		mode: plan.mode,
	};
};
