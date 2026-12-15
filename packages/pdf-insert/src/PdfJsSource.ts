import type * as PdfJs from 'pdfjs-dist';
import { PdfPageSize } from './layout';
import {
	createAbortError,
	getErrorMessage,
	isAbortError,
	PdfInsertError,
	PdfRenderOptions,
	PdfSource,
} from './PdfSource';

export type PdfJsLib = typeof PdfJs;

export interface PdfJsSourceOptions {
	readonly pdfjsLib: PdfJsLib;
	readonly workerSrc?: string;
	readonly workerPort?: Worker | null;
	readonly cMapUrl?: string;
	readonly standardFontDataUrl?: string;
}

export const isPdfFile = (file: File): boolean => {
	const type = file.type.toLowerCase();
	if (type === 'application/pdf') {
		return true;
	}
	if (type !== '') {
		return false;
	}
	return file.name.toLowerCase().endsWith('.pdf');
};

const isPasswordException = (error: unknown): boolean => {
	return (
		typeof error === 'object' &&
		error !== null &&
		'name' in error &&
		(error as { name?: unknown }).name === 'PasswordException'
	);
};

/**
 * Wraps a caller-provided pdf.js module. The caller is responsible for
 * supplying a matching worker (via `workerSrc`/`workerPort` or globally).
 */
export class PdfJsSource implements PdfSource {
	private readonly doc: PdfJs.PDFDocumentProxy;
	private readonly pageSizes: PdfPageSize[];
	private readonly pdfjsLib: PdfJsLib;
	private destroyed: boolean = false;

	private constructor(doc: PdfJs.PDFDocumentProxy, pageSizes: PdfPageSize[], pdfjsLib: PdfJsLib) {
		this.doc = doc;
		this.pageSizes = pageSizes;
		this.pdfjsLib = pdfjsLib;
	}

	public get pageCount(): number {
		return this.pageSizes.length;
	}

	public getPageSize(index: number): PdfPageSize {
		const size = this.pageSizes[index];
		if (!size) {
			throw new RangeError(`Invalid page index ${index}`);
		}
		return size;
	}

	public async renderPage(
		index: number,
		scale: number,
		canvas: HTMLCanvasElement,
		options: PdfRenderOptions,
	): Promise<void> {
		if (options.signal?.aborted) {
			throw createAbortError();
		}

		let page: PdfJs.PDFPageProxy | null = null;
		let renderTask: PdfJs.RenderTask | null = null;
		const onAbort = () => {
			renderTask?.cancel();
		};

		try {
			page = await this.doc.getPage(index + 1);
			if (options.signal?.aborted) {
				throw createAbortError();
			}

			const viewport = page.getViewport({ scale });
			const context = canvas.getContext('2d');
			if (!context) {
				throw new PdfInsertError('renderFailed', 'Could not create a 2D canvas context.', {
					pageIndex: index,
				});
			}

			const annotationMode =
				this.pdfjsLib.AnnotationMode?.ENABLE_STORAGE ?? this.pdfjsLib.AnnotationMode?.ENABLE;

			renderTask = page.render({
				// pdf.js v5 recommends `canvas`; `canvasContext` is still supported when
				// `canvas` is null. Passing the context also keeps canvas mocking simple.
				canvas: null,
				canvasContext: context,
				viewport,
				intent: 'print',
				annotationMode,
				background: 'white',
			});

			options.signal?.addEventListener('abort', onAbort, { once: true });
			if (options.signal?.aborted) {
				renderTask.cancel();
			}

			await renderTask.promise;
			if (options.signal?.aborted) {
				throw createAbortError();
			}
		} catch (error) {
			if (isAbortError(error) || options.signal?.aborted) {
				throw createAbortError();
			}
			if (error instanceof PdfInsertError) {
				throw error;
			}
			throw new PdfInsertError('renderFailed', getErrorMessage(error) || 'Render failed.', {
				pageIndex: index,
				cause: error,
			});
		} finally {
			options.signal?.removeEventListener('abort', onAbort);
			try {
				page?.cleanup();
			} catch {
				// Ignore cleanup errors.
			}
		}
	}

	public destroy(): void {
		if (this.destroyed) {
			return;
		}
		this.destroyed = true;
		try {
			void this.doc.destroy();
		} catch {
			// Ignore destroy errors.
		}
	}

	public static async open(file: File, options: PdfJsSourceOptions): Promise<PdfJsSource> {
		if (!isPdfFile(file)) {
			throw new PdfInsertError('notPdf', 'Please choose a PDF file.');
		}

		const { pdfjsLib } = options;
		const globalWorkerOptions = pdfjsLib.GlobalWorkerOptions;

		if (options.workerSrc !== undefined) {
			globalWorkerOptions.workerSrc = options.workerSrc;
		}
		if (options.workerPort !== undefined) {
			globalWorkerOptions.workerPort = options.workerPort;
		}

		if (!globalWorkerOptions.workerSrc && !globalWorkerOptions.workerPort) {
			throw new PdfInsertError(
				'workerMissing',
				'PDF support requires a pdf.js worker. Set `workerSrc` in the InsertPdfWidget options.',
			);
		}

		let data: Uint8Array;
		try {
			data = new Uint8Array(await file.arrayBuffer());
		} catch (error) {
			throw new PdfInsertError('readFailed', getErrorMessage(error) || 'Failed to read file.', {
				cause: error,
			});
		}

		let loadingTask: PdfJs.PDFDocumentLoadingTask | null = null;
		let doc: PdfJs.PDFDocumentProxy;
		try {
			loadingTask = pdfjsLib.getDocument({
				data,
				cMapUrl: options.cMapUrl,
				cMapPacked: true,
				standardFontDataUrl: options.standardFontDataUrl,
			});
			doc = await loadingTask.promise;
		} catch (error) {
			try {
				void loadingTask?.destroy();
			} catch {
				// Ignore cleanup errors.
			}
			if (isAbortError(error)) {
				throw error;
			}
			if (isPasswordException(error)) {
				throw new PdfInsertError('encrypted', 'Password-protected PDFs are not supported.', {
					cause: error,
				});
			}
			throw new PdfInsertError('corrupt', getErrorMessage(error) || 'Unable to read PDF.', {
				cause: error,
			});
		}

		try {
			const pageSizes: PdfPageSize[] = [];
			for (let i = 0; i < doc.numPages; i++) {
				const page = await doc.getPage(i + 1);
				try {
					const viewport = page.getViewport({ scale: 1 });
					pageSizes.push({ width: viewport.width, height: viewport.height });
				} finally {
					page.cleanup();
				}
			}
			return new PdfJsSource(doc, pageSizes, pdfjsLib);
		} catch (error) {
			try {
				void doc.destroy();
			} catch {
				// Ignore cleanup errors.
			}
			throw new PdfInsertError('corrupt', getErrorMessage(error) || 'Unable to read PDF pages.', {
				cause: error,
			});
		}
	}
}

export default PdfJsSource;
