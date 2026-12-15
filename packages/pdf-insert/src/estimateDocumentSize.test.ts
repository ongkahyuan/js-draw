import {
	ESTIMATE_ALL_PAGES_MAX_COUNT,
	ESTIMATE_ALL_PAGES_MAX_PIXELS,
	ESTIMATE_MAX_SAMPLED_PAGES,
	ESTIMATE_SAMPLE_PIXEL_BUDGET,
	estimateDocumentSize,
	planDocumentSizeEstimation,
} from './estimateDocumentSize';
import { getPageCanvasSize, PdfPageSize } from './layout';
import { PdfSource } from './PdfSource';

// eslint-disable-next-line @typescript-eslint/unbound-method
const originalToBlob = HTMLCanvasElement.prototype.toBlob;
// eslint-disable-next-line @typescript-eslint/unbound-method
const originalGetContext = HTMLCanvasElement.prototype.getContext;

const A4_PAGE: PdfPageSize = { width: 612, height: 792 };

const makeSource = (
	pages: readonly PdfPageSize[],
	options: {
		readonly bytesByIndex?: Readonly<Record<number, number>>;
		readonly onRender?: (
			index: number,
			scale: number,
			canvas: HTMLCanvasElement,
			renderOptions: { signal?: AbortSignal },
		) => Promise<void> | void;
	} = {},
) => {
	const renderPage = jest.fn(
		async (
			index: number,
			scale: number,
			canvas: HTMLCanvasElement,
			renderOptions: { signal?: AbortSignal },
		) => {
			const bytes = options.bytesByIndex?.[index];
			if (bytes !== undefined) {
				canvas.dataset.encodedBytes = `${bytes}`;
			}
			await options.onRender?.(index, scale, canvas, renderOptions);
		},
	);
	const source: PdfSource = {
		pageCount: pages.length,
		getPageSize: jest.fn((index: number) => pages[index]),
		renderPage,
		destroy: jest.fn(),
	};
	return { source, renderPage };
};

