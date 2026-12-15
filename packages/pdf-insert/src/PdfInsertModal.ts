import { Editor, makeFileInput } from 'js-draw';
import type { ShowCustomFilePickerCallback } from 'js-draw';
import { getPageCanvasSize, PdfPageSize, PDF_POINTS_PER_INCH } from './layout';
import { estimateDocumentSize } from './estimateDocumentSize';
import {
	checkPixelLimits,
	DEFAULT_MAX_PIXELS_PER_PAGE,
	DEFAULT_MAX_TOTAL_PIXELS,
	DEFAULT_SOFT_WARNING_PIXELS,
} from './limits';
import { mergePdfInsertLocalization, PdfInsertLocalization } from './localization';
import { DEFAULT_OUTPUT_FORMAT, OutputImageFormat, SUPPORTED_OUTPUT_FORMATS } from './outputFormat';
import { getErrorMessage, isAbortError, PdfInsertError, PdfSource } from './PdfSource';
import PdfJsSource, { PdfJsLib } from './PdfJsSource';
import { rasterizeSelectedPages } from './rasterize';
import {
	createSelection,
	getSelectedPageCount,
	getSelectedPageIndices,
	PageSelectionState,
	selectAll,
	selectNone,
	setPageSelected,
	shiftClickPage,
} from './selection';

export const DEFAULT_PPI = 150;
export const DEFAULT_MIN_PPI = 36;
export const DEFAULT_MAX_PPI = 600;
export const DEFAULT_PAGE_GAP = 12;
const PRESET_PPIS = [72, 96, 150, 300];
const THUMBNAIL_CSS_WIDTH = 160;
const MAX_THUMBNAIL_DPR = 2;
const THUMBNAIL_CONCURRENCY = 2;
const ESTIMATE_DEBOUNCE_MS = 300;
const SIZE_ESTIMATE_CACHE_LIMIT = 16;

export interface PdfInsertModalOptions {
	readonly pdfjsLib: PdfJsLib;
	readonly workerSrc?: string;
	readonly workerPort?: Worker | null;
	readonly defaultPpi?: number;
	readonly defaultFormat?: OutputImageFormat;
	readonly minPpi?: number;
	readonly maxPpi?: number;
	readonly maxPixelsPerPage?: number;
	readonly maxTotalPixels?: number;
	readonly softWarningPixels?: number;
	readonly pageGap?: number;
	readonly cMapUrl?: string;
	readonly standardFontDataUrl?: string;
	readonly showPdfPicker?: ShowCustomFilePickerCallback;
	readonly localization?: Partial<PdfInsertLocalization>;
}

type ModalState = 'idle' | 'loadingFile' | 'previewing' | 'rendering' | 'done' | 'error';

interface PageCard {
	readonly index: number;
	readonly container: HTMLElement;
	readonly checkbox: HTMLInputElement;
	readonly preview: HTMLElement;
	readonly placeholder: HTMLElement;
	readonly pixelDimensionsView: HTMLElement;
	canvas: HTMLCanvasElement | null;
	thumbnailStarted: boolean;
}

let nextDialogId = 0;

const makeButton = (text: string, className: string): HTMLButtonElement => {
	const button = document.createElement('button');
	button.type = 'button';
	button.className = className;
	button.textContent = text;
	return button;
};

const formatPoints = (value: number) => Math.round(value * 100) / 100;

const sanitizeErrorMessage = (message: string): string => {
	return message.replace(/\s+/g, ' ').trim().slice(0, 200);
};

export class PdfInsertModal {
	private readonly overlay: HTMLElement;
	private readonly dialog: HTMLDialogElement;
	private removeOverlay: (() => void) | null = null;

	private readonly localization: PdfInsertLocalization;
	private readonly minPpi: number;
	private readonly maxPpi: number;
	private readonly defaultPpi: number;
	private readonly maxPixelsPerPage: number;
	private readonly maxTotalPixels: number;
	private readonly softWarningPixels: number;
	private readonly pageGap: number;

	private readonly fileInput;
	private readonly selectedFileView: HTMLElement;
	private readonly summaryView: HTMLElement;
	private readonly filenameView: HTMLElement;
	private readonly selectedCountView: HTMLElement;
	private readonly selectAllButton: HTMLButtonElement;
	private readonly selectNoneButton: HTMLButtonElement;
	private readonly thumbnailScrollRegion: HTMLElement;
	private readonly grid: HTMLElement;
	private readonly ppiInput: HTMLInputElement;
	private readonly ppiPresetButtons: HTMLButtonElement[] = [];
	private readonly formatInputs: HTMLInputElement[] = [];
	private readonly totalPixelsView: HTMLElement;
	private readonly warningView: HTMLElement;
	private readonly errorView: HTMLElement;
	private readonly statusView: HTMLElement;
	private readonly progressView: HTMLProgressElement;
	private readonly insertButton: HTMLButtonElement;
	private readonly cancelButton: HTMLButtonElement;
	private readonly closeButton: HTMLButtonElement;

	private state: ModalState = 'idle';
	private closed: boolean = false;
	private opened: boolean = false;
	private previouslyFocusedElement: HTMLElement | null = null;

	private source: PdfSource | null = null;
	private currentFile: File | null = null;
	private pageSizes: PdfPageSize[] = [];
	private selection: PageSelectionState = createSelection(0, false);
	private cards: PageCard[] = [];
	private readonly cardByElement = new Map<Element, PageCard>();

