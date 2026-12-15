import { getPageCanvasSize, ppiToScale } from './layout';
import { OutputImageFormat } from './outputFormat';
import {
	createAbortError,
	getErrorMessage,
	isAbortError,
	PdfInsertError,
	PdfSource,
} from './PdfSource';

export const yieldToEventLoop = async (): Promise<void> => {
	if (typeof MessageChannel !== 'undefined') {
		await new Promise<void>((resolve) => {
			const channel = new MessageChannel();
			channel.port1.onmessage = () => {
				channel.port1.close();
				channel.port2.close();
				resolve();
			};
			channel.port2.postMessage(null);
		});
		return;
	}

	await new Promise<void>((resolve) => setTimeout(resolve, 0));
};

export const throwIfAborted = (signal?: AbortSignal) => {
	if (signal?.aborted) {
		throw createAbortError();
	}
};

export interface RenderAndEncodePageOptions {
	readonly source: PdfSource;
	readonly pageIndex: number;
	readonly ppi: number;
	readonly format: OutputImageFormat;
	readonly signal?: AbortSignal;
	/** Whether to also convert the encoded image to a data URL. */
	readonly includeDataUrl?: boolean;
}

export interface EncodedPageImage {
	readonly width: number;
	readonly height: number;
	readonly pixels: number;
	readonly bytes: number;
	readonly dataUrl: string | null;
}

const estimateDataUrlBytes = (dataUrl: string): number => {
	const comma = dataUrl.indexOf(',');
	if (comma < 0) {
		return 0;
	}
	const header = dataUrl.slice(0, comma);
	const payload = dataUrl.slice(comma + 1);
	if (!header.includes(';base64')) {
		return payload.length;
	}
	const padding = payload.endsWith('==') ? 2 : payload.endsWith('=') ? 1 : 0;
	return Math.max(0, Math.floor((payload.length * 3) / 4) - padding);
};

const canvasToBlob = (
	canvas: HTMLCanvasElement,
	format: OutputImageFormat,
): Promise<Blob | null> => {
	return new Promise<Blob | null>((resolve) => {
		canvas.toBlob((blob) => resolve(blob), format);
	});
};

const bytesToBase64 = (bytes: Uint8Array): string => {
	const chunkSize = 0x8000;
	let binary = '';
	for (let i = 0; i < bytes.length; i += chunkSize) {
		binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
	}
	return btoa(binary);
};

const blobToDataUrl = async (blob: Blob, signal?: AbortSignal): Promise<string> => {
	throwIfAborted(signal);
	const bytes = new Uint8Array(await blob.arrayBuffer());
	throwIfAborted(signal);
	const type = blob.type || 'image/png';
	return `data:${type};base64,${bytesToBase64(bytes)}`;
};

interface CanvasEncoding {
	readonly bytes: number;
	readonly dataUrl: string | null;
}

const encodeCanvas = async (
	canvas: HTMLCanvasElement,
	format: OutputImageFormat,
	options: { signal?: AbortSignal; includeDataUrl?: boolean },
): Promise<CanvasEncoding> => {
	const { signal } = options;
	throwIfAborted(signal);

	if (typeof canvas.toBlob === 'function') {
		const blob = await canvasToBlob(canvas, format);
		throwIfAborted(signal);
		if (!blob) {
			throw new Error(`Canvas returned an empty ${format} image.`);
		}
		if (blob.type && blob.type !== format) {
			throw new Error(`Canvas encoded ${blob.type} instead of ${format}.`);
		}

		let dataUrl: string | null = null;
		if (options.includeDataUrl) {
			dataUrl = await blobToDataUrl(blob, signal);
			if (!dataUrl || dataUrl === 'data:,' || !dataUrl.startsWith(`data:${format};`)) {
				throw new Error(`Canvas returned an invalid ${format} data URL.`);
			}
		}
		return { bytes: blob.size, dataUrl };
	}

	const dataUrl = canvas.toDataURL(format);
	if (!dataUrl || dataUrl === 'data:,' || !dataUrl.startsWith(`data:${format};`)) {
		throw new Error(`Canvas returned an invalid ${format} data URL.`);
	}
	return {
		bytes: estimateDataUrlBytes(dataUrl),
		dataUrl: options.includeDataUrl ? dataUrl : null,
	};
};

/**
 * Renders and encodes one PDF page using the same canvas sizing, render settings,
 * and encoding path used for final insertion.
 */
export const renderAndEncodePage = async (
	options: RenderAndEncodePageOptions,
): Promise<EncodedPageImage> => {
	const { source, pageIndex, ppi, format, signal } = options;
	const { width, height } = getPageCanvasSize(source.getPageSize(pageIndex), ppi);
	const canvas = document.createElement('canvas');
	canvas.width = width;
	canvas.height = height;

	try {
		throwIfAborted(signal);
		try {
			await source.renderPage(pageIndex, ppiToScale(ppi), canvas, { signal });
		} catch (error) {
			if (isAbortError(error) || signal?.aborted) {
				throw createAbortError();
			}
			if (error instanceof PdfInsertError && error.code === 'renderFailed') {
				throw error;
			}
			throw new PdfInsertError('renderFailed', getErrorMessage(error) || 'Render failed.', {
				pageIndex,
				cause: error,
			});
		}

		throwIfAborted(signal);

		let encoded: CanvasEncoding;
		try {
			encoded = await encodeCanvas(canvas, format, {
				signal,
				includeDataUrl: options.includeDataUrl ?? false,
			});
		} catch (error) {
			if (isAbortError(error) || signal?.aborted) {
				throw createAbortError();
			}
			throw new PdfInsertError(
				'encodeFailed',
				getErrorMessage(error) || `Failed to encode page as ${format}.`,
				{ pageIndex, cause: error },
			);
		}

		throwIfAborted(signal);

		return {
			width,
			height,
			pixels: width * height,
			bytes: encoded.bytes,
			dataUrl: encoded.dataUrl,
		};
	} finally {
		// Release the bitmap backing store promptly.
		canvas.width = 0;
		canvas.height = 0;
	}
};
