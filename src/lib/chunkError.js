const CHUNK_LOAD_PATTERNS = [
    'failed to fetch dynamically imported module',
    'importing a module script failed',
    'error loading dynamically imported module',
    'unable to preload css',
    'loading chunk',
    'loading css chunk',
];

export const isChunkLoadError = (error) => {
    if (!error || typeof error !== 'object') return false;
    if (error.name === 'ChunkLoadError') return true;
    if (typeof error.message !== 'string') return false;
    const message = error.message.toLowerCase();
    return CHUNK_LOAD_PATTERNS.some((pattern) => message.includes(pattern));
};
