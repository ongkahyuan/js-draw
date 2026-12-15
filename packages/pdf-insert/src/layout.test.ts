import { Vec2 } from '@js-draw/math';
import { computeDocumentLayout, getPageCanvasSize, ppiToScale } from './layout';

describe('layout', () => {
	test('computes canvas dimensions for a single page', () => {
		const size = { width: 612, height: 792 };
		expect(getPageCanvasSize(size, 150)).toEqual({ width: 1275, height: 1650 });
		expect(ppiToScale(150)).toBeCloseTo(150 / 72);
	});

	test('transform maps the canvas back to the page size in PDF points', () => {
		const layout = computeDocumentLayout(
			[{ pageIndex: 0, size: { width: 612, height: 792 } }],
			150,
			12,
		);
		expect(layout.pages).toHaveLength(1);
		const page = layout.pages[0];
		expect(page.canvasWidth).toBe(1275);
		expect(page.canvasHeight).toBe(1650);

		const topLeft = page.transform.transformVec2(Vec2.of(0, 0));
		const bottomRight = page.transform.transformVec2(Vec2.of(page.canvasWidth, page.canvasHeight));
		expect(topLeft.x).toBeCloseTo(0);
		expect(topLeft.y).toBeCloseTo(0);
		expect(bottomRight.x).toBeCloseTo(612);
		expect(bottomRight.y).toBeCloseTo(792);
	});

	test('stacks two pages vertically with a gap', () => {
		const layout = computeDocumentLayout(
			[
				{ pageIndex: 0, size: { width: 612, height: 792 } },
				{ pageIndex: 1, size: { width: 612, height: 792 } },
			],
			150,
			12,
		);
		expect(layout.pages[0].yOffsetPt).toBe(0);
		expect(layout.pages[1].yOffsetPt).toBe(792 + 12);
		expect(layout.widthPt).toBe(612);
		expect(layout.heightPt).toBe(792 * 2 + 12);
	});

	test('centers pages of different widths', () => {
		const layout = computeDocumentLayout(
			[
				{ pageIndex: 0, size: { width: 612, height: 792 } },
				{ pageIndex: 1, size: { width: 306, height: 396 } },
			],
			150,
			12,
		);
		expect(layout.widthPt).toBe(612);
		expect(layout.pages[0].xOffsetPt).toBe(0);
		expect(layout.pages[1].xOffsetPt).toBe((612 - 306) / 2);

		const secondTopLeft = layout.pages[1].transform.transformVec2(Vec2.of(0, 0));
		expect(secondTopLeft.x).toBeCloseTo(153);
		expect(secondTopLeft.y).toBeCloseTo(792 + 12);
	});

	test('PPI changes raster detail but not on-canvas page size', () => {
		const size = { width: 612, height: 792 };
		const layout150 = computeDocumentLayout([{ pageIndex: 0, size }], 150, 12);
		const layout300 = computeDocumentLayout([{ pageIndex: 0, size }], 300, 12);

		expect(layout300.pages[0].canvasWidth).toBe(layout150.pages[0].canvasWidth * 2);
		expect(layout300.pages[0].canvasHeight).toBe(layout150.pages[0].canvasHeight * 2);

		for (const layout of [layout150, layout300]) {
			const page = layout.pages[0];
			const bottomRight = page.transform.transformVec2(
				Vec2.of(page.canvasWidth, page.canvasHeight),
			);
			expect(bottomRight.x).toBeCloseTo(612);
			expect(bottomRight.y).toBeCloseTo(792);
		}
	});
});
