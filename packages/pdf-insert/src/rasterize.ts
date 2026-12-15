import { ImageComponent } from 'js-draw';
import { PdfInsertLocalization, mergePdfInsertLocalization } from './localization';
import { computeDocumentLayout } from './layout';
import { DEFAULT_OUTPUT_FORMAT, OutputImageFormat } from './outputFormat';
import {
	createAbortError,
	getErrorMessage,
	isAbortError,
	PdfInsertError,
	PdfSource,
} from './PdfSource';
import { renderAndEncodePage, throwIfAborted, yieldToEventLoop } from './renderAndEncode';

export interface RasterizeSelectedPagesOptions {
	readonly source: PdfSource;
	readonly selectedIndices: readonly number[];
	readonly ppi: number;
	readonly pageGap?: number;
	readonly format?: OutputImageFormat;
	readonly filename: string;
	readonly localization?: Partial<PdfInsertLocalization>;
	readonly signal?: AbortSignal;
	/** Called with the 1-based page number currently being rendered. */
	readonly onProgress?: (pageNumber: number, totalPages: number) => void;
}

/**
 * Renders the selected PDF pages to raster images and builds one {@link ImageComponent}
 * per page. Either all pages are returned or an error is thrown — no partial results.
 */
export const rasterizeSelectedPages = async (
	options: RasterizeSelectedPagesOptions,
): Promise<ImageComponent[]> => {
	const { source, ppi, filename, signal } = options;
	const pageGap = options.pageGap ?? 12;
	const format = options.format ?? DEFAULT_OUTPUT_FORMAT;
	const localization = mergePdfInsertLocalization(options.localization);

	const selectedIndices = [...options.selectedIndices].sort((a, b) => a - b);
	if (selectedIndices.length === 0) {
		return [];
	}

	const layout = computeDocumentLayout(
		selectedIndices.map((pageIndex) => ({
			pageIndex,
			size: source.getPageSize(pageIndex),
		})),
		ppi,
		pageGap,
	);

	const components: ImageComponent[] = [];
	const totalPages = layout.pages.length;

	for (let i = 0; i < layout.pages.length; i++) {
		throwIfAborted(signal);
		const pageLayout = layout.pages[i];
		const pageIndex = pageLayout.pageIndex;
		const pageNumber = pageIndex + 1;

		options.onProgress?.(pageNumber, totalPages);

		const encodedPage = await renderAndEncodePage({
			source,
			pageIndex,
			ppi,
			format,
			signal,
			includeDataUrl: true,
		});
		const dataUrl = encodedPage.dataUrl;
		if (!dataUrl) {
			throw new PdfInsertError('encodeFailed', `Failed to encode page as ${format}.`, {
				pageIndex,
			});
		}

		throwIfAborted(signal);

		const label = localization.pageDescription(pageNumber, source.pageCount, filename);
		const image = new Image();
		image.src = dataUrl;
		image.width = pageLayout.canvasWidth;
		image.height = pageLayout.canvasHeight;
		image.setAttribute('alt', label);

		try {
			const component = await ImageComponent.fromImage(image, pageLayout.transform);
			components.push(component);
		} catch (error) {
			if (isAbortError(error) || signal?.aborted) {
				throw createAbortError();
			}
			throw new PdfInsertError(
				'renderFailed',
				getErrorMessage(error) || 'Failed to decode rendered page.',
				{ pageIndex, cause: error },
			);
		}

		if (i + 1 < layout.pages.length) {
			await yieldToEventLoop();
		}
	}

	return components;
};
