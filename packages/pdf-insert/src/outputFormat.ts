export type OutputImageFormat = 'image/webp' | 'image/png' | 'image/jpeg';

export const DEFAULT_OUTPUT_FORMAT: OutputImageFormat = 'image/png';

export const SUPPORTED_OUTPUT_FORMATS: readonly OutputImageFormat[] = [
	'image/webp',
	'image/png',
	'image/jpeg',
];
