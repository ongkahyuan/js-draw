import { getPageCanvasSize, PdfPageSize } from './layout';

export const DEFAULT_MAX_PIXELS_PER_PAGE = 24_000_000;
export const DEFAULT_MAX_TOTAL_PIXELS = 128_000_000;
export const DEFAULT_SOFT_WARNING_PIXELS = 64_000_000;

export interface PixelLimitOptions {
	readonly maxPixelsPerPage: number;
	readonly maxTotalPixels: number;
	readonly softWarningPixels?: number;
}

export interface PagePixelInfo {
	readonly width: number;
	readonly height: number;
	readonly pixels: number;
}

export interface PixelLimitViolation {
	readonly pageIndex: number;
	readonly pixels: number;
	readonly maxPpi: number;
}

export interface PixelLimitResult {
	readonly pagePixels: PagePixelInfo[];
	readonly totalPixels: number;
	readonly perPageViolations: PixelLimitViolation[];
	readonly overTotalLimit: boolean;
	readonly totalMaxPpi: number | null;
	readonly softWarning: boolean;
}

const binarySearchMaxPpi = (fits: (ppi: number) => boolean, upperBound: number): number => {
	let low = 1;
	let high = Math.max(1, Math.floor(upperBound));
	let best = 0;

	while (low <= high) {
		const mid = Math.floor((low + high) / 2);
		if (fits(mid)) {
			best = mid;
			low = mid + 1;
		} else {
			high = mid - 1;
		}
	}

	return best;
};

/** Returns the largest integer PPI that keeps a page within `maxPixels`. */
export const getMaxPpiForPage = (pageSize: PdfPageSize, maxPixels: number): number => {
	const area = pageSize.width * pageSize.height;
	if (area <= 0 || maxPixels <= 0) {
		return 0;
	}

	const estimate = Math.sqrt(maxPixels / area) * 72;
	return binarySearchMaxPpi((ppi) => {
		const { width, height } = getPageCanvasSize(pageSize, ppi);
		return width * height <= maxPixels;
	}, estimate + 4);
};

/** Returns the largest integer PPI whose selected pages fit within `maxPixels`. */
export const getMaxPpiForPages = (pageSizes: readonly PdfPageSize[], maxPixels: number): number => {
	const totalArea = pageSizes.reduce((sum, size) => sum + size.width * size.height, 0);
	if (pageSizes.length === 0 || totalArea <= 0 || maxPixels <= 0) {
		return 0;
	}

	const estimate = Math.sqrt(maxPixels / totalArea) * 72;
	return binarySearchMaxPpi((ppi) => {
		let total = 0;
		for (const size of pageSizes) {
			const { width, height } = getPageCanvasSize(size, ppi);
			total += width * height;
			if (total > maxPixels) {
				return false;
			}
		}
		return true;
	}, estimate + 4);
};

export const checkPixelLimits = (
	pageSizes: readonly PdfPageSize[],
	ppi: number,
	options: PixelLimitOptions,
): PixelLimitResult => {
	const softWarningPixels = options.softWarningPixels ?? DEFAULT_SOFT_WARNING_PIXELS;

	const pagePixels: PagePixelInfo[] = [];
	const perPageViolations: PixelLimitViolation[] = [];
	let totalPixels = 0;

	for (let i = 0; i < pageSizes.length; i++) {
		const size = pageSizes[i];
		const { width, height } = getPageCanvasSize(size, ppi);
		const pixels = width * height;
		totalPixels += pixels;
		pagePixels.push({ width, height, pixels });

		if (pixels > options.maxPixelsPerPage) {
			perPageViolations.push({
				pageIndex: i,
				pixels,
				maxPpi: getMaxPpiForPage(size, options.maxPixelsPerPage),
			});
		}
	}

	const overTotalLimit = totalPixels > options.maxTotalPixels;
	const totalMaxPpi = overTotalLimit ? getMaxPpiForPages(pageSizes, options.maxTotalPixels) : null;

	return {
		pagePixels,
		totalPixels,
		perPageViolations,
		overTotalLimit,
		totalMaxPpi,
		softWarning: totalPixels > softWarningPixels,
	};
};
