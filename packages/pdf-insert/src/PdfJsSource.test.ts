import { PdfInsertError } from './PdfSource';
import PdfJsSource, { PdfJsLib } from './PdfJsSource';

interface FakePage {
	getViewport: jest.Mock;
	cleanup: jest.Mock;
	render: jest.Mock;
}

const makeFakePdfjs = (
	options: {
		numPages?: number;
		pageSize?: { width: number; height: number };
		password?: boolean;
	} = {},
) => {
	const numPages = options.numPages ?? 2;
	const pageSize = options.pageSize ?? { width: 612, height: 792 };
	const pages: FakePage[] = [];
	const renderCalls: any[] = [];
	const docDestroy = jest.fn(async () => {});
	const loadingTaskDestroy = jest.fn(async () => {});

	const getPage = jest.fn(async (_pageNumber: number) => {
		const page: FakePage = {
			getViewport: jest.fn(({ scale }: { scale: number }) => ({
				width: pageSize.width * scale,
				height: pageSize.height * scale,
			})),
			cleanup: jest.fn(),
			render: jest.fn((params: any) => {
				renderCalls.push(params);
				return {
					promise: Promise.resolve(),
					cancel: jest.fn(),
				};
			}),
		};
		pages.push(page);
		return page;
	});

	const doc = {
		numPages,
		getPage,
		destroy: docDestroy,
	};

	const loadingTask = {
		promise: options.password
			? Promise.reject(Object.assign(new Error('Password required'), { name: 'PasswordException' }))
			: Promise.resolve(doc),
		destroy: loadingTaskDestroy,
	};

	const pdfjsLib = {
		GlobalWorkerOptions: {
			workerSrc: '',
			workerPort: null,
		},
		AnnotationMode: {
			ENABLE: 1,
			ENABLE_STORAGE: 2,
		},
		getDocument: jest.fn(() => loadingTask),
		version: '5.7.284',
	} as unknown as PdfJsLib;

	return {
		pdfjsLib,
		getPage,
		docDestroy,
		loadingTaskDestroy,
		pages,
		renderCalls,
	};
};

const makeFile = (name = 'test.pdf', type = 'application/pdf') => {
	return {
		name,
		type,
		arrayBuffer: async () => new Uint8Array([37, 80, 68, 70]).buffer,
	} as unknown as File;
};

describe('PdfJsSource', () => {
	test('requires a pdf.js worker', async () => {
		const fake = makeFakePdfjs();
		await expect(PdfJsSource.open(makeFile(), { pdfjsLib: fake.pdfjsLib })).rejects.toMatchObject({
			code: 'workerMissing',
		});
		expect((fake.pdfjsLib as any).getDocument).not.toHaveBeenCalled();
	});

	test('rejects non-PDF files', async () => {
		const fake = makeFakePdfjs();
		await expect(
			PdfJsSource.open(makeFile('image.png', 'image/png'), {
				pdfjsLib: fake.pdfjsLib,
				workerSrc: '/worker.js',
			}),
		).rejects.toMatchObject({ code: 'notPdf' });
	});

	test('loads a document and reports page sizes in PDF points', async () => {
		const fake = makeFakePdfjs({ numPages: 2 });
		const source = await PdfJsSource.open(makeFile(), {
			pdfjsLib: fake.pdfjsLib,
			workerSrc: '/pdf.worker.min.mjs',
			cMapUrl: '/cmaps/',
			standardFontDataUrl: '/standard_fonts/',
		});

		expect((fake.pdfjsLib as any).GlobalWorkerOptions.workerSrc).toBe('/pdf.worker.min.mjs');
		expect((fake.pdfjsLib as any).getDocument).toHaveBeenCalledWith(
			expect.objectContaining({
				cMapUrl: '/cmaps/',
				cMapPacked: true,
				standardFontDataUrl: '/standard_fonts/',
			}),
		);
		const init = (fake.pdfjsLib as any).getDocument.mock.calls[0][0];
		expect(init.data).toBeInstanceOf(Uint8Array);

		expect(source.pageCount).toBe(2);
		expect(source.getPageSize(0)).toEqual({ width: 612, height: 792 });
		expect(source.getPageSize(1)).toEqual({ width: 612, height: 792 });

		source.destroy();
		expect(fake.docDestroy).toHaveBeenCalled();
	});

	test('reports encrypted PDFs', async () => {
		const fake = makeFakePdfjs({ password: true });
		await expect(
			PdfJsSource.open(makeFile(), {
				pdfjsLib: fake.pdfjsLib,
				workerSrc: '/worker.js',
			}),
		).rejects.toMatchObject({ code: 'encrypted' });
	});

	test('renders with print intent, annotations, and white background', async () => {
		const fake = makeFakePdfjs({ numPages: 1 });
		const source = await PdfJsSource.open(makeFile(), {
			pdfjsLib: fake.pdfjsLib,
			workerSrc: '/worker.js',
		});

		const canvas = document.createElement('canvas');
		canvas.width = 612;
		canvas.height = 792;
		const context = {} as CanvasRenderingContext2D;
		canvas.getContext = jest.fn(() => context) as unknown as typeof canvas.getContext;

		await source.renderPage(0, 1, canvas, {});
		expect(fake.renderCalls).toHaveLength(1);
		expect(fake.renderCalls[0]).toMatchObject({
			canvas: null,
			canvasContext: context,
			intent: 'print',
			annotationMode: 2,
			background: 'white',
		});
		expect(fake.pages[0].cleanup).toHaveBeenCalled();
	});

	test('cancels rendering on abort', async () => {
		const fake = makeFakePdfjs({ numPages: 1 });
		const source = await PdfJsSource.open(makeFile(), {
			pdfjsLib: fake.pdfjsLib,
			workerSrc: '/worker.js',
		});

		let resolveRender!: () => void;
		let resolveRenderStarted!: () => void;
		const renderStarted = new Promise<void>((resolve) => {
			resolveRenderStarted = resolve;
		});
		const cancel = jest.fn();
		const getPage = fake.getPage;
		getPage.mockImplementationOnce(async () => ({
			getViewport: jest.fn(() => ({ width: 612, height: 792 })),
			cleanup: jest.fn(),
			render: jest.fn(() => {
				resolveRenderStarted();
				return {
					promise: new Promise<void>((resolve) => {
						resolveRender = resolve;
					}),
					cancel,
				};
			}),
		}));

		const canvas = document.createElement('canvas');
		canvas.getContext = jest.fn(() => ({})) as unknown as typeof canvas.getContext;
		const controller = new AbortController();
		const renderPromise = source.renderPage(0, 1, canvas, { signal: controller.signal });
		await renderStarted;
		controller.abort();
		expect(cancel).toHaveBeenCalled();
		resolveRender();
		await expect(renderPromise).rejects.toMatchObject({ name: 'AbortError' });
	});

	test('constructs PdfInsertError for missing worker', async () => {
		const fake = makeFakePdfjs();
		try {
			await PdfJsSource.open(makeFile(), { pdfjsLib: fake.pdfjsLib });
			throw new Error('Expected open to reject');
		} catch (error) {
			expect(error).toBeInstanceOf(PdfInsertError);
		}
	});
});
