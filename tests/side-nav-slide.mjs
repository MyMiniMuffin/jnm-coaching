import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { ensurePreview } from './helpers/preview.mjs';

const EXTERNAL_BASE = process.env.AUDIT_BASE || '';

const ATHLETE = {
    id: 'athlete-1',
    username: 'demo_athlete',
    name: 'Ada Utøver',
    role: 'athlete',
    is_archived: false,
};

const ATHLETE_DATA = {
    dietPlan: '',
    workoutPlan: '',
    stepGoal: 10000,
    totalWeeks: 12,
    startDate: '2026-08-01',
    isPaused: false,
    pausedAt: null,
    periods: [{
        id: 'period-1',
        name: 'Høst 2026',
        startDate: '2026-08-01',
        endDate: null,
        startingWeight: 78.4,
        goalWeight: 72,
        isActive: true,
    }],
    currentPeriodId: 'period-1',
    startingWeight: 78.4,
    checkins: [
        {
            id: 'c1',
            date: '2026-10-20',
            timestamp: Date.parse('2026-10-20T12:00:00'),
            weight: 75.2,
            sleep: 7,
            energy: 8,
            accuracy: 8,
            strengthSessions: 3,
            cardioSessions: 2,
            stepsReached: true,
            takenSupplements: true,
            comment: '',
            images: [],
            periodId: 'period-1',
            readByCoach: false,
        },
    ],
    galleryImages: [],
};

async function openApp(page, base, { duo = false } = {}) {
    await page.route('**/.netlify/functions/**', async (route) => {
        const url = route.request().url();
        if (url.includes('/data')) {
            return route.fulfill({
                status: 200,
                contentType: 'application/json',
                body: JSON.stringify(ATHLETE_DATA),
            });
        }
        return route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
    });

    await page.addInitScript(({ user, data }) => {
        try { localStorage.removeItem('jnm_device_override'); } catch { /* */ }
        try { sessionStorage.removeItem('jnm_device_override'); } catch { /* */ }
        localStorage.setItem('jnm_session', JSON.stringify({
            user,
            token: 'test-token',
            expiresAt: Date.now() + 30 * 24 * 60 * 60 * 1000,
            savedAt: Date.now(),
        }));
        localStorage.setItem(
            `jnm_cache_user-data-${user.id}`,
            JSON.stringify({ data, timestamp: Date.now() })
        );
    }, { user: ATHLETE, data: ATHLETE_DATA });

    const url = new URL('/', base);
    if (duo) url.searchParams.set('device', 'duo');
    await page.goto(url.toString(), { waitUntil: 'networkidle' });
    if (duo) {
        await page.waitForFunction(() => document.documentElement.getAttribute('data-shell') === 'rail');
    } else {
        await page.waitForFunction(() => document.documentElement.getAttribute('data-shell') === 'wide');
    }
}

async function readNavState(page, navSelector) {
    return page.evaluate((selector) => {
        const nav = document.querySelector(selector);
        if (!nav) return null;
        const buttons = [...nav.querySelectorAll('button')];
        const activeButton = buttons.find((b) => b.getAttribute('aria-current') === 'page') || null;
        const inactiveButton = buttons.find((b) => b.getAttribute('aria-current') !== 'page') || null;

        const indicators = [...nav.querySelectorAll('*')].filter((el) => {
            if (el.closest('button')) return false;
            const style = getComputedStyle(el);
            if (style.display === 'none' || style.visibility === 'hidden' || Number.parseFloat(style.opacity) === 0) {
                return false;
            }
            const bg = style.backgroundColor;
            if (!bg || bg === 'rgba(0, 0, 0, 0)' || bg === 'transparent') return false;
            const rect = el.getBoundingClientRect();
            return rect.width > 0 && rect.height > 0;
        });

        const toRect = (el) => {
            if (!el) return null;
            const r = el.getBoundingClientRect();
            return { top: r.top, left: r.left, width: r.width, height: r.height };
        };

        let buttonAboveIndicator = null;
        if (activeButton && indicators.length === 1) {
            const r = activeButton.getBoundingClientRect();
            const stack = document.elementsFromPoint(r.left + r.width / 2, r.top + r.height / 2);
            const btnIdx = stack.findIndex((el) => el === activeButton || activeButton.contains(el));
            const indIdx = stack.indexOf(indicators[0]);
            buttonAboveIndicator = btnIdx >= 0 && (indIdx === -1 || btnIdx < indIdx);
        }

        return {
            indicatorCount: indicators.length,
            transitionDuration: indicators[0] && getComputedStyle(indicators[0]).transitionDuration,
            indicatorRect: toRect(indicators[0] || null),
            activeIndex: buttons.indexOf(activeButton),
            activeRect: toRect(activeButton),
            activeButtonBg: activeButton ? getComputedStyle(activeButton).backgroundColor : null,
            inactiveButtonBg: inactiveButton ? getComputedStyle(inactiveButton).backgroundColor : null,
            buttonBgs: buttons.map((b) => getComputedStyle(b).backgroundColor),
            buttonAboveIndicator,
            buttonRects: buttons.map((b) => toRect(b)),
        };
    }, navSelector);
}

