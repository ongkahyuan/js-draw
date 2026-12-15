import { checkPixelLimits, getMaxPpiForPage, getMaxPpiForPages } from './limits';
import { getPageCanvasSize } from './layout';

const letter = { width: 612, height: 792 };

const totalPixelsAt = (sizes: { width: number; height: number }[], ppi: number) => {
	return sizes.reduce((sum, size) => {
		const { width, height } = getPageCanvasSize(size, ppi);
		return sum + width * height;
	}, 0);
};

describe('limits', () => {
	test('per-page cap triggers and identifies the page', () => {
		const result = checkPixelLimits([letter, letter], 150, {
			maxPixelsPerPage: 2_000_000,
			maxTotalPixels: 128_000_000,
		});
		expect(result.perPageViolations).toHaveLength(2);
		expect(result.perPageViolations[0].pageIndex).toBe(0);
		expect(result.perPageViolations[1].pageIndex).toBe(1);
		expect(result.overTotalLimit).toBe(false);
	});

	test('total cap triggers', () => {
		const result = checkPixelLimits([letter, letter], 150, {
			maxPixelsPerPage: 24_000_000,
			maxTotalPixels: 3_000_000,
		});
		expect(result.perPageViolations).toHaveLength(0);
		expect(result.overTotalLimit).toBe(true);
		expect(result.totalMaxPpi).not.toBeNull();
	});

	test('calculates the maximum fitting PPI for a page', () => {
		const maxPixels = 2_000_000;
		const maxPpi = getMaxPpiForPage(letter, maxPixels);
		const atMax = getPageCanvasSize(letter, maxPpi);
		const above = getPageCanvasSize(letter, maxPpi + 1);
		expect(atMax.width * atMax.height).toBeLessThanOrEqual(maxPixels);
		expect(above.width * above.height).toBeGreaterThan(maxPixels);
	});

	test('calculates the maximum fitting PPI for multiple pages', () => {
		const sizes = [letter, letter];
		const maxPixels = 3_000_000;
		const maxPpi = getMaxPpiForPages(sizes, maxPixels);
		expect(totalPixelsAt(sizes, maxPpi)).toBeLessThanOrEqual(maxPixels);
		expect(totalPixelsAt(sizes, maxPpi + 1)).toBeGreaterThan(maxPixels);
	});

	test('reports the soft warning threshold separately from hard caps', () => {
		const result = checkPixelLimits([letter, letter], 150, {
			maxPixelsPerPage: 24_000_000,
			maxTotalPixels: 128_000_000,
			softWarningPixels: 4_000_000,
		});
		expect(result.softWarning).toBe(true);
		expect(result.perPageViolations).toHaveLength(0);
		expect(result.overTotalLimit).toBe(false);

		const noWarning = checkPixelLimits([letter], 150, {
			maxPixelsPerPage: 24_000_000,
			maxTotalPixels: 128_000_000,
			softWarningPixels: 4_000_000,
		});
		expect(noWarning.softWarning).toBe(false);
	});
});
