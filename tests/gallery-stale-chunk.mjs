import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deflateSync } from 'node:zlib';
import { chromium } from 'playwright';
import { ensurePreview } from './helpers/preview.mjs';

function crc32(buf) {
    let crc = 0xffffffff;
    for (let i = 0; i < buf.length; i += 1) {
        crc ^= buf[i];
        for (let j = 0; j < 8; j += 1) {
            const mask = -(crc & 1);
            crc = (crc >>> 1) ^ (0xedb88320 & mask);
        }
    }
    return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
    const typeBuf = Buffer.from(type);
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])));
    return Buffer.concat([len, typeBuf, data, crc]);
}

function buildProgressPng() {
    const width = 64;
    const height = 64;
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(width, 0);
    ihdr.writeUInt32BE(height, 4);
    ihdr[8] = 8;
    ihdr[9] = 2;
    const rows = [];
    for (let y = 0; y < height; y += 1) {
        rows.push(Buffer.from([0]));
        rows.push(Buffer.alloc(width * 3, 180));
    }
    return Buffer.concat([
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
        pngChunk('IHDR', ihdr),
        pngChunk('IDAT', deflateSync(Buffer.concat(rows))),
        pngChunk('IEND', Buffer.alloc(0)),
    ]);
}

const PROGRESS_PNG = buildProgressPng();
const PHOTO_URL = 'https://res.cloudinary.com/demo/image/upload/v1/checkin-photo-1.png';

const ATHLETE = {
    id: 5,
    username: 'gallery_athlete',
    name: 'Galleri Utøver',
    role: 'athlete',
    is_archived: false,
    unreadCheckins: 0,
};

const ATHLETE_DATA = {
    dietPlan: '',
    workoutPlan: '',
    stepGoal: 10000,
    totalWeeks: 4,
    startDate: '2026-08-01',
    isPaused: false,
    pausedAt: null,
    periods: [],
    currentPeriodId: null,
    startingWeight: 80,
    checkins: [
        {
            id: 42,
            date: '2026-08-10',
            timestamp: Date.parse('2026-08-10T10:00:00Z'),
            weight: 79.5,
            images: [PHOTO_URL],
        },
    ],
    galleryImages: [],
};

async function installApiMocks(page, data) {
    await page.route('https://res.cloudinary.com/**', async (route) => {
        await route.fulfill({
            status: 200,
            contentType: 'image/png',
            body: PROGRESS_PNG,
        });
    });

    await page.route('**/.netlify/functions/**', async (route) => {
        const url = route.request().url();
        if (url.includes('/data')) {
            return route.fulfill({
                status: 200,
                contentType: 'application/json',
                body: JSON.stringify(data),
            });
        }
        return route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
    });
}

async function seedAthleteGallerySession(page, data) {
    await page.addInitScript(({ athlete, userData }) => {
        const now = Date.now();
        localStorage.setItem('jnm_session', JSON.stringify({
            user: athlete,
            token: 'athlete-token',
            expiresAt: now + 30 * 24 * 60 * 60 * 1000,
            savedAt: now,
        }));
        localStorage.setItem(
            `jnm_cache_user-data-${athlete.id}`,
            JSON.stringify({ data: userData, timestamp: now })
        );
        localStorage.setItem('jnm_ui_state', JSON.stringify({
            userId: athlete.id,
            activeTab: 'gallery',
            showWeightHistory: false,
            viewingClientId: null,
            scrollY: 0,
            savedAt: now,
        }));
    }, { athlete: ATHLETE, userData: data });
}