	private ppi: number;
	private format: OutputImageFormat;
	private ppiValid: boolean = true;
	private ppiError: string | null = null;
	private limitsValid: boolean = true;
	private limitErrors: string[] = [];
	private operationError: string | null = null;

	private loadGeneration = 0;
	private renderAbortController: AbortController | null = null;

	private estimateTimer: ReturnType<typeof setTimeout> | null = null;
	private estimateAbortController: AbortController | null = null;
	private estimateGeneration = 0;
	private readonly sizeEstimateCache = new Map<string, number>();

	private thumbnailAbortController: AbortController | null = null;
	private thumbnailObserver: IntersectionObserver | null = null;
	private thumbnailQueue: PageCard[] = [];
	private activeThumbnailCount = 0;
	private thumbnailGeneration = 0;

	private pendingShiftClick = false;

	public constructor(
		private readonly editor: Editor,
		private readonly options: PdfInsertModalOptions,
	) {
		this.localization = mergePdfInsertLocalization(options.localization);
		this.defaultPpi = options.defaultPpi ?? DEFAULT_PPI;
		this.minPpi = options.minPpi ?? DEFAULT_MIN_PPI;
		this.maxPpi = options.maxPpi ?? DEFAULT_MAX_PPI;
		this.maxPixelsPerPage = options.maxPixelsPerPage ?? DEFAULT_MAX_PIXELS_PER_PAGE;
		this.maxTotalPixels = options.maxTotalPixels ?? DEFAULT_MAX_TOTAL_PIXELS;
		this.softWarningPixels = options.softWarningPixels ?? DEFAULT_SOFT_WARNING_PIXELS;
		this.pageGap = options.pageGap ?? DEFAULT_PAGE_GAP;
		this.ppi = this.defaultPpi;
		const requestedFormat = options.defaultFormat ?? DEFAULT_OUTPUT_FORMAT;
		this.format = SUPPORTED_OUTPUT_FORMATS.includes(requestedFormat)
			? requestedFormat
			: DEFAULT_OUTPUT_FORMAT;

		const dialogId = nextDialogId++;

		this.overlay = document.createElement('div');
		this.overlay.classList.add('dialog-container', 'pdf-insert-dialog-container');

		this.dialog = document.createElement('dialog');
		this.dialog.classList.add('pdf-insert-dialog', 'toolbar-element');
		this.dialog.setAttribute('aria-labelledby', `pdf-insert-title-${dialogId}`);

		const title = document.createElement('h1');
		title.id = `pdf-insert-title-${dialogId}`;
		title.textContent = this.localization.insertPdfTitle;

		this.closeButton = makeButton('×', 'pdf-insert-close-button');
		const closeLabel = this.editor.localization.closeDialog;
		this.closeButton.setAttribute('aria-label', closeLabel);
		this.closeButton.title = closeLabel;
		this.closeButton.onclick = () => this.close();

		const header = document.createElement('div');
		header.className = 'pdf-insert-header';
		header.replaceChildren(title, this.closeButton);

		const filePickerRow = document.createElement('div');
		filePickerRow.className = 'pdf-insert-file-picker';
		this.fileInput = makeFileInput(this.localization.choosePdfFile, this.editor, {
			accepts: 'application/pdf',
			customPickerAction: this.options.showPdfPicker,
		});
		filePickerRow.appendChild(this.fileInput.container);
		const fileDescriptionBox = this.fileInput.container.querySelector<HTMLElement>(
			'.toolbar--file-input-description',
		);
		this.selectedFileView = document.createElement('div');
		this.selectedFileView.className = 'pdf-insert-selected-file';
		fileDescriptionBox?.appendChild(this.selectedFileView);
		this.fileInput.selectedFiles.onUpdate((files) => {
			if (files.length === 0) {
				this.fileInput.container.classList.remove('-has-file');
				this.selectedFileView.replaceChildren();
				return;
			}
			const file = files[0];
			if (this.fileInput.input.type === 'file') {
				// Clear the native input so the same file can be selected again.
				this.fileInput.input.value = '';
			}
			this.showSelectedPdfFile(file);
			void this.loadFile(file);
		});

		this.filenameView = document.createElement('span');
		this.filenameView.className = 'pdf-insert-filename';
		this.selectedCountView = document.createElement('span');
		this.selectedCountView.className = 'pdf-insert-selected-count';
		this.selectAllButton = makeButton(this.localization.selectAll, 'pdf-insert-select-all');
		this.selectNoneButton = makeButton(this.localization.selectNone, 'pdf-insert-select-none');
		this.selectAllButton.onclick = () => this.applySelection(selectAll(this.selection), true);
		this.selectNoneButton.onclick = () => this.applySelection(selectNone(this.selection), true);

		const selectionControls = document.createElement('div');
		selectionControls.className = 'pdf-insert-selection-controls';
		selectionControls.replaceChildren(this.selectAllButton, this.selectNoneButton);

		const summaryInfo = document.createElement('div');
		summaryInfo.className = 'pdf-insert-summary-info';
		summaryInfo.replaceChildren(this.filenameView, this.selectedCountView);

		this.summaryView = document.createElement('div');
		this.summaryView.className = 'pdf-insert-summary';
		this.summaryView.hidden = true;
		this.summaryView.replaceChildren(summaryInfo, selectionControls);

		this.grid = document.createElement('div');
		this.grid.className = 'pdf-insert-page-grid';

		this.thumbnailScrollRegion = document.createElement('div');
		this.thumbnailScrollRegion.className = 'pdf-insert-thumbnail-scroll';
		this.thumbnailScrollRegion.appendChild(this.grid);
		this.thumbnailScrollRegion.onwheel = (event) => event.stopPropagation();

		const ppiLabel = document.createElement('label');
		const ppiInputId = `pdf-insert-ppi-${dialogId}`;
		ppiLabel.htmlFor = ppiInputId;
		ppiLabel.textContent = this.localization.resolutionPpi;

		this.ppiInput = document.createElement('input');
		this.ppiInput.id = ppiInputId;
		this.ppiInput.type = 'number';
		this.ppiInput.className = 'pdf-insert-ppi-input';
		this.ppiInput.min = `${this.minPpi}`;
		this.ppiInput.max = `${this.maxPpi}`;
		this.ppiInput.step = '1';
		this.ppiInput.value = `${this.defaultPpi}`;
		this.ppiInput.disabled = true;
		this.ppiInput.addEventListener('input', () => this.onPpiInputChanged());
		this.ppiInput.addEventListener('change', () => this.onPpiInputChanged());
		this.ppiInput.addEventListener('blur', () => this.onPpiBlur());

		const presetContainer = document.createElement('div');
		presetContainer.className = 'pdf-insert-ppi-presets';
		for (const preset of PRESET_PPIS) {
			const button = makeButton(this.localization.presetPpi(preset), 'pdf-insert-ppi-preset');
			button.dataset.ppi = `${preset}`;
			button.setAttribute('aria-pressed', 'false');
			button.disabled = true;
			button.onclick = () => {
				if (!this.canInteractWithDocument()) {
					return;
				}
				this.ppiInput.value = `${preset}`;
				this.applyValidPpi(preset);
			};
			this.ppiPresetButtons.push(button);
			presetContainer.appendChild(button);
		}

		const ppiControls = document.createElement('div');
		ppiControls.className = 'pdf-insert-ppi-controls';
		ppiControls.replaceChildren(ppiLabel, this.ppiInput, presetContainer);

		const formatLabel = document.createElement('span');
		formatLabel.className = 'pdf-insert-format-label';
		formatLabel.textContent = this.localization.imageFormat;

		const formatOptions = document.createElement('div');
		formatOptions.className = 'pdf-insert-format-options';
		formatOptions.setAttribute('role', 'radiogroup');
		formatOptions.setAttribute('aria-label', this.localization.imageFormat);

		for (const format of SUPPORTED_OUTPUT_FORMATS) {
			const option = document.createElement('label');
			option.className = 'pdf-insert-format-option';
			option.classList.toggle('-selected', format === this.format);
			option.classList.add('-disabled');

			const input = document.createElement('input');
			input.type = 'radio';
			input.name = `pdf-insert-format-${dialogId}`;
			input.value = format;
			input.checked = format === this.format;
			input.disabled = true;
			const tooltipId = `pdf-insert-format-tooltip-${dialogId}-${format.replace(/[^a-z]/gi, '')}`;
			input.setAttribute('aria-describedby', tooltipId);
			input.addEventListener('change', () => {
				if (!this.canInteractWithDocument()) {
					input.checked = format === this.format;
					return;
				}
				if (input.checked) {
					this.applyFormat(format);
				}
			});

			const optionName = document.createElement('span');
			optionName.className = 'pdf-insert-format-name';
			optionName.textContent = this.getFormatName(format);

			const tooltip = document.createElement('span');
			tooltip.className = 'pdf-insert-format-tooltip';
			tooltip.id = tooltipId;
			tooltip.setAttribute('role', 'tooltip');
			tooltip.textContent = this.getFormatTooltip(format);

			option.replaceChildren(input, optionName, tooltip);
			formatOptions.appendChild(option);
			this.formatInputs.push(input);
		}

		const formatControls = document.createElement('div');
		formatControls.className = 'pdf-insert-format-controls';
		formatControls.replaceChildren(formatLabel, formatOptions);

		this.totalPixelsView = document.createElement('div');
		this.totalPixelsView.className = 'pdf-insert-total-pixels';
		this.totalPixelsView.setAttribute('aria-live', 'polite');
		this.warningView = document.createElement('div');
		this.warningView.className = 'pdf-insert-warning';
		this.errorView = document.createElement('div');
		this.errorView.className = 'pdf-insert-error';
		this.errorView.hidden = true;

		const estimateArea = document.createElement('div');
		estimateArea.className = 'pdf-insert-estimate';
		estimateArea.replaceChildren(this.totalPixelsView, this.warningView, this.errorView);

		this.statusView = document.createElement('div');
		this.statusView.className = 'pdf-insert-status';
		this.statusView.setAttribute('aria-live', 'polite');
		this.progressView = document.createElement('progress');
		this.progressView.className = 'pdf-insert-progress';
		this.progressView.hidden = true;

		const statusRow = document.createElement('div');
		statusRow.className = 'pdf-insert-status-row';
		statusRow.replaceChildren(this.statusView, this.progressView);

		this.cancelButton = makeButton(this.localization.cancel, 'pdf-insert-cancel-button');
		this.cancelButton.onclick = () => this.close();
		this.insertButton = makeButton(this.localization.insert, 'pdf-insert-insert-button');
		this.insertButton.onclick = () => {
			void this.handleInsertClick();
		};

		const buttonRow = document.createElement('div');
		buttonRow.className = 'pdf-insert-button-row';
		buttonRow.replaceChildren(this.cancelButton, this.insertButton);

		const footer = document.createElement('div');
		footer.className = 'pdf-insert-footer';
		footer.replaceChildren(statusRow, buttonRow);

		const body = document.createElement('div');
		body.className = 'pdf-insert-body';
		body.replaceChildren(
			filePickerRow,
			this.summaryView,
			this.thumbnailScrollRegion,
			ppiControls,
			formatControls,
			estimateArea,
		);

		const content = document.createElement('div');
		content.className = 'pdf-insert-content';
		content.replaceChildren(header, body, footer);

		this.dialog.replaceChildren(content);
		this.overlay.replaceChildren(this.dialog);

		this.dialog.addEventListener('cancel', (event) => {
			event.preventDefault();
			this.close();
		});
		this.dialog.addEventListener('close', () => {
			if (!this.closed) {
				this.close();
			}
		});
		this.dialog.addEventListener('click', (event) => {
			if (event.target === this.dialog) {
				this.close();
			}
		});
		this.dialog.addEventListener('wheel', (event) => event.stopPropagation());

		this.updateControls();
	}

