const svgNamespace = 'http://www.w3.org/2000/svg';

/** Creates a document-shaped icon with a "PDF" glyph. */
export const createPdfIcon = (): SVGElement => {
	const icon = document.createElementNS(svgNamespace, 'svg');
	icon.setAttribute('viewBox', '0 0 100 100');
	icon.setAttribute('aria-hidden', 'true');

	const page = document.createElementNS(svgNamespace, 'path');
	page.setAttribute('d', 'M25,5 L65,5 L80,20 L80,95 L25,95 Z');
	page.setAttribute('fill', 'none');
	page.setAttribute('stroke', 'var(--icon-color)');
	page.setAttribute('stroke-width', '6');
	page.setAttribute('stroke-linejoin', 'round');

	const fold = document.createElementNS(svgNamespace, 'path');
	fold.setAttribute('d', 'M65,5 L65,20 L80,20');
	fold.setAttribute('fill', 'none');
	fold.setAttribute('stroke', 'var(--icon-color)');
	fold.setAttribute('stroke-width', '6');
	fold.setAttribute('stroke-linejoin', 'round');

	const label = document.createElementNS(svgNamespace, 'text');
	label.setAttribute('x', '52');
	label.setAttribute('y', '66');
	label.setAttribute('text-anchor', 'middle');
	label.setAttribute('fill', 'var(--icon-color)');
	label.setAttribute('font-family', 'sans-serif');
	label.setAttribute('font-size', '24');
	label.setAttribute('font-weight', 'bold');
	label.textContent = 'PDF';

	icon.replaceChildren(page, fold, label);
	return icon;
};

export default createPdfIcon;
