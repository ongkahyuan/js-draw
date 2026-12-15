import { Mat33, Vec2 } from '@js-draw/math';

export interface PdfPageSize {
	readonly width: number;
	readonly height: number;
}

export const PDF_POINTS_PER_INCH = 72;

export interface CanvasSize {
	readonly width: number;
	readonly height: number;
}

export const ppiToScale = (ppi: number) => ppi / PDF_POINTS_PER_INCH;

// Avoid rounding exact integer sizes up because of floating-point error
// (e.g. 792 * 150 / 72 === 1650.0000000000002).
const ceilCanvasDimension = (value: number) => Math.ceil(value - 1e-9);

export const getPageCanvasSize = (pageSize: PdfPageSize, ppi: number): CanvasSize => {
	const scale = ppiToScale(ppi);
	return {
		width: ceilCanvasDimension(pageSize.width * scale),
		height: ceilCanvasDimension(pageSize.height * scale),
	};
};

export interface PageLayoutInput {
	readonly pageIndex: number;
	readonly size: PdfPageSize;
}

export interface PageLayout {
	readonly pageIndex: number;
	readonly widthPt: number;
	readonly heightPt: number;
	readonly canvasWidth: number;
	readonly canvasHeight: number;
	readonly xOffsetPt: number;
	readonly yOffsetPt: number;
	readonly transform: Mat33;
}

export interface DocumentLayout {
	readonly pages: PageLayout[];
	readonly widthPt: number;
	readonly heightPt: number;
}

/**
 * Computes canvas dimensions and canvas transforms for a group of selected pages.
 * On-canvas page dimensions are always in PDF points — PPI only changes raster detail.
 */
export const computeDocumentLayout = (
	pages: readonly PageLayoutInput[],
	ppi: number,
	pageGap: number = 0,
): DocumentLayout => {
	if (pages.length === 0) {
		return { pages: [], widthPt: 0, heightPt: 0 };
	}

	const maxWidthPt = Math.max(...pages.map((page) => page.size.width));

	const layouts: PageLayout[] = [];
	let yOffsetPt = 0;

	for (const page of pages) {
		const { width: widthPt, height: heightPt } = page.size;
		const { width: canvasWidth, height: canvasHeight } = getPageCanvasSize(page.size, ppi);
		const xOffsetPt = (maxWidthPt - widthPt) / 2;

		// Map from raster pixel coordinates back to PDF points.
		const sx = widthPt / canvasWidth;
		const sy = heightPt / canvasHeight;
		const transform = Mat33.translation(Vec2.of(xOffsetPt, yOffsetPt)).rightMul(
			Mat33.scaling2D(Vec2.of(sx, sy)),
		);

		layouts.push({
			pageIndex: page.pageIndex,
			widthPt,
			heightPt,
			canvasWidth,
			canvasHeight,
			xOffsetPt,
			yOffsetPt,
			transform,
		});

		yOffsetPt += heightPt + pageGap;
	}

	return {
		pages: layouts,
		widthPt: maxWidthPt,
		heightPt: yOffsetPt - pageGap,
	};
};