function isOpaqueColor(color) {
    if (!color) return false;
    const rgba = color.match(/^rgba?\(\s*\d+\s*,\s*\d+\s*,\s*\d+(?:\s*,\s*([\d.]+))?\s*\)$/);
    if (!rgba) return false;
    return rgba[1] === undefined || Number.parseFloat(rgba[1]) === 1;
}

function assertAligned(indicatorRect, targetRect, label) {
    assert.ok(indicatorRect, `${label}: indicator rect present`);
    assert.ok(targetRect, `${label}: target rect present`);
    assert.ok(Math.abs(indicatorRect.top - targetRect.top) <= 1, `${label}: top ${indicatorRect.top} vs ${targetRect.top}`);
    assert.ok(Math.abs(indicatorRect.left - targetRect.left) <= 1, `${label}: left ${indicatorRect.left} vs ${targetRect.left}`);
    assert.ok(Math.abs(indicatorRect.width - targetRect.width) <= 1, `${label}: width ${indicatorRect.width} vs ${targetRect.width}`);
    assert.ok(Math.abs(indicatorRect.height - targetRect.height) <= 1, `${label}: height ${indicatorRect.height} vs ${targetRect.height}`);
}

function assertBoundedSlide(samples, startY, endY, label, tolerance = 1) {
    assert.ok(samples.length > 0, `${label}: expected sampled positions`);
    const minY = Math.min(startY, endY) - tolerance;
    const maxY = Math.max(startY, endY) + tolerance;
    const outOfBounds = samples.filter((s) => s.top < minY || s.top > maxY);
    assert.equal(
        outOfBounds.length,
        0,
        `${label}: indicator overshot [${Math.min(startY, endY).toFixed(2)}, ${Math.max(startY, endY).toFixed(2)}] ±${tolerance}px; out-of-bounds: ${JSON.stringify(outOfBounds.map((s) => ({ t: Math.round(s.t), top: Number(s.top.toFixed(2)) })))}`
    );
}

async function sampleSlide(page, navSelector, targetIndex, durationMs = 550) {
    // Start sampling before clicking so we catch every animation frame.
    const sampling = page.evaluate(({ selector, ms }) => new Promise((resolve) => {
        const nav = document.querySelector(selector);
        const findIndicator = () => [...nav.querySelectorAll('*')].find((el) => {
            if (el.closest('button')) return false;
            const style = getComputedStyle(el);
            if (style.display === 'none' || style.visibility === 'hidden' || Number.parseFloat(style.opacity) === 0) {
                return false;
            }
            const bg = style.backgroundColor;
            if (!bg || bg === 'rgba(0, 0, 0, 0)' || bg === 'transparent') return false;
            const rect = el.getBoundingClientRect();
            return rect.width > 0 && rect.height > 0;
        });

        const samples = [];
        const start = performance.now();
        const tick = (now) => {
            const ind = findIndicator();
            if (ind) samples.push({ t: now - start, top: ind.getBoundingClientRect().top });
            if (now - start < ms) {
                requestAnimationFrame(tick);
            } else {
                resolve(samples);
            }
        };
        requestAnimationFrame(tick);
    }), { selector: navSelector, ms: durationMs });

    await page.locator(`${navSelector} button`).nth(targetIndex).click();
    return sampling;
}

