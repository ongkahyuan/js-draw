import {
	createSelection,
	getSelectedPageCount,
	getSelectedPageIndices,
	selectAll,
	selectNone,
	setPageSelected,
	shiftClickPage,
	togglePage,
} from './selection';

describe('selection', () => {
	test('toggles a single page and updates the anchor', () => {
		let state = createSelection(4, true);
		state = togglePage(state, 2);
		expect(state.selected).toEqual([true, true, false, true]);
		expect(state.anchor).toBe(2);
		expect(getSelectedPageIndices(state)).toEqual([0, 1, 3]);
		expect(getSelectedPageCount(state)).toBe(3);
	});

	test('selects all and none', () => {
		let state = createSelection(3, true);
		state = setPageSelected(state, 1, false);
		state = selectNone(state);
		expect(state.selected).toEqual([false, false, false]);
		expect(getSelectedPageCount(state)).toBe(0);

		state = selectAll(state);
		expect(state.selected).toEqual([true, true, true]);
		expect(getSelectedPageCount(state)).toBe(3);
	});

	test('shift-click selects a contiguous range from the anchor', () => {
		let state = createSelection(5, false);
		state = setPageSelected(state, 1, true);
		state = shiftClickPage(state, 3, true);
		expect(state.selected).toEqual([false, true, true, true, false]);
		expect(state.anchor).toBe(1);
	});

	test('shift-click can deselect a range and keeps the anchor', () => {
		let state = createSelection(5, true);
		state = setPageSelected(state, 1, true);
		state = shiftClickPage(state, 3, false);
		expect(state.selected).toEqual([true, false, false, false, true]);
		expect(state.anchor).toBe(1);
	});
});
