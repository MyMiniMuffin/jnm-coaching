// On-page SEO: canonical homepage, robots/sitemap, noindex for private shells,
// legal meta, heading hierarchy, and JSON-LD facts already present in the repo.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFileSync, existsSync } from 'node:fs';
import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = fileURLToPath(new URL('..', import.meta.url));
const read = (rel) => readFileSync(path.join(root, rel), 'utf8');

test('homepage canonical and og:url point at / not /coaching/', () => {
    const html = read('coaching/index.html');
    assert.match(html, /<link rel="canonical" href="https:\/\/jnmcoaching\.no\/">/);
    assert.match(html, /property="og:url" content="https:\/\/jnmcoaching\.no\/"/);
    assert.doesNotMatch(html, /https:\/\/jnmcoaching\.no\/coaching\//);
    assert.match(html, /lang="nb"/);
});

test('homepage includes WebSite and Organization JSON-LD for jnmcoaching.no', () => {
    const html = read('coaching/index.html');
    assert.match(html, /application\/ld\+json/);
    assert.match(html, /"@type":\s*"WebSite"/);
    assert.match(html, /"@type":\s*\["Organization",\s*"ProfessionalService"\]/);
    assert.match(html, /"url":\s*"https:\/\/jnmcoaching\.no\/"/);
    assert.match(html, /"name":\s*"JNM Coaching"/);
    assert.match(html, /"email":\s*"kontakt@perfectmorning\.dev"/);
    assert.match(html, /"name":\s*"Perfect Morning AS"/);
    assert.doesNotMatch(html, /"telephone"/);
    assert.doesNotMatch(html, /"address"/);
    assert.doesNotMatch(html, /"priceRange"/);
});

test('robots.txt allows public pages and disallows private paths', () => {
    const robots = read('public/robots.txt');
    assert.match(robots, /Allow:\s*\/$/m);
    assert.match(robots, /Allow:\s*\/personvern\//);
    assert.match(robots, /Allow:\s*\/support\//);
    assert.match(robots, /Disallow:\s*\/app\//);
    assert.match(robots, /Disallow:\s*\/oppstart\//);
    assert.match(robots, /Disallow:\s*\/\.netlify\/functions\//);
    assert.match(robots, /Disallow:\s*\/api\//);
    assert.match(robots, /Sitemap:\s*https:\/\/jnmcoaching\.no\/sitemap\.xml/);
});

test('sitemap.xml lists only public canonical URLs', () => {
    const sitemap = read('public/sitemap.xml');
    assert.match(sitemap, /<loc>https:\/\/jnmcoaching\.no\/<\/loc>/);
    assert.match(sitemap, /<loc>https:\/\/jnmcoaching\.no\/personvern\/<\/loc>/);
    assert.match(sitemap, /<loc>https:\/\/jnmcoaching\.no\/support\/<\/loc>/);
    assert.doesNotMatch(sitemap, /\/coaching\//);
    assert.doesNotMatch(sitemap, /\/app\//);
    assert.doesNotMatch(sitemap, /\/oppstart\//);
});

test('server maps .xml to application/xml', () => {
    assert.match(read('server.mjs'), /\.xml': 'application\/xml(?:; charset=utf-8)?'/);
});

test('app shell is noindex; oppstart stays noindex', () => {
    assert.match(read('index.html'), /<meta name="robots" content="noindex, nofollow">/);
    assert.match(read('oppstart/index.html'), /<meta name="robots" content="noindex, nofollow">/);
    assert.match(read('index.html'), /lang="nb"/);
    assert.match(read('oppstart/index.html'), /lang="nb"/);
});

test('legal pages have description, canonical, robots, og, theme-color and favicons', () => {
    for (const [rel, canonical] of [
        ['personvern/index.html', 'https://jnmcoaching.no/personvern/'],
        ['support/index.html', 'https://jnmcoaching.no/support/'],
    ]) {
        const html = read(rel);
        assert.match(html, /lang="nb"/);
        assert.match(html, /<meta name="description" content="[^"]+">/);
        assert.match(html, new RegExp(`<link rel="canonical" href="${canonical.replaceAll('.', '\\.')}">`));
        assert.match(html, /<meta name="robots" content="index, follow">/);
        assert.match(html, /property="og:url"/);
        assert.match(html, /property="og:title"/);
        assert.match(html, /property="og:description"/);
        assert.match(html, /property="og:image"/);
        assert.match(html, /property="og:locale" content="nb_NO"/);
        assert.match(html, /name="theme-color" content="#F7F7F4"/);
        assert.match(html, /href="\/favicon\.svg\?v=5"/);
        assert.match(html, /href="\/favicon-32\.png\?v=5"/);
        assert.match(html, /href="\/icon-192\.png"/);
    }
});

test('privacy section headings are h2 under the page h1', () => {
    const legal = read('src/legal/LegalContent.jsx');
    assert.match(legal, /<h2 className="font-semibold text-ink mb-1">Ansvarlig og kontakt<\/h2>/);
    assert.doesNotMatch(legal, /<h3 className="font-semibold text-ink mb-1">/);
    assert.match(read('src/legal/LegalPage.jsx'), /<h1 /);
});

test('public pages include twitter card tags matching og values', () => {
    const home = read('coaching/index.html');
    assert.match(home, /name="twitter:card" content="summary"/);
    assert.match(home, /name="twitter:title" content="Personlig online coaching \| JNM Coaching"/);
    assert.match(home, /name="twitter:description" content="En tydelig plan, personlig oppfølging og justeringer som passer hverdagen din\."/);
    assert.match(home, /name="twitter:image" content="https:\/\/jnmcoaching\.no\/icon-512\.png"/);

    for (const [rel, title, description] of [
        ['personvern/index.html', 'Personvern – JNM Coaching', 'Personvernerklæring for JNM Coaching-appen og innlogget bruk på jnmcoaching.no.'],
        ['support/index.html', 'Hjelp og kontakt – JNM Coaching', 'Hjelp og kontakt for JNM Coaching. Kontaktinformasjon for innlogging, planer, rapporter og personvernforespørsler.'],
    ]) {
        const html = read(rel);
        assert.match(html, /name="twitter:card" content="summary"/);
        assert.match(html, new RegExp(`name="twitter:title" content="${title.replaceAll(/[.*+?^${}()|[\]\\]/g, '\\$&')}"`));
        assert.match(html, new RegExp(`name="twitter:description" content="${description.replaceAll(/[.*+?^${}()|[\]\\]/g, '\\$&')}"`));
        assert.match(html, /name="twitter:image" content="https:\/\/jnmcoaching\.no\/icon-512\.png"/);
    }
});

test('server maps favicon.ico, caches woff2, and serves an HTML 404', () => {
    const server = read('server.mjs');
    assert.match(server, /'\/favicon\.ico': 'favicon-32\.png'/);
    assert.match(server, /\\\.woff2\$\/\.test\(urlPath\)/);
    assert.match(server, /max-age=604800/);
    assert.match(server, /Ikke funnet \| JNM Coaching/);
    assert.match(server, /name="robots" content="noindex"/);
    assert.match(server, /lang="nb"/);
});

test('built dist keeps robots, sitemap and SEO head tags when present', () => {
    const dist = path.join(root, 'dist');
    const home = path.join(dist, 'coaching/index.html');
    // dist/ may exist mid-build (other tests start Vite); only assert a finished output.
    if (!existsSync(home)) return;
    assert.equal(existsSync(path.join(dist, 'robots.txt')), true);
    assert.equal(existsSync(path.join(dist, 'sitemap.xml')), true);
    const homeHtml = read('dist/coaching/index.html');
    assert.match(homeHtml, /<link rel="canonical" href="https:\/\/jnmcoaching\.no\/">/);
    assert.match(homeHtml, /application\/ld\+json/);
    assert.match(read('dist/index.html'), /noindex, nofollow/);
    assert.match(read('dist/personvern/index.html'), /rel="canonical" href="https:\/\/jnmcoaching\.no\/personvern\/"/);
    assert.match(read('dist/support/index.html'), /rel="canonical" href="https:\/\/jnmcoaching\.no\/support\/"/);
});

test('built public pages are prerendered with one h1 and non-empty root', () => {
    const home = path.join(root, 'dist/coaching/index.html');
    if (!existsSync(home)) return;

    for (const rel of ['dist/coaching/index.html', 'dist/personvern/index.html', 'dist/support/index.html']) {
        const html = read(rel);
        assert.doesNotMatch(html, /<div id="root"><\/div>/);
        const rootMatch = html.match(/<div id="root">([\s\S]*)<\/div>\s*<\/body>/);
        assert.ok(rootMatch, `${rel} should have a filled #root`);
        assert.ok(rootMatch[1].trim().length > 0, `${rel} #root should be non-empty`);
        const h1s = rootMatch[1].match(/<h1[\s>]/g) || [];
        assert.equal(h1s.length, 1, `${rel} should contain exactly one h1`);
    }
});

test('production server returns HTML 404 and favicon.ico image when dist exists', async () => {
    const home = path.join(root, 'dist/coaching/index.html');
    const favicon = path.join(root, 'dist/favicon-32.png');
    if (!existsSync(home) || !existsSync(favicon)) return;

    const port = await new Promise((resolve, reject) => {
        const probe = createServer();
        probe.listen(0, '127.0.0.1', () => {
            const { port: free } = probe.address();
            probe.close((error) => (error ? reject(error) : resolve(free)));
        });
        probe.on('error', reject);
    });

    const child = spawn(process.execPath, ['server.mjs'], {
        cwd: root,
        env: { ...process.env, PORT: String(port), NODE_ENV: 'test' },
        stdio: ['ignore', 'pipe', 'pipe'],
    });

    const base = `http://127.0.0.1:${port}`;
    const stop = () => {
        child.kill('SIGTERM');
        return Promise.race([
            new Promise((resolve) => child.once('exit', resolve)),
            new Promise((resolve) => setTimeout(resolve, 2000)),
        ]);
    };

    try {
        const readyAt = Date.now() + 15_000;
        while (Date.now() < readyAt) {
            try {
                const health = await fetch(`${base}/healthz`);
                if (health.ok) break;
            } catch {
                // wait for listen
            }
            await new Promise((resolve) => setTimeout(resolve, 100));
        }

        const missing = await fetch(`${base}/denne-siden-finnes-ikke`);
        assert.equal(missing.status, 404);
        assert.match(missing.headers.get('content-type') || '', /text\/html/);
        const missingHtml = await missing.text();
        assert.match(missingHtml, /lang="nb"/);
        assert.match(missingHtml, /name="robots" content="noindex"/);
        assert.match(missingHtml, /Ikke funnet \| JNM Coaching/);
        assert.match(missingHtml, /href="\/"/);

        const ico = await fetch(`${base}/favicon.ico`);
        assert.equal(ico.status, 200);
        assert.match(ico.headers.get('content-type') || '', /image\/(png|x-icon|vnd\.microsoft\.icon)/);
        const bytes = Buffer.from(await ico.arrayBuffer());
        assert.ok(bytes.length > 0);
    } finally {
        await stop();
    }
});
