import { PdfPageSize } from './layout';

export type PdfInsertErrorCode =
	| 'notPdf'
	| 'encrypted'
	| 'workerMissing'
	| 'corrupt'
	| 'readFailed'
	| 'renderFailed'
	| 'encodeFailed'
	| 'noPages';

export interface PdfInsertErrorOptions {
	readonly pageIndex?: number;
	readonly cause?: unknown;
}

export class PdfInsertError extends Error {
	public readonly code: PdfInsertErrorCode;
	/** Zero-based page index, when the error relates to a specific page. */
	public readonly pageIndex?: number;
	public readonly cause?: unknown;

	public constructor(
		code: PdfInsertErrorCode,
		message: string,
		options: PdfInsertErrorOptions = {},
	) {
		super(message);
		this.name = 'PdfInsertError';
		this.code = code;
		this.pageIndex = options.pageIndex;
		this.cause = options.cause;
	}
}

export const createAbortError = (): Error => {
	if (typeof DOMException !== 'undefined') {
		return new DOMException('The operation was aborted.', 'AbortError');
	}
	const error = new Error('The operation was aborted.');
	error.name = 'AbortError';
	return error;
};

export const isAbortError = (error: unknown): boolean => {
	return (
		typeof error === 'object' &&
		error !== null &&
		'name' in error &&
		(error as { name?: unknown }).name === 'AbortError'
	);
};

export const getErrorMessage = (error: unknown): string => {
	if (error instanceof Error) {
		return error.message;
	}
	if (typeof error === 'string') {
		return error;
	}
	return '';
};

export interface PdfRenderOptions {
	readonly signal?: AbortSignal;
}

/** A loaded PDF document that can be queried and rendered to a canvas. */
export interface PdfSource {
	readonly pageCount: number;

	/** Returns the page size in PDF points (including page rotation/crop). */
	getPageSize(index: number): PdfPageSize;

	renderPage(
		index: number,
		scale: number,
		canvas: HTMLCanvasElement,
		options: PdfRenderOptions,
	): Promise<void>;

	destroy(): void;
}
