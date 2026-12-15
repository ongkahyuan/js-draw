export interface PageSelectionState {
	readonly selected: readonly boolean[];
	readonly anchor: number | null;
}

export const createSelection = (
	pageCount: number,
	initiallySelected: boolean = true,
): PageSelectionState => {
	return {
		selected: Array.from({ length: pageCount }, () => initiallySelected),
		anchor: null,
	};
};

export const setPageSelected = (
	state: PageSelectionState,
	pageIndex: number,
	selected: boolean,
): PageSelectionState => {
	const next = [...state.selected];
	if (pageIndex >= 0 && pageIndex < next.length) {
		next[pageIndex] = selected;
	}
	return {
		selected: next,
		anchor: pageIndex >= 0 && pageIndex < next.length ? pageIndex : state.anchor,
	};
};

export const togglePage = (state: PageSelectionState, pageIndex: number): PageSelectionState => {
	if (pageIndex < 0 || pageIndex >= state.selected.length) {
		return state;
	}
	return setPageSelected(state, pageIndex, !state.selected[pageIndex]);
};

export const shiftClickPage = (
	state: PageSelectionState,
	pageIndex: number,
	selected: boolean,
): PageSelectionState => {
	if (pageIndex < 0 || pageIndex >= state.selected.length) {
		return state;
	}

	const anchor = state.anchor ?? pageIndex;
	const start = Math.min(anchor, pageIndex);
	const end = Math.max(anchor, pageIndex);
	const next = [...state.selected];

	for (let i = start; i <= end; i++) {
		next[i] = selected;
	}

	return {
		selected: next,
		anchor,
	};
};

export const selectAll = (state: PageSelectionState): PageSelectionState => ({
	selected: state.selected.map(() => true),
	anchor: state.anchor,
});

export const selectNone = (state: PageSelectionState): PageSelectionState => ({
	selected: state.selected.map(() => false),
	anchor: state.anchor,
});

export const getSelectedPageIndices = (state: PageSelectionState): number[] => {
	const result: number[] = [];
	for (let i = 0; i < state.selected.length; i++) {
		if (state.selected[i]) {
			result.push(i);
		}
	}
	return result;
};

export const getSelectedPageCount = (state: PageSelectionState): number => {
	return state.selected.reduce((count, selected) => count + (selected ? 1 : 0), 0);
};
