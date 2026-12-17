// Inject renderToString markup into dist HTML; client createRoot replaces it on load.
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { createServer } from 'vite';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const DIST = path.join(ROOT, 'dist');

const inject = (rel, markup) => {
    const filePath = path.join(DIST, rel);
    const html = readFileSync(filePath, 'utf8');
    if (!html.includes('<div id="root"></div>')) {
        throw new Error(`Expected empty #root in ${rel}`);
    }
    writeFileSync(filePath, html.replace('<div id="root"></div>', `<div id="root">${markup}</div>`));
};

const vite = await createServer({
    root: ROOT,
    configFile: path.join(ROOT, 'vite.config.js'),
    server: { middlewareMode: true },
    appType: 'custom',
    logLevel: 'error',
});

try {
    const [{ default: IconProvider }, { default: CoachingLandingPage }, { LegalPage }] = await Promise.all([
        vite.ssrLoadModule('/src/components/IconProvider.jsx'),
        vite.ssrLoadModule('/src/coaching/CoachingLandingPage.jsx'),
        vite.ssrLoadModule('/src/legal/LegalPage.jsx'),
    ]);

    inject('coaching/index.html', renderToString(
        createElement(IconProvider, null, createElement(CoachingLandingPage))
    ));
    inject('personvern/index.html', renderToString(
        createElement(LegalPage, { isSupport: false })
    ));
    inject('support/index.html', renderToString(
        createElement(LegalPage, { isSupport: true })
    ));

    console.log('Prerendered /, /personvern/, /support/');
} finally {
    await vite.close();
}
