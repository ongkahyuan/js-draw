import * as jsdraw from 'js-draw';
import * as pdfjsLib from 'pdfjs-dist';
import { InsertPdfWidget } from '@js-draw/pdf-insert';
import 'js-draw/styles';
import '@js-draw/pdf-insert/styles';

pdfjsLib.GlobalWorkerOptions.workerSrc = './dist/pdf.worker.min.mjs';

const editor = new jsdraw.Editor(document.body);
const toolbar = editor.addToolbar();

toolbar.addWidget(
	new InsertPdfWidget(editor, {
		pdfjsLib,
		cMapUrl: './dist/cmaps/',
		standardFontDataUrl: './dist/standard_fonts/',
	}),
);
