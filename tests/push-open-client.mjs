/**
 * Coach-appen mot et mocket API: varsel-trykk åpner riktig utøver, og «lest» sendes bare
 * etter at ferske data faktisk er lastet.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { createServer } from 'vite';
import { chromium } from 'playwright';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
let server;
let browser;
let base;

before(async () => {
    server = await createServer({
        root: ROOT,
        configFile: join(ROOT, 'vite.config.js'),
        logLevel: 'error',
        server: { host: '127.0.0.1', port: 0, strictPort: false },
    });
    await server.listen();
    base = server.resolvedUrls.local[0].replace(/\/$/, '');
    browser = await chromium.launch();
});

after(async () => {
    await browser?.close();
    await server?.close();
});

const json = (route, body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });

const COACH_SESSION = () => JSON.stringify({
    user: { id: 1, username: 'coach', name: 'Coach', role: 'coach', is_archived: false },
    token: 'test-token',
    expiresAt: Date.now() + 86400000,
    savedAt: Date.now(),
});

const openCoachApp = async ({ path = '/', dataStatus = 200, loggedIn = true, users, viewport } = {}) => {
    const context = await browser.newContext({ viewport });
    const page = await context.newPage();
    const dataGets = [];
    const marks = [];
    if (loggedIn) await page.addInitScript((session) => localStorage.setItem('jnm_session', session), COACH_SESSION());
    await page.route('**/.netlify/functions/**', (route) => {
        const request = route.request();
        const url = new URL(request.url());
        if (url.pathname.endsWith('/account-deletion') && url.searchParams.get('scope') === 'pending') {
            return json(route, []);
        }
        if (url.pathname.endsWith('/users')) {
            return json(route, users ?? [{ id: 7, username: 'ada', name: 'Ada Lovelace', role: 'athlete', unreadCheckins: 1, is_archived: false }]);
        }
        if (url.pathname.endsWith('/data') && request.method() === 'GET') {
            dataGets.push(url.searchParams.get('id'));
            if (dataStatus !== 200) return json(route, { error: 'feil' }, dataStatus);
            return json(route, { checkins: [{ id: 30, date: '2026-01-05', timestamp: 1, weight: 80 }, { id: 22, date: '2025-12-29', timestamp: 0, weight: 81 }], periods: [], galleryImages: [] });
        }
        if (url.pathname.endsWith('/data') && request.method() === 'POST') {
            const body = request.postDataJSON();
            if (body.type === 'mark_checkins_read') marks.push(body);
            return json(route, { success: true, unreadTotal: 0 });
        }
        return json(route, {});
    });
    await page.goto(`${base}${path}`);
    return { context, page, dataGets, marks };
};

const openedAthlete = (dataGets) => dataGets.includes('7');

test('a service worker message opens the athlete and marks only the seen reports as read', async () => {
    const { context, page, dataGets, marks } = await openCoachApp();
    await page.getByText('Ada Lovelace').first().waitFor();
    await page.evaluate(() => navigator.serviceWorker.dispatchEvent(
        new MessageEvent('message', { data: { type: 'jnm-open-client', clientId: 7, clientName: 'Ada Lovelace' } })
    ));
    await page.waitForFunction(() => document.body.innerText.includes('Ada Lovelace'));
    await new Promise((resolve) => setTimeout(resolve, 800));
    assert.ok(openedAthlete(dataGets), 'GET /data?id=7 skal være kalt');
    assert.equal(marks.length, 1);
    assert.equal(marks[0].userId, 7);
    assert.equal(marks[0].data.upToId, 30);
    await context.close();
});

test('the deep link opens the athlete and is removed from the address bar', async () => {
    const { context, page, dataGets } = await openCoachApp({ path: '/?client=7&name=Ada%20Lovelace' });
    await page.waitForFunction(() => !location.search.includes('client='));
    await new Promise((resolve) => setTimeout(resolve, 800));
    assert.ok(openedAthlete(dataGets), 'GET /data?id=7 skal være kalt');
    await context.close();
});

test('a failed fresh load does not mark the reports as read', async () => {
    const { context, page, dataGets, marks } = await openCoachApp({ dataStatus: 500 });
    await page.getByText('Ada Lovelace').first().click();
    await new Promise((resolve) => setTimeout(resolve, 1500));
    assert.ok(openedAthlete(dataGets));
    assert.deepEqual(marks, []);
    await context.close();
});

test('a notification tapped on the login screen opens the athlete after the coach logs in', async () => {
    const { context, page, dataGets } = await openCoachApp({ loggedIn: false });
    await page.waitForLoadState('networkidle');
    await page.evaluate(() => navigator.serviceWorker.dispatchEvent(
        new MessageEvent('message', { data: { type: 'jnm-open-client', clientId: 7, clientName: 'Ada Lovelace' } })
    ));
    assert.ok(await page.evaluate(() => sessionStorage.getItem('jnm_pending_push_client')), 'målet skal huskes til innlogging');
    await page.evaluate((session) => localStorage.setItem('jnm_session', session), COACH_SESSION());
    await page.reload();
    await page.waitForFunction(() => !sessionStorage.getItem('jnm_pending_push_client'));
    await new Promise((resolve) => setTimeout(resolve, 800));
    assert.ok(openedAthlete(dataGets), 'GET /data?id=7 skal være kalt');
    await context.close();
});

test('the client-view header back button returns to the filtered athlete list', async () => {
    const { context, page } = await openCoachApp();
    await page.getByLabel('Sorter utøvere').selectOption('name');
    await page.getByRole('button', { name: 'Søk etter utøver' }).click();
    await page.getByPlaceholder('Søk etter utøver').fill('Ada');
    await page.getByText('Ada Lovelace').first().click();

    const backButton = page.getByTestId('header-client-back');
    await backButton.waitFor({ state: 'visible' });
    assert.equal(await backButton.getAttribute('aria-label'), 'Tilbake til utøverlisten');
    assert.equal((await backButton.innerText()).trim(), 'Utøvere');

    await backButton.click();
    await backButton.waitFor({ state: 'detached' });
    assert.equal(await page.getByPlaceholder('Søk etter utøver').inputValue(), 'Ada');
    assert.equal(await page.getByLabel('Sorter utøvere').inputValue(), 'name');
    assert.equal(await page.getByPlaceholder('Søk etter utøver').evaluate(el => el === document.activeElement), false);
    await page.getByRole('button', { name: 'Ny utøver' }).waitFor({ state: 'visible' });
    await page.getByText('Ada Lovelace').first().waitFor({ state: 'visible' });
    await context.close();
});

test('mobile preview returns directly to the same position in archived athletes', async (t) => {
    const users = Array.from({ length: 30 }, (_, i) => ({
        id: i + 2, username: `ada${i}`, name: `Ada Lovelace ${i}`, role: 'athlete', is_archived: true,
    }));
    const { context, page } = await openCoachApp({ users, viewport: { width: 320, height: 600 } });
    t.after(() => context.close());
    await page.getByText('Arkivert', { exact: true }).click();
    const row = page.getByText('Ada Lovelace 23', { exact: true });
    await row.evaluate(el => {
        el.scrollIntoView({ block: 'center' });
        el.addEventListener('click', () => { window.listOffset = window.scrollY; }, { once: true });
    });
    await row.click();
    const offset = await page.evaluate(() => window.listOffset);
    assert.ok(offset > 0);
    await page.getByLabel('Vis som utøver').click();
    await page.getByText('Utøvervisning', { exact: true }).waitFor();
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
    await page.getByTestId('header-client-back').click();
    await row.waitFor();
    assert.equal(await page.evaluate(() => window.scrollY), offset);
});

test('opening the app icon shows a delivered report before the users response and reconciles a fresh zero', async () => {
    const context = await browser.newContext();
    const page = await context.newPage();
    const athlete = { id: 7, name: 'Ada Lovelace', username: 'ada', role: 'athlete', unreadCheckins: 0 };
    let releaseUsers;
    const usersGate = new Promise(resolve => { releaseUsers = resolve; });

    try {
        await page.addInitScript(({ session, athlete }) => {
            localStorage.setItem('jnm_session', session);
            localStorage.setItem('jnm_cache_users-list', JSON.stringify({ timestamp: Date.now(), data: [athlete] }));
            const notifications = [{
                data: { clientId: athlete.id, clientName: athlete.name },
                close: () => { notifications.length = 0; },
            }];
            const registration = { getNotifications: async () => [...notifications] };
            Object.defineProperties(navigator.serviceWorker, {
                ready: { value: Promise.resolve(registration) },
                getRegistration: { value: async () => registration },
            });
        }, { session: COACH_SESSION(), athlete });
        await page.route('**/.netlify/functions/**', async route => {
            if (new URL(route.request().url()).pathname.endsWith('/users')) {
                await usersGate;
                return json(route, [{ ...athlete, name: 'Ada Byron' }]);
            }
            return json(route, {});
        });

        await page.goto(base);
        await page.getByRole('button', { name: /Ada Lovelace.*1 ny ukesrapport/ }).waitFor({ timeout: 5000 });
        releaseUsers();
        await page.getByRole('button', { name: /Ada Byron.*Ingen ukesrapporter ennå/ }).waitFor({ timeout: 5000 });
    } finally {
        releaseUsers();
        await context.close();
    }
});

test('iOS cold start shows delivered reports after registration while the users request is pending', async (t) => {
    const context = await browser.newContext();
    t.after(() => context.close());
    const page = await context.newPage();
    const athlete = { id: 7, name: 'Ada Lovelace', role: 'athlete', unreadCheckins: 0 };
    await page.addInitScript(({ session, athlete }) => {
        localStorage.setItem('jnm_session', session);
        localStorage.setItem('jnm_cache_users-list', JSON.stringify({ timestamp: Date.now(), data: [athlete] }));
    }, { session: COACH_SESSION(), athlete });
    await page.route('**/src/lib/platform.js*', route => route.fulfill({
        contentType: 'application/javascript',
        body: 'export const isNativeApp = () => true; export const apiFetch = fetch.bind(window);',
    }));
    await page.route('**/@capacitor_push-notifications.js*', route => route.fulfill({
        contentType: 'application/javascript',
        body: `
            const listeners = new Map();
            let registered = false;
            let notifications = [{ data: { clientId: 7 } }];
            export const PushNotifications = {
                async checkPermissions() { return { receive: 'granted' }; },
                async addListener(name, handler) {
                    listeners.set(name, handler);
                    return { remove() { if (listeners.get(name) === handler) listeners.delete(name); } };
                },
                async register() {
                    registered = true;
                    listeners.get('registration')?.({ value: 'test-device' });
                },
                async getDeliveredNotifications() {
                    if (!registered) throw new Error('registration required');
                    return { notifications };
                },
                async removeAllDeliveredNotifications() { notifications = []; },
            };
        `,
    }));
    let release;
    const usersReady = new Promise(resolve => { release = resolve; });
    t.after(release);
    await page.route('**/.netlify/functions/**', async route => {
        if (new URL(route.request().url()).pathname.endsWith('/users')) {
            await usersReady;
            return json(route, [{ ...athlete, unreadCheckins: 2 }]);
        }
        return json(route, {});
    });
    await page.goto(base);
    await page.getByText('1 ny ukesrapport', { exact: true }).waitFor({ timeout: 6000 });
    release();
    await page.getByText('2 nye ukesrapporter', { exact: true }).waitFor();
});