const SURFACES = [
    {
        name: 'Duo side rail',
        navSelector: '[data-testid="app-rail"] nav',
        viewport: { width: 430, height: 932 },
        duo: true,
        hasTouch: false,
    },
    {
        name: 'iPad sidebar',
        navSelector: '[data-testid="app-sidebar"] nav',
        viewport: { width: 1024, height: 768 },
        duo: false,
        hasTouch: true,
    },
];

test('Playwright: side navigation active indicator slides vertically', { timeout: 120_000 }, async (t) => {
    let browser;
    let preview;
    try {
        preview = await ensurePreview({ externalBase: EXTERNAL_BASE, prefix: 'jnm-slide-preview-' });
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

    const { base } = preview;

    try {
        for (const surface of SURFACES) {
            await t.test(`${surface.name}: slides smoothly and stays aligned`, async () => {
                const context = await browser.newContext({
                    viewport: surface.viewport,
                    deviceScaleFactor: 1,
                    hasTouch: surface.hasTouch,
                });
                const page = await context.newPage();
                try {
                    await openApp(page, base, { duo: surface.duo });

                    const initial = await readNavState(page, surface.navSelector);
                    assert.equal(initial.indicatorCount, 1, 'exactly one indicator');
                    assert.equal(initial.activeButtonBg, 'rgba(0, 0, 0, 0)', 'active button has no duplicate background');
                    assert.equal(initial.buttonAboveIndicator, true, 'active button sits above indicator');
                    assertAligned(initial.indicatorRect, initial.activeRect, `${surface.name} initial`);

                    const oldY = initial.activeRect.top;
                    const newY = initial.buttonRects[4].top;
                    assert.ok(newY > oldY + 80, `target item below start (${oldY} -> ${newY})`);

                    const samples = await sampleSlide(page, surface.navSelector, 4, 550);
                    const midSamples = samples.filter((s) => s.top > oldY + 5 && s.top < newY - 5);
                    assert.ok(
                        midSamples.length >= 1,
                        `${surface.name}: expected mid-transition y between ${oldY} and ${newY}, got ${JSON.stringify(samples.map((s) => Math.round(s.top)))}`
                    );
                    assertBoundedSlide(samples, oldY, newY, `${surface.name} downward slide`);

                    const settled = await readNavState(page, surface.navSelector);
                    assert.equal(settled.indicatorCount, 1, 'still one indicator after slide');
                    assert.equal(settled.activeButtonBg, 'rgba(0, 0, 0, 0)', 'no duplicate background after slide');
                    assertAligned(settled.indicatorRect, settled.activeRect, `${surface.name} settled on item 4`);

                    // Slide back up to item 1
                    const upOldY = settled.activeRect.top;
                    const upNewY = settled.buttonRects[1].top;
                    const upSamples = await sampleSlide(page, surface.navSelector, 1, 550);
                    const upMid = upSamples.filter((s) => s.top < upOldY - 5 && s.top > upNewY + 5);
                    assert.ok(
                        upMid.length >= 1,
                        `${surface.name}: expected mid-transition y between ${upOldY} and ${upNewY}, got ${JSON.stringify(upSamples.map((s) => Math.round(s.top)))}`
                    );
                    assertBoundedSlide(upSamples, upOldY, upNewY, `${surface.name} upward slide`);
                    const settledUp = await readNavState(page, surface.navSelector);
                    assertAligned(settledUp.indicatorRect, settledUp.activeRect, `${surface.name} settled on item 1`);

                    if (surface.duo) {
                        // Back pill visible on rail keeps indicator aligned
                        await page.locator(`${surface.navSelector} button`).nth(0).click();
                        await page.getByText('Se historikk', { exact: true }).click();
                        await page.waitForSelector('[data-testid="app-rail-back"]');
                        await page.waitForTimeout(400);
                        const withBack = await readNavState(page, surface.navSelector);
                        assert.equal(withBack.indicatorCount, 1);
                        assertAligned(withBack.indicatorRect, withBack.activeRect, 'Duo rail with back pill');
                        await page.getByTestId('app-rail-back').click();
                        await page.waitForFunction(() => !document.querySelector('[data-testid="app-rail-back"]'));

                        // Compact landscape rail (gap switches 0.125rem -> 0) stays aligned on a lower item
                        await page.locator(`${surface.navSelector} button`).nth(3).click();
                        await page.waitForTimeout(400);
                        await page.setViewportSize({ width: 844, height: 390 });
                        await page.waitForTimeout(400);
                        const compact = await readNavState(page, surface.navSelector);
                        assert.equal(compact.indicatorCount, 1);
                        assertAligned(compact.indicatorRect, compact.activeRect, 'Duo rail compact landscape');
                    }
                } finally {
                    await context.close();
                }
            });

            await t.test(`${surface.name}: reducedMotion moves immediately`, async () => {
                const context = await browser.newContext({
                    viewport: surface.viewport,
                    deviceScaleFactor: 1,
                    hasTouch: surface.hasTouch,
                    reducedMotion: 'reduce',
                });
                const page = await context.newPage();
                try {
                    await openApp(page, base, { duo: surface.duo });

                    const initial = await readNavState(page, surface.navSelector);
                    assert.equal(initial.indicatorCount, 1);
                    const targetY = initial.buttonRects[4].top;

                    await page.locator(`${surface.navSelector} button`).nth(4).click();
                    // Start the frame budget when React commits the tab change. Lazy
                    // loading can delay that commit independently of the CSS transition.
                    await page.waitForFunction((selector) => {
                        const target = document.querySelectorAll(selector + ' button')[4];
                        return target?.getAttribute('aria-current') === 'page';
                    }, surface.navSelector);
                    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));

                    const after = await readNavState(page, surface.navSelector);
                    assert.equal(after.indicatorCount, 1);
                    assert.equal(after.transitionDuration, '0s');
                    assert.ok(
                        Math.abs(after.indicatorRect.top - targetY) <= 1,
                        `${surface.name} reducedMotion should be at ${targetY} immediately, got ${after.indicatorRect.top}`
                    );
                    assertAligned(after.indicatorRect, after.activeRect, `${surface.name} reducedMotion`);
                } finally {
                    await context.close();
                }
            });
        }

        await t.test('Desktop sidebar (fine pointer): no sliding indicator, active button paints its own background', async () => {
            const context = await browser.newContext({
                viewport: { width: 1440, height: 900 },
                deviceScaleFactor: 1,
            });
            const page = await context.newPage();
            const navSelector = '[data-testid="app-sidebar"] nav';
            try {
                await openApp(page, base, { duo: false });

                const initial = await readNavState(page, navSelector);
                assert.equal(initial.indicatorCount, 0, 'no sidebar indicator visible on desktop');
                assert.equal(initial.activeIndex, 0, 'first item active initially');
                assert.equal(isOpaqueColor(initial.activeButtonBg), true, `active button paints opaque background, got ${initial.activeButtonBg}`);
                assert.notEqual(initial.activeButtonBg, initial.inactiveButtonBg, 'active button background differs from inactive');

                await page.locator(`${navSelector} button`).nth(4).click();
                await page.waitForTimeout(350);

                const after = await readNavState(page, navSelector);
                assert.equal(after.indicatorCount, 0, 'no sidebar indicator visible after switching item');
                assert.equal(after.activeIndex, 4, 'clicked item is now active');
                assert.equal(isOpaqueColor(after.activeButtonBg), true, `new active button paints opaque background, got ${after.activeButtonBg}`);
                assert.notEqual(after.activeButtonBg, after.inactiveButtonBg, 'new active button background differs from inactive');
                assert.equal(after.buttonBgs[0], after.inactiveButtonBg, 'previous active button returned to inactive background');
            } finally {
                await context.close();
            }
        });
    } finally {
        if (browser) await browser.close();
        await preview.stop();
    }
});