	public get isOpen(): boolean {
		return this.opened && !this.closed;
	}

	public open(): void {
		if (this.closed || this.opened) {
			return;
		}
		if (typeof document === 'undefined') {
			return;
		}
		this.opened = true;

		const active = document.activeElement;
		this.previouslyFocusedElement = active instanceof HTMLElement ? active : null;

		this.removeOverlay = this.editor.createHTMLOverlay(this.overlay).remove;
		this.overlay.replaceChildren(this.dialog);
		this.dialog.showModal();
	}

	public focus(): void {
		if (this.opened && !this.closed) {
			this.closeButton.focus();
		}
	}

	public close(): void {
		if (this.closed) {
			return;
		}
		this.closed = true;

		this.loadGeneration++;
		this.renderAbortController?.abort();
		this.renderAbortController = null;
		this.cancelSizeEstimation();
		this.sizeEstimateCache.clear();
		this.resetThumbnailRendering();
		this.destroySource();

		if (this.dialog.open) {
			try {
				this.dialog.close();
			} catch {
				// Ignore close errors in environments with partial <dialog> support.
			}
		}

		this.removeOverlay?.();
		this.removeOverlay = null;
		this.dialog.remove();

		const focusTarget = this.previouslyFocusedElement;
		if (focusTarget && focusTarget.isConnected) {
			focusTarget.focus();
		} else {
			this.editor.focus();
		}
	}