test('Playwright: stale ImageModal chunk prompts reload and recovers gallery lightbox', { timeout: 180_000 }, async (t) => {
    let browser;
    let preview;
    try {
        preview = await ensurePreview({ prefix: 'jnm-stale-chunk-preview-' });
    } catch (error) {
        if (process.env.CI) throw error;
        t.skip(`Could not start preview server: ${error.message}`);
        return;
    }

    try {
        browser = await chromium.launch({ headless: true });
    } catch (error) {
        await preview.stop();
        const message = `Playwright Chromium missing (${error.message}). Run: npx playwright install chromium`;
        if (process.env.CI) throw new Error(message);
        t.skip(message);
        return;
    }

    const consoleErrors = [];
    const pageErrors = [];
    let page;

    try {
        const context = await browser.newContext({
            viewport: { width: 320, height: 568 },
            deviceScaleFactor: 1,
            locale: 'nb-NO',
            serviceWorkers: 'block',
        });
        page = await context.newPage();
        page.on('console', (msg) => {
            if (msg.type() === 'error') consoleErrors.push(msg.text());
        });
        page.on('pageerror', (error) => {
            pageErrors.push(error.message || String(error));
        });

        await installApiMocks(page, ATHLETE_DATA);
        await seedAthleteGallerySession(page, ATHLETE_DATA);
        await page.goto(`${preview.base}/`, { waitUntil: 'networkidle' });

        const tile = page.locator('main button[aria-label^="Vis "]').first();
        await tile.waitFor({ timeout: 15_000 });

        let failChunk = true;
        let staleChunkHits = 0;
        await page.route('**/assets/ImageModal-*.js', async (route) => {
            if (failChunk) {
                staleChunkHits += 1;
                return route.fulfill({
                    status: 404,
                    contentType: 'text/plain',
                    body: 'Not Found',
                });
            }
            return route.continue();
        });

        await tile.click();

        const updateHeading = page.getByRole('heading', { name: 'Appen er oppdatert' });
        await updateHeading.waitFor({ timeout: 10_000 });
        assert.ok(staleChunkHits >= 1, 'should have intercepted ImageModal chunk request');
        await page.getByText('Last inn appen på nytt for å fortsette.').waitFor({ timeout: 5_000 });

        const reloadButton = page.getByRole('button', { name: 'Last inn på nytt' });
        await reloadButton.waitFor({ timeout: 5_000 });
        assert.equal(await page.getByRole('button', { name: 'Prøv igjen' }).count(), 0);
        assert.equal(await page.getByRole('heading', { name: 'Noe gikk galt' }).count(), 0);

        const metrics = await page.evaluate(() => {
            const btn = [...document.querySelectorAll('button')].find(
                (el) => el.textContent?.trim() === 'Last inn på nytt'
            );
            const rect = btn.getBoundingClientRect();
            return {
                tagName: btn.tagName,
                width: rect.width,
                height: rect.height,
                overflowX: document.documentElement.scrollWidth > document.documentElement.clientWidth,
            };
        });
        assert.equal(metrics.tagName, 'BUTTON');
        assert.ok(metrics.width >= 44 && metrics.height >= 44, `button tap target too small: ${metrics.width}x${metrics.height}`);
        assert.equal(metrics.overflowX, false, 'update card should fit 320px viewport without horizontal overflow');

        await page.evaluate(() => { window.__beforeReload = true; });
        failChunk = false;
        await Promise.all([
            page.waitForEvent('load'),
            reloadButton.click(),
        ]);

        await tile.waitFor({ timeout: 15_000 });
        assert.equal(await page.evaluate(() => window.__beforeReload), undefined, 'page should have reloaded');

        await tile.click();
        const lightbox = page.getByRole('dialog', { name: 'Bildevisning' });
        await lightbox.waitFor({ timeout: 15_000 });

        await context.close();

        const brokenData = { ...ATHLETE_DATA, galleryImages: [null] };
        const errorContext = await browser.newContext({
            viewport: { width: 320, height: 568 },
            deviceScaleFactor: 1,
            locale: 'nb-NO',
            serviceWorkers: 'block',
        });
        page = await errorContext.newPage();
        await installApiMocks(page, brokenData);
        await seedAthleteGallerySession(page, brokenData);
        await page.goto(`${preview.base}/`, { waitUntil: 'networkidle' });

        await page.getByRole('heading', { name: 'Noe gikk galt' }).waitFor({ timeout: 15_000 });
        await page.getByRole('button', { name: 'Prøv igjen' }).waitFor({ timeout: 5_000 });
        assert.equal(await page.getByRole('heading', { name: 'Appen er oppdatert' }).count(), 0);
        assert.equal(await page.getByRole('button', { name: 'Last inn på nytt' }).count(), 0);

        await errorContext.close();
    } catch (error) {
        const state = await page?.evaluate(() => `${location.href}\n${document.body.innerText.slice(0, 600)}`).catch(() => '');
        error.message += `\nside: ${state}\nkonsoll: ${consoleErrors.join(' | ')}\nsidefeil: ${pageErrors.join(' | ')}`;
        throw error;
    } finally {
        await browser.close();
        await preview.stop();
    }
});
