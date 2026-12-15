import { Editor, getLocalizationTable, ImageComponent, RenderingMode } from 'js-draw';
import { InsertPdfWidget } from './InsertPdfWidget';
import { OutputImageFormat } from './outputFormat';
import { PdfJsLib } from './PdfJsSource';

// Deterministic bytes-per-pixel values used by the mocked canvas encoder in tests.
const TEST_BYTES_PER_PIXEL: Readonly<Record<OutputImageFormat, number>> = {
	'image/png': 1,
	'image/jpeg': 0.15,
	'image/webp': 0.1,
};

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

const waitFor = async (condition: () => boolean, maxIterations = 200) => {
	for (let i = 0; i < maxIterations; i++) {
		if (condition()) {
			return;
		}
		await new Promise((resolve) => setTimeout(resolve, 5));
	}
	throw new Error('Timed out waiting for condition.');
};

const makeFakePdfjs = () => {
	const pageSize = { width: 612, height: 792 };
	const page = {
		getViewport: jest.fn(({ scale }: { scale: number }) => ({
			width: pageSize.width * scale,
			height: pageSize.height * scale,
		})),
		cleanup: jest.fn(),
		render: jest.fn(() => ({
			promise: Promise.resolve(),
			cancel: jest.fn(),
		})),
	};
	const doc = {
		numPages: 2,
		getPage: jest.fn(async () => page),
		destroy: jest.fn(async () => {}),
	};
	const loadingTask = {
		promise: Promise.resolve(doc),
		destroy: jest.fn(async () => {}),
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
	return { pdfjsLib, doc, page };
};

const makeFakeFile = (name = 'test.pdf') => {
	return {
		name,
		type: 'application/pdf',
		arrayBuffer: async () => new Uint8Array([37, 80, 68, 70]).buffer,
	} as unknown as File;
};

describe('InsertPdfWidget', () => {
	beforeEach(() => {
		jest.useRealTimers();
		document.body.replaceChildren();
		globalThis.Image = MockImage as unknown as typeof Image;
		HTMLCanvasElement.prototype.getContext = jest.fn(
			() => ({}) as CanvasRenderingContext2D,
		) as unknown as typeof HTMLCanvasElement.prototype.getContext;
		HTMLCanvasElement.prototype.toBlob = jest.fn(function (
			this: HTMLCanvasElement,
			callback: BlobCallback,
			type?: string,
		) {
			const format = (type ?? 'image/png') as OutputImageFormat;
			const bytes = Math.round(this.width * this.height * TEST_BYTES_PER_PIXEL[format]);
			const blob = new Blob([`${this.width}x${this.height}`], { type: format });
			Object.defineProperty(blob, 'size', { value: bytes });
			callback(blob);
		}) as unknown as typeof HTMLCanvasElement.prototype.toBlob;
	});

	afterAll(() => {
		globalThis.Image = originalImage;
		HTMLCanvasElement.prototype.getContext = originalGetContext;
		HTMLCanvasElement.prototype.toBlob = originalToBlob;
	});

	test('opens a modal, selects pages, changes PPI, and inserts one undo step', async () => {
		const editor = new Editor(document.body, {
			renderingMode: RenderingMode.DummyRenderer,
			localization: getLocalizationTable(['en']),
		});
		const toolbar = editor.addToolbar(false);
		const fake = makeFakePdfjs();
		const widget = new InsertPdfWidget(editor, {
			pdfjsLib: fake.pdfjsLib,
			workerSrc: '/pdf.worker.min.mjs',
			showPdfPicker: async () => [makeFakeFile()],
		});
		toolbar.addWidget(widget);

		const widgetButton = document.querySelector<HTMLElement>(
			'.toolbar-internalWidgetId--insert-pdf-widget .toolbar-button',
		);
		expect(widgetButton).not.toBeNull();
		widgetButton!.click();

		const getDialog = () => document.querySelector<HTMLDialogElement>('dialog.pdf-insert-dialog');
		expect(getDialog()).not.toBeNull();
		const dialog = getDialog()!;

		const fileInput = dialog.querySelector<HTMLInputElement>(
			'.pdf-insert-file-picker input.file-input',
		);
		expect(fileInput).not.toBeNull();
		expect(fileInput!.type).toBe('button');
		fileInput!.click();

		await waitFor(() => dialog.querySelectorAll('.pdf-insert-page').length === 2);
		expect(fake.pdfjsLib.GlobalWorkerOptions.workerSrc).toBe('/pdf.worker.min.mjs');
		expect(dialog.querySelectorAll('.pdf-insert-page')).toHaveLength(2);

		const filePicker = dialog.querySelector<HTMLElement>('.pdf-insert-file-picker')!;
		expect(
			filePicker.querySelector('.toolbar--file-input-container')?.classList.contains('-has-file'),
		).toBe(true);
		expect(filePicker.querySelector('.pdf-insert-selected-filename')?.textContent).toBe('test.pdf');
		expect(filePicker.querySelector('.pdf-insert-selected-file-hint')?.textContent).toBe(
			'Click or tap to choose another PDF',
		);
		const selectedCount = dialog.querySelector('.pdf-insert-selected-count');
		expect(selectedCount?.textContent).toBe('2 of 2 pages selected');

		const pageCards = [...dialog.querySelectorAll('.pdf-insert-page')];
		expect(pageCards[0].querySelector('.pdf-insert-page-pixels')?.textContent).toBe(
			'1275 × 1650 px',
		);
		const totalSizeView = dialog.querySelector<HTMLElement>('.pdf-insert-total-pixels')!;
		expect(totalSizeView.textContent).toBe('Estimating size…');
		await waitFor(() => totalSizeView.textContent?.includes('~4.2 MB') ?? false, 400);

		const ppiPreset150 = dialog.querySelector<HTMLButtonElement>(
			'.pdf-insert-ppi-preset[data-ppi="150"]',
		)!;
		expect(ppiPreset150.classList.contains('-selected')).toBe(true);
		expect(ppiPreset150.getAttribute('aria-pressed')).toBe('true');

		const formatInputs = [
			...dialog.querySelectorAll<HTMLInputElement>('.pdf-insert-format-option input'),
		];
		expect(formatInputs.map((input) => input.value)).toEqual([
			'image/webp',
			'image/png',
			'image/jpeg',
		]);
		const getFormatTooltip = (input: HTMLInputElement) => {
			const tooltipId = input.getAttribute('aria-describedby')!;
			return dialog.querySelector<HTMLElement>(`#${tooltipId}`)?.textContent;
		};
		expect(getFormatTooltip(formatInputs[2])).toBe('JPEG (Small size, okay quality)');
		expect(getFormatTooltip(formatInputs[0])).toBe('WebP (Small size, good quality)');
		expect(getFormatTooltip(formatInputs[1])).toBe('PNG (Lossless, larger size)');
		expect(formatInputs[2].closest('label')?.querySelector('[role="tooltip"]')).not.toBeNull();

		formatInputs[0].click();
		expect(totalSizeView.textContent).toBe('Estimating size…');
		await waitFor(() => totalSizeView.textContent?.includes('~0.4 MB') ?? false, 400);
		formatInputs[2].click();
		await waitFor(() => totalSizeView.textContent?.includes('~0.6 MB') ?? false, 400);
		formatInputs[1].click();
		await waitFor(() => totalSizeView.textContent?.includes('~4.2 MB') ?? false, 400);

		const checkboxes = [...dialog.querySelectorAll<HTMLInputElement>('.pdf-insert-page-checkbox')];
		expect(checkboxes.every((checkbox) => checkbox.checked)).toBe(true);

		// Deselect page 2.
		checkboxes[1].click();
		expect(checkboxes[1].checked).toBe(false);
		expect(selectedCount?.textContent).toBe('1 of 2 pages selected');
		expect(dialog.querySelectorAll('.pdf-insert-page')[1].classList.contains('-excluded')).toBe(
			true,
		);

		// Select none/all buttons.
		const insertButton = dialog.querySelector<HTMLButtonElement>('.pdf-insert-insert-button')!;
		dialog.querySelector<HTMLButtonElement>('.pdf-insert-select-none')!.click();
		expect(insertButton.disabled).toBe(true);
		expect(selectedCount?.textContent).toBe('0 of 2 pages selected');
		dialog.querySelector<HTMLButtonElement>('.pdf-insert-select-all')!.click();
		expect(insertButton.disabled).toBe(false);
		expect(selectedCount?.textContent).toBe('2 of 2 pages selected');

		// Change PPI to a preset.
		const ppiInput = dialog.querySelector<HTMLInputElement>('.pdf-insert-ppi-input')!;
		expect(ppiInput.value).toBe('150');
		const preset72 = dialog.querySelector<HTMLButtonElement>(
			'.pdf-insert-ppi-preset[data-ppi="72"]',
		)!;
		preset72.click();
		expect(ppiInput.value).toBe('72');
		expect(preset72.classList.contains('-selected')).toBe(true);
		expect(preset72.getAttribute('aria-pressed')).toBe('true');
		expect(ppiPreset150.classList.contains('-selected')).toBe(false);
		expect(ppiPreset150.getAttribute('aria-pressed')).toBe('false');
		await waitFor(() => totalSizeView.textContent?.includes('~1.0 MB') ?? false, 400);
		expect(dialog.querySelector('.pdf-insert-page-estimates')).toBeNull();
		expect(dialog.querySelector('.pdf-insert-page .pdf-insert-page-pixels')?.textContent).toBe(
			'612 × 792 px',
		);

		// Insert using JPEG to verify the selected format is passed through.
		const jpegFormat = dialog.querySelector<HTMLInputElement>(
			'.pdf-insert-format-option input[value="image/jpeg"]',
		)!;
		jpegFormat.click();
		await waitFor(() => totalSizeView.textContent?.includes('~0.1 MB') ?? false, 400);

		const undoBefore = editor.history.undoStackSize;
		insertButton.click();

		await waitFor(() => editor.image.getAllComponents().length === 2);
		await waitFor(() => getDialog() === null);

		const components = editor.image.getAllComponents();
		expect(components).toHaveLength(2);
		expect(components.every((component) => component instanceof ImageComponent)).toBe(true);
		expect(
			components.every((component) =>
				(component as ImageComponent).getURL().startsWith('data:image/jpeg;'),
			),
		).toBe(true);
		expect(
			components.map((component) => (component as ImageComponent).getAltText()).sort(),
		).toEqual(['Page 1 of test.pdf', 'Page 2 of test.pdf']);
		expect(editor.history.undoStackSize).toBe(undoBefore + 1);

		await editor.history.undo();
		await waitFor(() => editor.image.getAllComponents().length === 0);
	});

	test('updates the displayed size estimate from rendered page content after debounce', async () => {
		const editor = new Editor(document.body, {
			renderingMode: RenderingMode.DummyRenderer,
			localization: getLocalizationTable(['en']),
		});
		const toolbar = editor.addToolbar(false);
		const fake = makeFakePdfjs();
		const widget = new InsertPdfWidget(editor, {
			pdfjsLib: fake.pdfjsLib,
			workerSrc: '/pdf.worker.min.mjs',
			showPdfPicker: async () => [makeFakeFile()],
		});
		toolbar.addWidget(widget);

		document
			.querySelector<HTMLElement>('.toolbar-internalWidgetId--insert-pdf-widget .toolbar-button')!
			.click();
		const dialog = document.querySelector<HTMLDialogElement>('dialog.pdf-insert-dialog')!;
		dialog.querySelector<HTMLInputElement>('.pdf-insert-file-picker input.file-input')!.click();

		// Return content-aware encoded sizes that differ from the test defaults.
		HTMLCanvasElement.prototype.toBlob = jest.fn(function (
			this: HTMLCanvasElement,
			callback: BlobCallback,
			type?: string,
		) {
			const mime = type ?? 'image/png';
			const blob = new Blob([`${this.width}x${this.height}`], { type: mime });
			Object.defineProperty(blob, 'size', {
				value: Math.round((this.width * this.height) / 4),
			});
			callback(blob);
		}) as unknown as typeof HTMLCanvasElement.prototype.toBlob;

		await waitFor(() => dialog.querySelectorAll('.pdf-insert-page').length === 2);
		const totalSizeView = dialog.querySelector<HTMLElement>('.pdf-insert-total-pixels')!;
		expect(totalSizeView.textContent).toBe('Estimating size…');

		await waitFor(() => totalSizeView.textContent?.includes('~1.1 MB') ?? false, 400);
		expect(totalSizeView.textContent).toContain('~1.1 MB');

		// Selection changes re-estimate after the debounce.
		const checkboxes = [...dialog.querySelectorAll<HTMLInputElement>('.pdf-insert-page-checkbox')];
		checkboxes[1].click();
		expect(totalSizeView.textContent).toBe('Estimating size…');

		await waitFor(() => totalSizeView.textContent?.includes('~0.5 MB') ?? false, 400);
		expect(totalSizeView.textContent).toContain('~0.5 MB');

		// Toggling back to a previously estimated selection uses the cached result immediately.
		checkboxes[1].click();
		expect(totalSizeView.textContent).toContain('~1.1 MB');

		dialog.querySelector<HTMLButtonElement>('.pdf-insert-close-button')!.click();
	});

	test('shows the selected PDF file and allows choosing another', async () => {
		const editor = new Editor(document.body, {
			renderingMode: RenderingMode.DummyRenderer,
			localization: getLocalizationTable(['en']),
		});
		const toolbar = editor.addToolbar(false);
		const fake = makeFakePdfjs();
		let selectedFile = makeFakeFile('first.pdf');
		const showPdfPicker = jest.fn(async () => [selectedFile]);
		const widget = new InsertPdfWidget(editor, {
			pdfjsLib: fake.pdfjsLib,
			workerSrc: '/pdf.worker.min.mjs',
			showPdfPicker,
		});
		toolbar.addWidget(widget);

		document
			.querySelector<HTMLElement>('.toolbar-internalWidgetId--insert-pdf-widget .toolbar-button')!
			.click();
		const dialog = document.querySelector<HTMLDialogElement>('dialog.pdf-insert-dialog')!;
		const pickerInput = dialog.querySelector<HTMLInputElement>(
			'.pdf-insert-file-picker input.file-input',
		)!;
		pickerInput.click();
		await waitFor(() => dialog.querySelectorAll('.pdf-insert-page').length === 2);
		expect(dialog.querySelector('.pdf-insert-selected-filename')?.textContent).toBe('first.pdf');

		selectedFile = makeFakeFile('second.pdf');
		pickerInput.click();
		await waitFor(
			() => dialog.querySelector('.pdf-insert-selected-filename')?.textContent === 'second.pdf',
		);
		await waitFor(() => dialog.querySelectorAll('.pdf-insert-page').length === 2);
		expect(showPdfPicker).toHaveBeenCalledTimes(2);
		expect(dialog.querySelector('.pdf-insert-selected-file-hint')?.textContent).toBe(
			'Click or tap to choose another PDF',
		);
	});

	test('workerSrc option configures pdf.js before loading', async () => {
		const editor = new Editor(document.body, {
			renderingMode: RenderingMode.DummyRenderer,
			localization: getLocalizationTable(['en']),
		});
		const toolbar = editor.addToolbar(false);
		const fake = makeFakePdfjs();
		const widget = new InsertPdfWidget(editor, {
			pdfjsLib: fake.pdfjsLib,
			workerSrc: '/pdf.worker.min.mjs',
			showPdfPicker: async () => [makeFakeFile()],
		});
		toolbar.addWidget(widget);

		document
			.querySelector<HTMLElement>('.toolbar-internalWidgetId--insert-pdf-widget .toolbar-button')!
			.click();
		const dialog = document.querySelector<HTMLDialogElement>('dialog.pdf-insert-dialog')!;
		dialog.querySelector<HTMLInputElement>('.pdf-insert-file-picker input.file-input')!.click();

		await waitFor(() => dialog.querySelectorAll('.pdf-insert-page').length === 2);
		expect(fake.pdfjsLib.GlobalWorkerOptions.workerSrc).toBe('/pdf.worker.min.mjs');
	});
});
