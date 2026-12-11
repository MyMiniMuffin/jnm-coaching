import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isChunkLoadError } from '../src/lib/chunkError.js';

test('isChunkLoadError matches dynamic import and chunk load errors across browsers', () => {
    const cases = [
        new TypeError('Failed to fetch dynamically imported module: https://app.example/assets/ImageModal-abc123.js'),
        new TypeError('Importing a module script failed.'),
        new TypeError('error loading dynamically imported module: https://app.example/assets/ImageModal-abc123.js'),
        new Error('Unable to preload CSS for /assets/GalleryView-abc123.css'),
        new Error('Loading chunk 12 failed.'),
        new Error('Loading CSS chunk 4 failed.'),
        new TypeError('FAILED TO FETCH DYNAMICALLY IMPORTED MODULE'),
        Object.assign(new Error('Something went wrong'), { name: 'ChunkLoadError' }),
        { name: 'ChunkLoadError' },
    ];

    for (const error of cases) {
        assert.equal(isChunkLoadError(error), true);
    }
});

test('isChunkLoadError rejects non-chunk errors and non-error inputs', () => {
    const cases = [
        new TypeError("Cannot read properties of undefined (reading 'date')"),
        new Error('Network request failed'),
        null,
        undefined,
        'Failed to fetch dynamically imported module',
        123,
        true,
        {},
    ];

    for (const value of cases) {
        assert.equal(isChunkLoadError(value), false);
    }
});