	private resetThumbnailRendering() {
		this.thumbnailAbortController?.abort();
		this.thumbnailAbortController = null;
		this.thumbnailObserver?.disconnect();
		this.thumbnailObserver = null;
		this.thumbnailQueue = [];
		this.activeThumbnailCount = 0;
		this.thumbnailGeneration++;
		this.cards = [];
		this.cardByElement.clear();
	}

	private destroySource() {
		if (this.source) {
			this.source.destroy();
			this.source = null;
		}
	}

	private canInteractWithDocument(): boolean {
		return (
			this.source !== null &&
			this.currentFile !== null &&
			this.pageSizes.length > 0 &&
			this.state !== 'loadingFile' &&
			this.state !== 'rendering'
		);
	}

	private async loadFile(file: File) {
		const generation = ++this.loadGeneration;

		this.renderAbortController?.abort();
		this.renderAbortController = null;
		this.cancelSizeEstimation();
		this.sizeEstimateCache.clear();
		this.resetThumbnailRendering();
		this.destroySource();

		this.currentFile = null;
		this.pageSizes = [];
		this.selection = createSelection(0, false);
		this.grid.replaceChildren();
		this.summaryView.hidden = true;
		this.operationError = null;
		this.limitErrors = [];
		this.limitsValid = true;
		this.ppiError = null;
		this.ppiValid = true;
		this.ppiInput.value = `${this.ppi}`;
		this.state = 'loadingFile';
		this.setStatus(this.localization.loadingPdf);
		this.setProgress(null);
		this.updateSelectionUI();
		this.updateSummary();
		this.updateEstimates();
		this.updateControls();

		try {
			const source = await PdfJsSource.open(file, {
				pdfjsLib: this.options.pdfjsLib,
				workerSrc: this.options.workerSrc,
				workerPort: this.options.workerPort,
				cMapUrl: this.options.cMapUrl,
				standardFontDataUrl: this.options.standardFontDataUrl,
			});

			if (this.closed || generation !== this.loadGeneration) {
				source.destroy();
				return;
			}

			this.source = source;
			this.currentFile = file;
			this.pageSizes = Array.from({ length: source.pageCount }, (_, index) =>
				source.getPageSize(index),
			);

			if (source.pageCount === 0) {
				this.state = 'error';
				this.setStatus('');
				this.setOperationError(this.localization.errorNoPages, true);
				this.updateControls();
				return;
			}

			this.selection = createSelection(source.pageCount, true);
			this.state = 'previewing';
			this.setStatus('');
			this.setProgress(null);
			this.buildPageGrid();
			this.summaryView.hidden = false;
			this.updateSelectionUI();
			this.updateSummary();
			this.updateEstimates();
			this.updateControls();
		} catch (error) {
			if (this.closed || generation !== this.loadGeneration || isAbortError(error)) {
				return;
			}
			this.destroySource();
			this.currentFile = null;
			this.pageSizes = [];
			this.selection = createSelection(0, false);
			this.state = 'error';
			this.setStatus('');
			this.setProgress(null);
			this.setOperationError(this.getLoadErrorMessage(error), true);
			this.updateSelectionUI();
			this.updateSummary();
			this.updateEstimates();
			this.updateControls();
		}
	}

