import { BaseWidget, Editor } from 'js-draw';
import { createPdfIcon } from './icons';
import { mergePdfInsertLocalization, PdfInsertLocalization } from './localization';
import { PdfInsertModal, PdfInsertModalOptions } from './PdfInsertModal';

export interface InsertPdfWidgetOptions extends PdfInsertModalOptions {
	/** Optional custom toolbar icon. */
	readonly icon?: Element;
}

/**
 * A toolbar widget that lets the user choose a PDF, select pages, and insert
 * them into the editor as ordinary raster {@link ImageComponent}s.
 *
 * PDF rendering is performed by a caller-provided `pdfjs-dist` module.
 */
export class InsertPdfWidget extends BaseWidget {
	private readonly pdfLocalization: PdfInsertLocalization;
	private modal: PdfInsertModal | null = null;

	public constructor(
		editor: Editor,
		private readonly widgetOptions: InsertPdfWidgetOptions,
	) {
		super(editor, 'insert-pdf-widget');
		this.pdfLocalization = mergePdfInsertLocalization(widgetOptions.localization);
	}

	protected override getTitle(): string {
		return this.pdfLocalization.insertPdf;
	}

	protected override createIcon(): Element | null {
		return this.widgetOptions.icon ?? createPdfIcon();
	}

	protected override handleClick(): void {
		if (typeof document === 'undefined') {
			return;
		}
		if (this.modal?.isOpen) {
			this.modal.focus();
			return;
		}
		this.modal = new PdfInsertModal(this.editor, this.widgetOptions);
		this.modal.open();
	}
}

export default InsertPdfWidget;
