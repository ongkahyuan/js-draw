import { ImageComponent } from 'js-draw';
import { Vec2 } from '@js-draw/math';
import { PdfInsertError, PdfSource } from './PdfSource';
import { rasterizeSelectedPages } from './rasterize';

class MockImage {
	public src = '';
	public width = 0;
	public height = 0;
	public alt = '';
	public complete = true;
	private attributes = new Map<string, string>();

	public setAttribute(name: string, value: string) {
		this.attributes.set(name, value);
		if (name === 'alt') {
			this.alt = value;
		}
	}

	public getAttribute(name: string) {
		return this.attributes.get(name) ?? null;
	}
}

const originalImage = globalThis.Image;
// eslint-disable-next-line @typescript-eslint/unbound-method
const originalGetContext = HTMLCanvasElement.prototype.getContext;
// eslint-disable-next-line @typescript-eslint/unbound-method
const originalToBlob = HTMLCanvasElement.prototype.toBlob;

const makeSource = (
	pages: { width: number; height: number }[],
	renderPageImplementation?: (
		index: number,
		scale: number,
		canvas: HTMLCanvasElement,
		options: { signal?: AbortSignal },
	) => Promise<void>,
) => {
	const renderPage = jest.fn(
		renderPageImplementation ??
			(async () => {
				// Nothing to draw in tests.
			}),
	);
	const source: PdfSource = {
		pageCount: pages.length,
		getPageSize: jest.fn((index: number) => pages[index]),
		renderPage,
		destroy: jest.fn(),
	};
	return { source, renderPage };
};

describe('rasterizeSelectedPages', () => {
	beforeEach(() => {
		jest.useRealTimers();
		globalThis.Image = MockImage as unknown as typeof Image;
		HTMLCanvasElement.prototype.getContext = jest.fn(
			() => ({}) as CanvasRenderingContext2D,
		) as unknown as typeof HTMLCanvasElement.prototype.getContext;
		HTMLCanvasElement.prototype.toBlob = jest.fn(function (
			this: HTMLCanvasElement,
			callback: BlobCallback,
			type?: string,
		) {
			const mime = type ?? 'image/png';
			const blob = new Blob([`${this.width}x${this.height}`], { type: mime });
			Object.defineProperty(blob, 'size', {
				value: `${this.width}x${this.height}`.length,
			});
			callback(blob);
		}) as unknown as typeof HTMLCanvasElement.prototype.toBlob;
	});

	afterAll(() => {
		globalThis.Image = originalImage;
		HTMLCanvasElement.prototype.getContext = originalGetContext;
		HTMLCanvasElement.prototype.toBlob = originalToBlob;
	});

	test('creates one ImageComponent per selected page with transforms and labels', async () => {
		const pages = [
			{ width: 612, height: 792 },
			{ width: 306, height: 396 },
		];
		const { source, renderPage } = makeSource(pages);
		const components = await rasterizeSelectedPages({
			source,
			selectedIndices: [0, 1],
			ppi: 150,
			pageGap: 12,
			filename: 'test.pdf',
		});

		expect(components).toHaveLength(2);
		expect(components[0]).toBeInstanceOf(ImageComponent);
		expect(components[1]).toBeInstanceOf(ImageComponent);
		expect(components[0].getAltText()).toBe('Page 1 of test.pdf');
		expect(components[1].getAltText()).toBe('Page 2 of test.pdf');
		expect(components[0].getURL()).toBe('data:image/png;base64,MTI3NXgxNjUw');
		expect(components[1].getURL()).toBe('data:image/png;base64,NjM4eDgyNQ==');

		expect(renderPage).toHaveBeenCalledTimes(2);
		expect(renderPage.mock.calls[0][1]).toBeCloseTo(150 / 72);
		const firstCanvas = renderPage.mock.calls[0][2];
		expect(firstCanvas.width).toBe(0); // Canvas was released after encoding.

		const secondStart = components[1].getTransformation().transformVec2(Vec2.of(0, 0));
		expect(secondStart.x).toBeCloseTo(153);
		expect(secondStart.y).toBeCloseTo(792 + 12);
	});

	test('encodes pages using the requested output format', async () => {
		const { source } = makeSource([{ width: 612, height: 792 }]);
		const components = await rasterizeSelectedPages({
			source,
			selectedIndices: [0],
			ppi: 72,
			format: 'image/webp',
			filename: 'test.pdf',
		});
		expect(components[0].getURL()).toBe('data:image/webp;base64,NjEyeDc5Mg==');
	});

	test('is all-or-nothing when rendering a page fails', async () => {
		const pages = [
			{ width: 612, height: 792 },
			{ width: 612, height: 792 },
		];
		const { source, renderPage } = makeSource(pages, async (index) => {
			if (index === 1) {
				throw new Error('Render exploded');
			}
		});

		await expect(
			rasterizeSelectedPages({
				source,
				selectedIndices: [0, 1],
				ppi: 150,
				filename: 'test.pdf',
			}),
		).rejects.toMatchObject({
			code: 'renderFailed',
			pageIndex: 1,
		});
		expect(renderPage).toHaveBeenCalledTimes(2);
	});

	test('reports page-specific encoding failures', async () => {
		HTMLCanvasElement.prototype.toBlob = jest.fn(() => {
			throw new Error('Too large');
		}) as unknown as typeof HTMLCanvasElement.prototype.toBlob;
		const { source } = makeSource([{ width: 612, height: 792 }]);

		await expect(
			rasterizeSelectedPages({
				source,
				selectedIndices: [0],
				ppi: 150,
				filename: 'test.pdf',
			}),
		).rejects.toBeInstanceOf(PdfInsertError);
		await expect(
			rasterizeSelectedPages({
				source,
				selectedIndices: [0],
				ppi: 150,
				filename: 'test.pdf',
			}),
		).rejects.toMatchObject({ code: 'encodeFailed', pageIndex: 0 });
	});

	test('abort stops rendering further pages', async () => {
		const pages = [
			{ width: 612, height: 792 },
			{ width: 612, height: 792 },
		];
		const controller = new AbortController();
		const { source, renderPage } = makeSource(pages, async (index) => {
			if (index === 0) {
				controller.abort();
			}
		});

		await expect(
			rasterizeSelectedPages({
				source,
				selectedIndices: [0, 1],
				ppi: 150,
				filename: 'test.pdf',
				signal: controller.signal,
			}),
		).rejects.toMatchObject({ name: 'AbortError' });
		expect(renderPage).toHaveBeenCalledTimes(1);
	});

	test('reports progress for each rendered page', async () => {
		const progress: number[] = [];
		const { source } = makeSource([
			{ width: 612, height: 792 },
			{ width: 612, height: 792 },
		]);
		await rasterizeSelectedPages({
			source,
			selectedIndices: [0, 1],
			ppi: 72,
			filename: 'test.pdf',
			onProgress: (pageNumber) => progress.push(pageNumber),
		});
		expect(progress).toEqual([1, 2]);
	});
});