	private getLoadErrorMessage(error: unknown): string {
		if (error instanceof PdfInsertError) {
			switch (error.code) {
				case 'notPdf':
					return this.localization.errorNotPdf;
				case 'encrypted':
					return this.localization.errorEncryptedPdf;
				case 'workerMissing':
					return this.localization.errorWorkerMissing;
				case 'readFailed':
					return sanitizeErrorMessage(error.message) || this.localization.errorCorruptPdf;
				case 'corrupt':
				default:
					return this.localization.errorCorruptPdf;
			}
		}
		return sanitizeErrorMessage(getErrorMessage(error)) || this.localization.errorCorruptPdf;
	}

	private getRenderErrorMessage(error: unknown): string {
		if (error instanceof PdfInsertError) {
			const page = (error.pageIndex ?? 0) + 1;
			switch (error.code) {
				case 'encodeFailed':
					return this.localization.errorEncodeFailed(page);
				case 'renderFailed':
					return this.localization.errorRenderFailed(page, sanitizeErrorMessage(error.message));
				case 'noPages':
					return this.localization.errorNoPages;
				case 'encrypted':
					return this.localization.errorEncryptedPdf;
				case 'workerMissing':
					return this.localization.errorWorkerMissing;
				case 'corrupt':
					return this.localization.errorCorruptPdf;
				default:
					return this.localization.errorRenderFailed(page, sanitizeErrorMessage(error.message));
			}
		}
		return this.localization.errorRenderFailed(1, sanitizeErrorMessage(getErrorMessage(error)));
	}

	private showSelectedPdfFile(file: File) {
		const filename = document.createElement('span');
		filename.className = 'pdf-insert-selected-filename';
		filename.textContent = file.name;

		const hint = document.createElement('span');
		hint.className = 'pdf-insert-selected-file-hint';
		hint.textContent = this.localization.chooseAnotherPdf;

		this.selectedFileView.replaceChildren(filename, hint);
		this.fileInput.container.classList.add('-has-file');
	}

	private getFormatName(format: OutputImageFormat): string {
		switch (format) {
			case 'image/webp':
				return this.localization.formatWebp;
			case 'image/jpeg':
				return this.localization.formatJpeg;
			case 'image/png':
			default:
				return this.localization.formatPng;
		}
	}

	private getFormatTooltip(format: OutputImageFormat): string {
		switch (format) {
			case 'image/webp':
				return this.localization.formatWebpTooltip;
			case 'image/jpeg':
				return this.localization.formatJpegTooltip;
			case 'image/png':
			default:
				return this.localization.formatPngTooltip;
		}
	}

	private applyFormat(format: OutputImageFormat) {
		this.format = format;
		for (const input of this.formatInputs) {
			input.closest('label')?.classList.toggle('-selected', input.value === format);
		}
		this.operationError = null;
		this.updateErrorDisplay();
		this.updateEstimates();
		this.updateControls();
	}

	private updatePagePixelDimensions() {
		for (const card of this.cards) {
			const size = this.pageSizes[card.index];
			if (!size) {
				card.pixelDimensionsView.textContent = '';
				continue;
			}
			const { width, height } = getPageCanvasSize(size, this.ppi);
			card.pixelDimensionsView.textContent = this.localization.pagePixelDimensions(width, height);
		}
	}

	private setOperationError(message: string | null, announce: boolean = false) {
		this.operationError = message;
		if (message && announce) {
			this.editor.announceForAccessibility(message);
		}
		this.updateErrorDisplay();
	}

	private buildPageGrid() {
		this.resetThumbnailRendering();
		this.grid.replaceChildren();

		this.thumbnailAbortController = new AbortController();
		const generation = this.thumbnailGeneration;

		for (let index = 0; index < this.pageSizes.length; index++) {
			const size = this.pageSizes[index];
			const width = formatPoints(size.width);
			const height = formatPoints(size.height);

			const container = document.createElement('label');
			container.className = 'pdf-insert-page';
			container.dataset.pageIndex = `${index}`;

			const checkbox = document.createElement('input');
			checkbox.type = 'checkbox';
			checkbox.className = 'pdf-insert-page-checkbox';
			checkbox.checked = true;
			checkbox.dataset.pageIndex = `${index}`;
			checkbox.setAttribute('aria-label', this.localization.includePage(index + 1, width, height));

			container.addEventListener(
				'click',
				(event) => {
					this.pendingShiftClick = event.shiftKey;
				},
				true,
			);
			checkbox.addEventListener('click', (event) => {
				const isShift = event.shiftKey || this.pendingShiftClick;
				this.pendingShiftClick = false;
				if (!this.canInteractWithDocument()) {
					checkbox.checked = this.selection.selected[index];
					return;
				}
				const newValue = checkbox.checked;
				const next = isShift
					? shiftClickPage(this.selection, index, newValue)
					: setPageSelected(this.selection, index, newValue);
				this.applySelection(next, true);
			});

			const preview = document.createElement('div');
			preview.className = 'pdf-insert-page-preview';
			const placeholder = document.createElement('div');
			placeholder.className = 'pdf-insert-thumbnail-placeholder';
			placeholder.setAttribute('aria-hidden', 'true');
			preview.appendChild(placeholder);

			const info = document.createElement('div');
			info.className = 'pdf-insert-page-info';
			const pageNumber = document.createElement('span');
			pageNumber.className = 'pdf-insert-page-number';
			pageNumber.textContent = this.localization.pageLabel(index + 1);
			const pageSize = document.createElement('span');
			pageSize.className = 'pdf-insert-page-size';
			pageSize.textContent = this.localization.pageSize(width, height);
			const pixelDimensionsView = document.createElement('span');
			pixelDimensionsView.className = 'pdf-insert-page-pixels';
			info.replaceChildren(pageNumber, pageSize, pixelDimensionsView);

			container.replaceChildren(checkbox, preview, info);
			this.grid.appendChild(container);

			const card: PageCard = {
				index,
				container,
				checkbox,
				preview,
				placeholder,
				pixelDimensionsView,
				canvas: null,
				thumbnailStarted: false,
			};
			this.cards.push(card);
			this.cardByElement.set(container, card);
		}

		this.updatePagePixelDimensions();

		if (typeof IntersectionObserver !== 'undefined') {
			this.thumbnailObserver = new IntersectionObserver(
				(entries) => {
					if (generation !== this.thumbnailGeneration) {
						return;
					}
					for (const entry of entries) {
						if (!entry.isIntersecting) {
							continue;
						}
						const card = this.cardByElement.get(entry.target);
						if (card) {
							this.thumbnailObserver?.unobserve(entry.target);
							this.enqueueThumbnail(card);
						}
					}
				},
				{ root: this.thumbnailScrollRegion, rootMargin: '200px' },
			);
			for (const card of this.cards) {
				this.thumbnailObserver.observe(card.container);
			}
		} else {
			for (const card of this.cards) {
				this.enqueueThumbnail(card);
			}
		}
	}