describe('estimateDocumentSize', () => {
	let encodedFormats: string[] = [];

	beforeEach(() => {
		jest.useRealTimers();
		encodedFormats = [];
		HTMLCanvasElement.prototype.getContext = jest.fn(
			() => ({}) as CanvasRenderingContext2D,
		) as unknown as typeof HTMLCanvasElement.prototype.getContext;
		HTMLCanvasElement.prototype.toBlob = jest.fn(function (
			this: HTMLCanvasElement,
			callback: BlobCallback,
			type?: string,
		) {
			const format = type ?? 'image/png';
			encodedFormats.push(format);
			const encodedBytes = this.dataset.encodedBytes;
			const size = encodedBytes !== undefined ? Number(encodedBytes) : this.width * this.height;
			const blob = new Blob(['x'], { type: format });
			Object.defineProperty(blob, 'size', { value: size });
			callback(blob);
		}) as unknown as typeof HTMLCanvasElement.prototype.toBlob;
	});

	afterAll(() => {
		HTMLCanvasElement.prototype.toBlob = originalToBlob;
		HTMLCanvasElement.prototype.getContext = originalGetContext;
	});

	test('renders all selected pages for small selections and sums encoded bytes', async () => {
		const pages = [
			{ width: 612, height: 792 },
			{ width: 306, height: 396 },
		];
		const { source, renderPage } = makeSource(pages, {
			bytesByIndex: { 0: 1234, 1: 5678 },
		});

		const estimate = await estimateDocumentSize({
			source,
			selectedIndices: [0, 1],
			ppi: 72,
			format: 'image/jpeg',
		});

		const firstSize = getPageCanvasSize(pages[0], 72);
		const secondSize = getPageCanvasSize(pages[1], 72);
		const totalPixels = firstSize.width * firstSize.height + secondSize.width * secondSize.height;
		expect(estimate).toEqual({
			estimatedBytes: 1234 + 5678,
			totalPixels,
			sampledPixels: totalPixels,
			sampledPageIndices: [0, 1],
			mode: 'all',
		});
		expect(renderPage).toHaveBeenCalledTimes(2);
		expect(renderPage.mock.calls[0][1]).toBeCloseTo(72 / 72);
		expect(renderPage.mock.calls[0][2].width).toBe(0);
		expect(renderPage.mock.calls[1][2].width).toBe(0);
		expect(encodedFormats).toEqual(['image/jpeg', 'image/jpeg']);
	});

	test('uses the selected PPI and format and renders only selected pages', async () => {
		const { source, renderPage } = makeSource([A4_PAGE, A4_PAGE, A4_PAGE], {
			bytesByIndex: { 0: 100, 1: 999, 2: 200 },
		});

		const estimate = await estimateDocumentSize({
			source,
			selectedIndices: [0, 2],
			ppi: 150,
			format: 'image/webp',
		});

		const canvasSize = getPageCanvasSize(A4_PAGE, 150);
		const pagePixels = canvasSize.width * canvasSize.height;
		expect(estimate).toEqual({
			estimatedBytes: 300,
			totalPixels: pagePixels * 2,
			sampledPixels: pagePixels * 2,
			sampledPageIndices: [0, 2],
			mode: 'all',
		});
		expect(renderPage).toHaveBeenCalledTimes(2);
		expect(renderPage.mock.calls.map((call) => call[0])).toEqual([0, 2]);
		expect(renderPage.mock.calls[0][1]).toBeCloseTo(150 / 72);
		expect(encodedFormats).toEqual(['image/webp', 'image/webp']);
	});

	test('renders all pages when pixel area is small even if page count is above the count threshold', async () => {
		const pages = Array.from({ length: 5 }, () => A4_PAGE);
		const { source, renderPage } = makeSource(pages, {
			bytesByIndex: { 0: 10, 1: 20, 2: 30, 3: 40, 4: 50 },
		});

		const estimate = await estimateDocumentSize({
			source,
			selectedIndices: [0, 1, 2, 3, 4],
			ppi: 72,
			format: 'image/png',
		});

		expect(estimate?.mode).toBe('all');
		expect(estimate?.estimatedBytes).toBe(150);
		expect(renderPage).toHaveBeenCalledTimes(5);
	});

	test('uses all-pages mode for at most the count threshold even above the pixel threshold', () => {
		const largePage = { width: 2448, height: 3168 };
		const pages = Array.from({ length: ESTIMATE_ALL_PAGES_MAX_COUNT }, (_, pageIndex) => ({
			pageIndex,
			size: largePage,
		}));
		const { width, height } = getPageCanvasSize(largePage, 144);
		expect(width * height * pages.length).toBeGreaterThan(ESTIMATE_ALL_PAGES_MAX_PIXELS);

		const plan = planDocumentSizeEstimation(pages, 144);
		expect(plan.mode).toBe('all');
		expect(plan.sampledPages).toHaveLength(ESTIMATE_ALL_PAGES_MAX_COUNT);
	});

	test('uses sampled mode deterministically and extrapolates from sampled bytes per pixel', async () => {
		const pages = Array.from({ length: 10 }, () => A4_PAGE);
		const bytesByIndex: Record<number, number> = {};
		for (let index = 0; index < pages.length; index++) {
			bytesByIndex[index] = 5000 + index;
		}
		const { source, renderPage } = makeSource(pages, { bytesByIndex });

		const plan = planDocumentSizeEstimation(
			pages.map((size, pageIndex) => ({ pageIndex, size })),
			150,
		);
		expect(plan.mode).toBe('sampled');
		expect(plan.sampledPages.map((page) => page.pageIndex)).toEqual([0, 2, 4]);
		expect(plan.sampledPages.length).toBeLessThanOrEqual(ESTIMATE_MAX_SAMPLED_PAGES);
		expect(plan.sampledPixels).toBeLessThanOrEqual(ESTIMATE_SAMPLE_PIXEL_BUDGET);

		const canvasSize = getPageCanvasSize(A4_PAGE, 150);
		const pagePixels = canvasSize.width * canvasSize.height;
		const sampledIndices = [0, 2, 4];
		const sampledBytes = sampledIndices.reduce((sum, index) => sum + bytesByIndex[index], 0);
		const sampledPixels = pagePixels * sampledIndices.length;
		const totalPixels = pagePixels * pages.length;
		const expectedBytes = Math.round((sampledBytes / sampledPixels) * totalPixels);

		const estimate = await estimateDocumentSize({
			source,
			selectedIndices: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9],
			ppi: 150,
			format: 'image/png',
		});

		expect(estimate).toEqual({
			estimatedBytes: expectedBytes,
			totalPixels,
			sampledPixels,
			sampledPageIndices: sampledIndices,
			mode: 'sampled',
		});
		expect(renderPage).toHaveBeenCalledTimes(sampledIndices.length);
		expect(renderPage.mock.calls.map((call) => call[0])).toEqual(sampledIndices);
	});

	test('deterministic sampling includes the first and largest selected pages', () => {
		const normalPage = { width: 612, height: 792 };
		const largePage = { width: 1224, height: 792 };
		const pages = [normalPage, normalPage, largePage, normalPage].map((size, pageIndex) => ({
			pageIndex,
			size,
		}));

		const firstPlan = planDocumentSizeEstimation(pages, 150);
		const secondPlan = planDocumentSizeEstimation(pages, 150);

		expect(firstPlan.mode).toBe('sampled');
		expect(firstPlan.sampledPages.map((page) => page.pageIndex)).toEqual([0, 2]);
		expect(secondPlan).toEqual(firstPlan);
		expect(firstPlan.sampledPixels).toBeLessThanOrEqual(ESTIMATE_SAMPLE_PIXEL_BUDGET);
	});

	test('sampling respects the pixel budget but always samples at least one valid page', () => {
		const pages = Array.from({ length: 5 }, (_, pageIndex) => ({
			pageIndex,
			size: A4_PAGE,
		}));

		const singlePagePlan = planDocumentSizeEstimation(pages, 150, {
			samplePixelBudget: 100,
		});
		expect(singlePagePlan.mode).toBe('sampled');
		expect(singlePagePlan.sampledPages).toHaveLength(1);
		expect(singlePagePlan.sampledPages[0].pageIndex).toBe(0);

		const threePagePlan = planDocumentSizeEstimation(pages, 150, {
			samplePixelBudget: 10_000_000,
		});
		expect(threePagePlan.sampledPages).toHaveLength(ESTIMATE_MAX_SAMPLED_PAGES);
		expect(threePagePlan.sampledPixels).toBeLessThanOrEqual(10_000_000);
	});

	test('does not render pages when pixel limits are invalid', async () => {
		const { source, renderPage } = makeSource([A4_PAGE, A4_PAGE]);

		const estimate = await estimateDocumentSize({
			source,
			selectedIndices: [0, 1],
			ppi: 150,
			format: 'image/png',
			limits: {
				maxPixelsPerPage: 100,
				maxTotalPixels: 1_000_000_000,
			},
		});

		expect(estimate).toBeNull();
		expect(renderPage).not.toHaveBeenCalled();
	});

	test('returns null without rendering when there are no selected pages', async () => {
		const { source, renderPage } = makeSource([A4_PAGE]);

		const estimate = await estimateDocumentSize({
			source,
			selectedIndices: [],
			ppi: 150,
			format: 'image/png',
		});

		expect(estimate).toBeNull();
		expect(renderPage).not.toHaveBeenCalled();
	});

	test('aborts without rendering when already cancelled', async () => {
		const controller = new AbortController();
		controller.abort();
		const { source, renderPage } = makeSource([A4_PAGE]);

		await expect(
			estimateDocumentSize({
				source,
				selectedIndices: [0],
				ppi: 150,
				format: 'image/png',
				signal: controller.signal,
			}),
		).rejects.toMatchObject({ name: 'AbortError' });
		expect(renderPage).not.toHaveBeenCalled();
	});

	test('aborts during rendering and stops rendering further pages', async () => {
		const controller = new AbortController();
		const rendered: number[] = [];
		const { source, renderPage } = makeSource([A4_PAGE, A4_PAGE, A4_PAGE], {
			onRender: (index) => {
				rendered.push(index);
				if (index === 0) {
					controller.abort();
				}
			},
		});

		await expect(
			estimateDocumentSize({
				source,
				selectedIndices: [0, 1, 2],
				ppi: 72,
				format: 'image/png',
				signal: controller.signal,
			}),
		).rejects.toMatchObject({ name: 'AbortError' });
		expect(renderPage).toHaveBeenCalledTimes(1);
		expect(rendered).toEqual([0]);
	});

	test('releases the canvas and returns null when rendering fails', async () => {
		const canvases: HTMLCanvasElement[] = [];
		const { source, renderPage } = makeSource([A4_PAGE, A4_PAGE], {
			onRender: (index, _scale, canvas) => {
				canvases.push(canvas);
				if (index === 0) {
					throw new Error('Render exploded');
				}
			},
		});

		const estimate = await estimateDocumentSize({
			source,
			selectedIndices: [0, 1],
			ppi: 72,
			format: 'image/png',
		});

		expect(estimate).toBeNull();
		expect(renderPage).toHaveBeenCalledTimes(1);
		expect(canvases[0].width).toBe(0);
		expect(canvases[0].height).toBe(0);
	});

	test('returns null when encoding fails', async () => {
		HTMLCanvasElement.prototype.toBlob = jest.fn((callback: BlobCallback) => {
			callback(null);
		}) as unknown as typeof HTMLCanvasElement.prototype.toBlob;
		const { source } = makeSource([A4_PAGE]);

		const estimate = await estimateDocumentSize({
			source,
			selectedIndices: [0],
			ppi: 150,
			format: 'image/png',
		});

		expect(estimate).toBeNull();
	});
});
