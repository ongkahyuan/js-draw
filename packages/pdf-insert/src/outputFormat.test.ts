import { DEFAULT_OUTPUT_FORMAT, SUPPORTED_OUTPUT_FORMATS } from './outputFormat';

describe('outputFormat', () => {
	test('offers WebP, PNG, and JPEG with PNG as the default', () => {
		expect(SUPPORTED_OUTPUT_FORMATS).toEqual(['image/webp', 'image/png', 'image/jpeg']);
		expect(DEFAULT_OUTPUT_FORMAT).toBe('image/png');
	});
});