	private enqueueThumbnail(card: PageCard) {
		if (card.thumbnailStarted || this.closed) {
			return;
		}
		card.thumbnailStarted = true;
		this.thumbnailQueue.push(card);
		this.processThumbnailQueue();
	}

	private processThumbnailQueue() {
		while (
			this.activeThumbnailCount < THUMBNAIL_CONCURRENCY &&
			this.thumbnailQueue.length > 0 &&
			!this.closed &&
			this.source
		) {
			const card = this.thumbnailQueue.shift()!;
			const generation = this.thumbnailGeneration;
			const source = this.source;
			const signal = this.thumbnailAbortController?.signal;
			this.activeThumbnailCount++;
			void this.renderThumbnail(card, source, signal, generation).finally(() => {
				if (generation === this.thumbnailGeneration) {
					this.activeThumbnailCount--;
					this.processThumbnailQueue();
				}
			});
		}
	}

	private async renderThumbnail(
		card: PageCard,
		source: PdfSource,
		signal: AbortSignal | undefined,
		generation: number,
	) {
		const size = this.pageSizes[card.index];
		if (!size) {
			return;
		}

		const dpr = Math.min(
			typeof window !== 'undefined' && window.devicePixelRatio ? window.devicePixelRatio : 1,
			MAX_THUMBNAIL_DPR,
		);
		const scale = (THUMBNAIL_CSS_WIDTH * dpr) / size.width;
		const canvasSize = getPageCanvasSize(size, scale * PDF_POINTS_PER_INCH);
		const canvas = document.createElement('canvas');
		canvas.className = 'pdf-insert-thumbnail';
		canvas.width = canvasSize.width;
		canvas.height = canvasSize.height;
		canvas.setAttribute('aria-hidden', 'true');

		try {
			await source.renderPage(card.index, scale, canvas, { signal });
			if (
				this.closed ||
				generation !== this.thumbnailGeneration ||
				signal?.aborted ||
				!card.container.isConnected
			) {
				canvas.width = 0;
				canvas.height = 0;
				return;
			}
			card.canvas = canvas;
			card.placeholder.replaceWith(canvas);
		} catch {
			canvas.width = 0;
			canvas.height = 0;
			if (this.closed || generation !== this.thumbnailGeneration || signal?.aborted) {
				return;
			}
			card.placeholder.textContent = this.localization.thumbnailUnavailable;
			card.placeholder.removeAttribute('aria-hidden');
			card.placeholder.classList.add('-broken');
			card.container.classList.add('-thumbnail-error');
		}
	}

	private cancelSizeEstimation() {
		if (this.estimateTimer !== null) {
			clearTimeout(this.estimateTimer);
			this.estimateTimer = null;
		}
		this.estimateAbortController?.abort();
		this.estimateAbortController = null;
		this.estimateGeneration++;
	}

	private cacheSizeEstimate(key: string, bytes: number) {
		if (!this.sizeEstimateCache.has(key)) {
			if (this.sizeEstimateCache.size >= SIZE_ESTIMATE_CACHE_LIMIT) {
				const oldestKey = this.sizeEstimateCache.keys().next().value;
				if (oldestKey !== undefined) {
					this.sizeEstimateCache.delete(oldestKey);
				}
			}
		}
		this.sizeEstimateCache.set(key, bytes);
	}

	private applySelection(next: PageSelectionState, clearOperationError: boolean = false) {
		this.selection = next;
		if (clearOperationError) {
			this.operationError = null;
			this.updateErrorDisplay();
		}
		this.updateSelectionUI();
		this.updateSummary();
		this.updateEstimates();
		this.updateControls();
	}

	private updateSelectionUI() {
		for (const card of this.cards) {
			const selected = this.selection.selected[card.index] ?? false;
			card.checkbox.checked = selected;
			card.container.classList.toggle('-selected', selected);
			card.container.classList.toggle('-excluded', !selected);
		}
	}

	private updateSummary() {
		const hasDocument =
			this.currentFile !== null && this.pageSizes.length > 0 && this.source !== null;
		this.summaryView.hidden = !hasDocument;
		if (!hasDocument || !this.currentFile) {
			this.filenameView.textContent = '';
			this.selectedCountView.textContent = '';
			return;
		}

		this.filenameView.textContent = this.currentFile.name;
		const selectedCount = getSelectedPageCount(this.selection);
		this.selectedCountView.textContent = this.localization.selectedPageCount(
			selectedCount,
			this.pageSizes.length,
		);
	}

	private onPpiInputChanged() {
		if (!this.canInteractWithDocument()) {
			return;
		}

		const raw = this.ppiInput.value.trim();
		const value = raw === '' ? NaN : Number(raw);
		if (!Number.isFinite(value) || value < this.minPpi || value > this.maxPpi) {
			this.ppiValid = false;
			this.ppiError = this.localization.errorInvalidPpi(this.minPpi, this.maxPpi);
			this.operationError = null;
			this.updateEstimates();
			this.updateControls();
			return;
		}

		this.applyValidPpi(value);
	}

	private onPpiBlur() {
		if (!this.canInteractWithDocument()) {
			return;
		}

		const raw = this.ppiInput.value.trim();
		let value = raw === '' ? NaN : Number(raw);
		if (!Number.isFinite(value)) {
			value = this.defaultPpi;
		}
		value = Math.min(this.maxPpi, Math.max(this.minPpi, value));
		this.ppiInput.value = `${value}`;
		this.applyValidPpi(value);
	}

	private applyValidPpi(value: number) {
		this.ppi = value;
		this.ppiValid = true;
		this.ppiError = null;
		this.operationError = null;
		this.updateEstimates();
		this.updateControls();
	}

	private updateEstimates() {
		this.cancelSizeEstimation();
		this.totalPixelsView.textContent = '';
		this.warningView.textContent = '';
		this.limitErrors = [];
		this.limitsValid = true;

		const hasDocument =
			this.source !== null && this.currentFile !== null && this.pageSizes.length > 0;
		if (!hasDocument || !this.ppiValid) {
			this.limitsValid = false;
			this.updateErrorDisplay();
			return;
		}

		this.updatePagePixelDimensions();

		const selectedIndices = getSelectedPageIndices(this.selection);
		const selectedSizes = selectedIndices.map((index) => this.pageSizes[index]);
		const result = checkPixelLimits(selectedSizes, this.ppi, {
			maxPixelsPerPage: this.maxPixelsPerPage,
			maxTotalPixels: this.maxTotalPixels,
			softWarningPixels: this.softWarningPixels,
		});

		for (const violation of result.perPageViolations) {
			const pageNumber = selectedIndices[violation.pageIndex] + 1;
			this.limitErrors.push(
				this.localization.perPageLimitError(
					pageNumber,
					violation.pixels / 1_000_000,
					violation.maxPpi,
				),
			);
		}
		if (result.overTotalLimit) {
			this.limitErrors.push(
				this.localization.totalLimitError(result.totalPixels / 1_000_000, result.totalMaxPpi ?? 0),
			);
		}

		this.limitsValid = this.limitErrors.length === 0;
		if (this.limitsValid && result.softWarning) {
			this.warningView.textContent = this.localization.largeInsertionWarning;
		}

		this.updateErrorDisplay();

		if (this.limitsValid && selectedIndices.length > 0) {
			this.totalPixelsView.textContent = this.localization.estimatingSize;
			this.scheduleContentSizeEstimate(selectedIndices);
		}
	}

	private scheduleContentSizeEstimate(selectedIndices: readonly number[]) {
		const source = this.source;
		const file = this.currentFile;
		if (
			!source ||
			!file ||
			this.closed ||
			this.state === 'loadingFile' ||
			this.state === 'rendering' ||
			!this.ppiValid ||
			!this.limitsValid
		) {
			return;
		}

		// updateEstimates already cancelled any previous estimation.
		const generation = this.estimateGeneration;
		const ppi = this.ppi;
		const format = this.format;
		const cacheKey = `${this.loadGeneration}|${ppi}|${format}|${selectedIndices.join(',')}`;
		const cached = this.sizeEstimateCache.get(cacheKey);
		if (cached !== undefined) {
			this.applyContentSizeEstimate(cached);
			return;
		}

		this.estimateTimer = setTimeout(() => {
			this.estimateTimer = null;
			if (
				generation !== this.estimateGeneration ||
				this.closed ||
				!this.canInteractWithDocument() ||
				!this.source ||
				!this.currentFile
			) {
				return;
			}

			const controller = new AbortController();
			this.estimateAbortController = controller;
			void this.runContentSizeEstimate({
				source: this.source,
				selectedIndices: [...selectedIndices],
				ppi,
				format,
				generation,
				controller,
				cacheKey,
			});
		}, ESTIMATE_DEBOUNCE_MS);
	}

	private async runContentSizeEstimate(options: {
		readonly source: PdfSource;
		readonly selectedIndices: readonly number[];
		readonly ppi: number;
		readonly format: OutputImageFormat;
		readonly generation: number;
		readonly controller: AbortController;
		readonly cacheKey: string;
	}) {
		const { source, selectedIndices, ppi, format, generation, controller, cacheKey } = options;
		try {
			const estimate = await estimateDocumentSize({
				source,
				selectedIndices,
				ppi,
				format,
				signal: controller.signal,
				limits: {
					maxPixelsPerPage: this.maxPixelsPerPage,
					maxTotalPixels: this.maxTotalPixels,
				},
			});

			if (this.closed || controller.signal.aborted || generation !== this.estimateGeneration) {
				return;
			}
			if (!estimate) {
				this.totalPixelsView.textContent = this.localization.sizeEstimateUnavailable;
				return;
			}

			this.cacheSizeEstimate(cacheKey, estimate.estimatedBytes);
			this.applyContentSizeEstimate(estimate.estimatedBytes);
		} catch (error) {
			if (isAbortError(error) || controller.signal.aborted || this.closed) {
				return;
			}
			if (generation === this.estimateGeneration) {
				this.totalPixelsView.textContent = this.localization.sizeEstimateUnavailable;
			}
		} finally {
			if (this.estimateAbortController === controller) {
				this.estimateAbortController = null;
			}
		}
	}

	private applyContentSizeEstimate(estimatedBytes: number) {
		this.totalPixelsView.textContent = this.localization.estimatedTotalSize(
			estimatedBytes / 1_000_000,
		);
	}

	private updateErrorDisplay() {
		const messages: string[] = [];
		if (this.operationError) {
			messages.push(this.operationError);
		}
		if (this.ppiError) {
			messages.push(this.ppiError);
		}
		messages.push(...this.limitErrors);

		this.errorView.replaceChildren();
		this.errorView.hidden = messages.length === 0;
		for (const message of messages) {
			const item = document.createElement('div');
			item.className = 'pdf-insert-error-message';
			item.textContent = message;
			this.errorView.appendChild(item);
		}
	}

	private updateControls() {
		const busy = this.state === 'loadingFile' || this.state === 'rendering';
		const canInteract = this.canInteractWithDocument();

		this.fileInput.input.disabled = busy;
		this.ppiInput.disabled = !canInteract;
		for (const button of this.ppiPresetButtons) {
			button.disabled = !canInteract;
			const isSelected = Number(button.dataset.ppi) === this.ppi;
			button.classList.toggle('-selected', isSelected);
			button.setAttribute('aria-pressed', `${isSelected}`);
		}
		for (const input of this.formatInputs) {
			input.disabled = !canInteract;
			input.closest('label')?.classList.toggle('-disabled', !canInteract);
		}
		this.selectAllButton.disabled = !canInteract;
		this.selectNoneButton.disabled = !canInteract;
		for (const card of this.cards) {
			card.checkbox.disabled = !canInteract;
		}

		const selectedCount = getSelectedPageCount(this.selection);
		const canInsert =
			canInteract &&
			this.ppiValid &&
			this.limitsValid &&
			this.operationError === null &&
			selectedCount > 0 &&
			this.pageSizes.length > 0;

		this.insertButton.disabled = !canInsert;
		this.cancelButton.disabled = false;
	}

	private setStatus(message: string) {
		this.statusView.textContent = message;
	}

	private setProgress(value: number | null, total?: number) {
		if (value === null) {
			this.progressView.hidden = true;
			this.progressView.removeAttribute('value');
			return;
		}

		this.progressView.hidden = false;
		if (total !== undefined) {
			this.progressView.max = Math.max(1, total);
		}
		this.progressView.value = value;
	}

	private async handleInsertClick() {
		if (
			this.state === 'loadingFile' ||
			this.state === 'rendering' ||
			!this.canInteractWithDocument() ||
			!this.source ||
			!this.currentFile ||
			!this.ppiValid ||
			!this.limitsValid
		) {
			return;
		}

		const selectedIndices = getSelectedPageIndices(this.selection);
		if (selectedIndices.length === 0) {
			return;
		}

		this.operationError = null;
		this.updateErrorDisplay();
		this.cancelSizeEstimation();

		const controller = new AbortController();
		this.renderAbortController = controller;
		this.state = 'rendering';
		this.setProgress(0, selectedIndices.length);
		this.setStatus(this.localization.renderingPage(selectedIndices[0] + 1, selectedIndices.length));
		this.updateControls();

		try {
			const components = await rasterizeSelectedPages({
				source: this.source,
				selectedIndices,
				ppi: this.ppi,
				format: this.format,
				pageGap: this.pageGap,
				filename: this.currentFile.name,
				localization: this.localization,
				signal: controller.signal,
				onProgress: (pageNumber, total) => {
					if (this.closed || controller.signal.aborted) {
						return;
					}
					this.setStatus(this.localization.renderingPage(pageNumber, total));
					this.setProgress(pageNumber - 1, total);
				},
			});

			if (this.closed || controller.signal.aborted) {
				return;
			}

			await this.editor.addAndCenterComponents(components, true, this.localization.insertPdfAction);

			if (this.closed || controller.signal.aborted) {
				return;
			}

			this.state = 'done';
			this.setProgress(selectedIndices.length, selectedIndices.length);
			const message = this.localization.insertedPages(components.length);
			this.editor.announceForAccessibility(message);
			this.close();
		} catch (error) {
			if (this.closed || controller.signal.aborted || isAbortError(error)) {
				return;
			}
			this.state = 'error';
			this.setStatus('');
			this.setProgress(null);
			this.setOperationError(this.getRenderErrorMessage(error), true);
			this.updateControls();
		} finally {
			if (this.renderAbortController === controller) {
				this.renderAbortController = null;
			}
		}
	}
}

export default PdfInsertModal;
