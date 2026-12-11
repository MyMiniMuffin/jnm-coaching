/**
 * Behaviour-level test: athlete A logging out removes this device's push subscription
 * on the server before the session is cleared, hanging DELETE does not stall logout,
 * and coach auto-re-registration still works on next login.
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
        define: {
            'import.meta.env.VITE_WEB_PUSH_PUBLIC_KEY': JSON.stringify(
                'BEl62iUYgUivxIkv69yViEuiBIa-Ib9-SkvMeAtA3LFgDzkrxZJjSgSnfckjBJuBkr3qBUYIHBQFLXYp5Nksh8U'
            )
        },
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

const json = (route, body, status = 200) =>
    route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });

const makeSession = (user, token) => JSON.stringify({
    user,
    token,
    expiresAt: Date.now() + 86400000,
    savedAt: Date.now(),
});

const ATHLETE_A = { id: 5, username: 'ada', name: 'Ada', role: 'athlete', is_archived: false };
const ATHLETE_B = { id: 7, username: 'ben', name: 'Ben', role: 'athlete', is_archived: false };
const COACH = { id: 1, username: 'coach', name: 'Coach', role: 'coach', is_archived: false };
const DEVICE_ENDPOINT = 'https://push.test/device-shared-1';
const PENDING_CLEANUP_KEY = 'jnm_pending_push_cleanup';

const seedInitialSessionOnce = (page, sessionJson) =>
    page.addInitScript((session) => {
        if (!sessionStorage.getItem('__test_seeded_session')) {
            sessionStorage.setItem('__test_seeded_session', '1');
            localStorage.setItem('jnm_session', session);
        }
    }, sessionJson);

const installWebPushStub = (page, { endpoint = DEVICE_ENDPOINT, permission = 'granted' } = {}) =>
    page.addInitScript(({ endpoint: ep, permission: perm }) => {
        const subscription = {
            endpoint: ep,
            toJSON: () => ({ endpoint: ep, keys: { p256dh: 'p256-key', auth: 'auth-key' } }),
            unsubscribe: async () => true
        };
        const registration = {
            pushManager: {
                getSubscription: async () => subscription,
                subscribe: async () => subscription
            },
            getNotifications: async () => []
        };
        Object.defineProperty(window, 'Notification', {
            configurable: true,
            value: {
                permission: perm,
                requestPermission: async () => perm
            }
        });
        Object.defineProperty(window, 'PushManager', {
            configurable: true,
            value: function PushManager() {}
        });
        Object.defineProperties(navigator.serviceWorker, {
            register: { configurable: true, value: async () => registration },
            getRegistration: { configurable: true, value: async () => registration },
            ready: { configurable: true, value: Promise.resolve(registration) }
        });
    }, { endpoint, permission });

test('athlete A logout deletes this device subscription before clearing the session', async (t) => {
    const context = await browser.newContext();
    t.after(() => context.close());
    const page = await context.newPage();

    const serverSubs = new Map([[`${ATHLETE_A.id}:${DEVICE_ENDPOINT}`, { userId: ATHLETE_A.id, endpoint: DEVICE_ENDPOINT }]]);
    const deleteCalls = [];

    await page.addInitScript((session) => localStorage.setItem('jnm_session', session), makeSession(ATHLETE_A, 'athlete-a-token'));
    await installWebPushStub(page);

    await page.route('**/.netlify/functions/**', async (route) => {
        const request = route.request();
        const url = new URL(request.url());
        if (url.pathname.endsWith('/data')) {
            return json(route, { dietPlan: '', workoutPlan: '', stepGoal: 10000, stepGoalSet: false, checkins: [], periods: [], galleryImages: [] });
        }
        if (url.pathname.endsWith('/push-subscriptions') && request.method() === 'DELETE') {
            const auth = request.headers()['authorization'] || '';
            const body = request.postDataJSON();
            const sessionStillPresent = await page.evaluate(() => Boolean(localStorage.getItem('jnm_session')));
            deleteCalls.push({ auth, endpoint: body?.endpoint, sessionStillPresent });
            if (auth === 'Bearer athlete-a-token' && body?.endpoint) {
                serverSubs.delete(`${ATHLETE_A.id}:${body.endpoint}`);
            }
            return json(route, { success: true });
        }
        if (url.pathname.endsWith('/push-subscriptions') && request.method() === 'POST') {
            return json(route, { success: true, platform: 'web' });
        }
        return json(route, {});
    });

    await page.goto(base);
    await page.getByRole('button', { name: 'Konto, hjelp og personvern' }).waitFor({ state: 'visible' });
    await page.getByRole('button', { name: 'Konto, hjelp og personvern' }).click();
    await page.getByTestId('account-logout').click();

    await page.waitForFunction(() => !localStorage.getItem('jnm_session'));
    assert.equal(deleteCalls.length, 1);
    assert.equal(deleteCalls[0].auth, 'Bearer athlete-a-token');
    assert.equal(deleteCalls[0].endpoint, DEVICE_ENDPOINT);
    assert.equal(deleteCalls[0].sessionStillPresent, true, 'DELETE must run before session is cleared');
    assert.equal(serverSubs.size, 0, 'athlete A subscription must be removed on logout');
});

test('logout does not hang when DELETE push-subscriptions stalls', async (t) => {
    const context = await browser.newContext();
    t.after(() => context.close());
    const page = await context.newPage();

    let releaseDelete;
    const deleteStall = new Promise((resolve) => { releaseDelete = resolve; });
    t.after(() => releaseDelete());

    await page.addInitScript((session) => localStorage.setItem('jnm_session', session), makeSession(ATHLETE_A, 'athlete-a-token'));
    await installWebPushStub(page);

    await page.route('**/.netlify/functions/**', async (route) => {
        const request = route.request();
        const url = new URL(request.url());
        if (url.pathname.endsWith('/data')) {
            return json(route, { dietPlan: '', workoutPlan: '', stepGoal: 10000, stepGoalSet: false, checkins: [], periods: [], galleryImages: [] });
        }
        if (url.pathname.endsWith('/push-subscriptions') && request.method() === 'DELETE') {
            await deleteStall;
            return json(route, { success: true }).catch(() => {});
        }
        return json(route, {});
    });

    await page.goto(base);
    await page.getByRole('button', { name: 'Konto, hjelp og personvern' }).click();
    const startedAt = Date.now();
    await page.getByTestId('account-logout').click();
    await page.waitForFunction(() => !localStorage.getItem('jnm_session'), { timeout: 4000 });
    const elapsedMs = Date.now() - startedAt;
    assert.ok(elapsedMs < 3500, `logout took too long when DELETE stalled (${elapsedMs}ms)`);
});

test('coach re-registers push subscription on login after logging out', async (t) => {
    const context = await browser.newContext();
    t.after(() => context.close());
    const page = await context.newPage();

    const serverSubs = new Map([[`${COACH.id}:${DEVICE_ENDPOINT}`, { userId: COACH.id, endpoint: DEVICE_ENDPOINT }]]);
    const events = [];

    await page.addInitScript((session) => localStorage.setItem('jnm_session', session), makeSession(COACH, 'coach-token'));
    await installWebPushStub(page);

    await page.route('**/.netlify/functions/**', async (route) => {
        const request = route.request();
        const url = new URL(request.url());
        if (url.pathname.endsWith('/users')) {
            return json(route, [ATHLETE_A]);
        }
        if (url.pathname.endsWith('/auth') && request.method() === 'POST') {
            return json(route, { ...COACH, token: 'coach-token-2' });
        }
        if (url.pathname.endsWith('/push-subscriptions')) {
            const auth = request.headers()['authorization'] || '';
            const body = request.postDataJSON();
            if (request.method() === 'DELETE') {
                events.push({ method: 'DELETE', auth, endpoint: body?.endpoint });
                serverSubs.delete(`${COACH.id}:${body?.endpoint}`);
                return json(route, { success: true });
            }
            if (request.method() === 'POST') {
                const ep = body?.subscription?.endpoint;
                events.push({ method: 'POST', auth, endpoint: ep });
                if (ep) serverSubs.set(`${COACH.id}:${ep}`, { userId: COACH.id, endpoint: ep });
                return json(route, { success: true, platform: 'web' });
            }
        }
        return json(route, {});
    });

    await page.goto(base);
    await page.getByRole('button', { name: 'Konto, hjelp og personvern' }).waitFor({ state: 'visible' });
    await page.getByRole('button', { name: 'Konto, hjelp og personvern' }).click();
    await page.getByTestId('account-logout').click();
    await page.waitForFunction(() => !localStorage.getItem('jnm_session'));
    assert.equal(serverSubs.size, 0, 'coach subscription removed on logout');

    // Log coach back in through the login form.
    await page.getByPlaceholder('Skriv inn brukernavn').fill('coach');
    await page.getByPlaceholder('Skriv inn passord').fill('secret');
    await page.getByRole('button', { name: 'Logg inn' }).click();

    await page.getByRole('button', { name: 'Konto, hjelp og personvern' }).waitFor({ state: 'visible' });
    // Wait for idle auto-registration effect to POST the subscription.
    await page.waitForTimeout(2500);

    const postAfterRelogin = events.find((e) => e.method === 'POST' && e.auth === 'Bearer coach-token-2');
    assert.ok(postAfterRelogin, 'coach must auto-re-register push subscription after logging back in');
    assert.equal(postAfterRelogin.endpoint, DEVICE_ENDPOINT);
    assert.equal(serverSubs.has(`${COACH.id}:${DEVICE_ENDPOINT}`), true);
});

test('delayed POST resolving after logout timeout is released when B logs in', async (t) => {
    const context = await browser.newContext();
    t.after(() => context.close());
    const page = await context.newPage();

    const serverOwner = new Map();
    const events = [];
    let notifyPostStarted;
    const postStarted = new Promise((resolve) => { notifyPostStarted = resolve; });
    let releaseDelayedPost;
    const delayedPostGate = new Promise((resolve) => { releaseDelayedPost = resolve; });
    t.after(() => releaseDelayedPost());

    await seedInitialSessionOnce(page, makeSession(ATHLETE_A, 'athlete-a-token'));
    await installWebPushStub(page);

    await page.route('**/.netlify/functions/**', async (route) => {
        const request = route.request();
        const url = new URL(request.url());
        if (url.pathname.endsWith('/data')) {
            return json(route, { dietPlan: '', workoutPlan: '', stepGoal: 10000, stepGoalSet: false, checkins: [], periods: [], galleryImages: [] });
        }
        if (url.pathname.endsWith('/auth') && request.method() === 'POST') {
            return json(route, { ...ATHLETE_B, token: 'athlete-b-token' });
        }
        if (url.pathname.endsWith('/push-subscriptions')) {
            const auth = request.headers()['authorization'] || '';
            const body = request.postDataJSON();
            if (request.method() === 'POST') {
                const ep = body?.subscription?.endpoint;
                if (auth === 'Bearer athlete-a-token') {
                    events.push({ method: 'POST-start', auth, endpoint: ep });
                    notifyPostStarted();
                    await delayedPostGate;
                    serverOwner.set(ep, ATHLETE_A.id);
                    events.push({ method: 'POST-done', auth, endpoint: ep });
                    return json(route, { success: true, platform: 'web' }).catch(() => {});
                }
                events.push({ method: 'POST', auth, endpoint: ep });
                serverOwner.set(ep, ATHLETE_B.id);
                return json(route, { success: true, platform: 'web' });
            }
            if (request.method() === 'DELETE') {
                events.push({ method: 'DELETE', auth, endpoint: body?.endpoint, release: Boolean(body?.release) });
                if (body?.release) {
                    serverOwner.delete(body.endpoint);
                } else if (auth === 'Bearer athlete-a-token' && serverOwner.get(body?.endpoint) === ATHLETE_A.id) {
                    serverOwner.delete(body.endpoint);
                }
                return json(route, { success: true });
            }
        }
        return json(route, {});
    });

    await page.goto(base);
    // Wait for A's auto-registration POST to be in flight.
    await postStarted;

    // A logs out while POST is still pending; logout must time out cleanly and persist the marker.
    await page.getByRole('button', { name: 'Konto, hjelp og personvern' }).click();
    await page.getByTestId('account-logout').click();
    await page.waitForFunction(() => !localStorage.getItem('jnm_session'), { timeout: 4000 });

    const markerAfterLogout = await page.evaluate((key) => localStorage.getItem(key), PENDING_CLEANUP_KEY);
    assert.equal(markerAfterLogout, DEVICE_ENDPOINT, 'marker must hold only the endpoint');
    assert.equal(events.filter((e) => e.method === 'DELETE').length, 0, 'no DELETE ran during timed-out logout');

    // Delayed POST from A settles after logout wait -> server now has A's subscription.
    releaseDelayedPost();
    await page.waitForTimeout(100);
    assert.equal(serverOwner.get(DEVICE_ENDPOINT), ATHLETE_A.id);

    // Log in as B -> release must run first, remove A's row, and clear the marker.
    await page.getByPlaceholder('Skriv inn brukernavn').fill('ben');
    await page.getByPlaceholder('Skriv inn passord').fill('secret');
    await page.getByRole('button', { name: 'Logg inn' }).click();

    await page.waitForFunction((key) => !localStorage.getItem(key), PENDING_CLEANUP_KEY, { timeout: 4000 });

    const deleteEvents = events.filter((e) => e.method === 'DELETE');
    assert.equal(deleteEvents.length, 1, 'exactly one release/DELETE must run');
    assert.equal(deleteEvents[0].auth, 'Bearer athlete-b-token');
    assert.equal(deleteEvents[0].release, true);
    assert.equal(deleteEvents[0].endpoint, DEVICE_ENDPOINT);
    assert.notEqual(serverOwner.get(DEVICE_ENDPOINT), ATHLETE_A.id, 'endpoint must no longer be owned by A');
    const bEvents = events.filter((e) => e.auth === 'Bearer athlete-b-token');
    assert.equal(bEvents[0].method, 'DELETE', 'release must run before any POST for B');
});

test('failed logout DELETE keeps marker until B login releases it, then B with notifications on registers after release', async (t) => {
    const context = await browser.newContext();
    t.after(() => context.close());
    const page = await context.newPage();

    const serverOwner = new Map([[DEVICE_ENDPOINT, ATHLETE_A.id]]);
    const events = [];

    await seedInitialSessionOnce(page, makeSession(ATHLETE_A, 'athlete-a-token'));
    await installWebPushStub(page);

    await page.route('**/.netlify/functions/**', async (route) => {
        const request = route.request();
        const url = new URL(request.url());
        if (url.pathname.endsWith('/data')) {
            return json(route, { dietPlan: '', workoutPlan: '', stepGoal: 10000, stepGoalSet: false, checkins: [], periods: [], galleryImages: [] });
        }
        if (url.pathname.endsWith('/auth') && request.method() === 'POST') {
            return json(route, { ...ATHLETE_B, token: 'athlete-b-token' });
        }
        if (url.pathname.endsWith('/push-subscriptions')) {
            const auth = request.headers()['authorization'] || '';
            const body = request.postDataJSON();
            if (request.method() === 'DELETE') {
                if (!body?.release) {
                    events.push({ method: 'DELETE-fail', auth, endpoint: body?.endpoint });
                    return json(route, { error: 'Serverfeil' }, 500);
                }
                events.push({ method: 'RELEASE', auth, endpoint: body?.endpoint });
                serverOwner.delete(body.endpoint);
                return json(route, { success: true });
            }
            if (request.method() === 'POST') {
                const ep = body?.subscription?.endpoint;
                events.push({ method: 'POST', auth, endpoint: ep });
                if (auth === 'Bearer athlete-b-token') serverOwner.set(ep, ATHLETE_B.id);
                return json(route, { success: true, platform: 'web' });
            }
        }
        return json(route, {});
    });

    await page.goto(base);
    await page.getByRole('button', { name: 'Konto, hjelp og personvern' }).waitFor({ state: 'visible' });
    await page.getByRole('button', { name: 'Konto, hjelp og personvern' }).click();
    await page.getByTestId('account-logout').click();
    await page.waitForFunction(() => !localStorage.getItem('jnm_session'));

    assert.equal(
        await page.evaluate((key) => localStorage.getItem(key), PENDING_CLEANUP_KEY),
        DEVICE_ENDPOINT,
        'marker must be kept when logout DELETE fails'
    );
    assert.equal(serverOwner.get(DEVICE_ENDPOINT), ATHLETE_A.id);

    // Log in as B (notifications granted, not opted out).
    await page.getByPlaceholder('Skriv inn brukernavn').fill('ben');
    await page.getByPlaceholder('Skriv inn passord').fill('secret');
    await page.getByRole('button', { name: 'Logg inn' }).click();

    await page.waitForFunction((key) => !localStorage.getItem(key), PENDING_CLEANUP_KEY, { timeout: 4000 });
    // Wait for B's idle auto-registration POST to fire after release.
    await page.waitForTimeout(2500);

    const bEvents = events.filter((e) => e.auth === 'Bearer athlete-b-token');
    assert.equal(bEvents.length, 2, `expected RELEASE then POST for B, got ${JSON.stringify(bEvents)}`);
    assert.equal(bEvents[0].method, 'RELEASE');
    assert.equal(bEvents[0].endpoint, DEVICE_ENDPOINT);
    assert.equal(bEvents[1].method, 'POST');
    assert.equal(bEvents[1].endpoint, DEVICE_ENDPOINT);
    assert.equal(serverOwner.get(DEVICE_ENDPOINT), ATHLETE_B.id);
});

test('release failing at B login keeps marker, blocks B registration, and retries on next start', async (t) => {
    const context = await browser.newContext();
    t.after(() => context.close());
    const page = await context.newPage();

    const serverOwner = new Map([[DEVICE_ENDPOINT, ATHLETE_A.id]]);
    const events = [];
    let releaseAttempts = 0;

    await seedInitialSessionOnce(page, makeSession(ATHLETE_A, 'athlete-a-token'));
    await installWebPushStub(page);

    await page.route('**/.netlify/functions/**', async (route) => {
        const request = route.request();
        const url = new URL(request.url());
        if (url.pathname.endsWith('/data')) {
            return json(route, { dietPlan: '', workoutPlan: '', stepGoal: 10000, stepGoalSet: false, checkins: [], periods: [], galleryImages: [] });
        }
        if (url.pathname.endsWith('/auth') && request.method() === 'POST') {
            return json(route, { ...ATHLETE_B, token: 'athlete-b-token' });
        }
        if (url.pathname.endsWith('/push-subscriptions')) {
            const auth = request.headers()['authorization'] || '';
            const body = request.postDataJSON();
            if (request.method() === 'DELETE') {
                if (!body?.release) {
                    events.push({ method: 'DELETE-fail', auth });
                    return json(route, { error: 'Serverfeil' }, 500);
                }
                releaseAttempts += 1;
                if (releaseAttempts === 1) {
                    events.push({ method: 'RELEASE-fail', auth, endpoint: body?.endpoint });
                    return json(route, { error: 'Midlertidig feil' }, 500);
                }
                events.push({ method: 'RELEASE-ok', auth, endpoint: body?.endpoint });
                serverOwner.delete(body.endpoint);
                return json(route, { success: true });
            }
            if (request.method() === 'POST') {
                const ep = body?.subscription?.endpoint;
                events.push({ method: 'POST', auth, endpoint: ep });
                if (auth === 'Bearer athlete-b-token') serverOwner.set(ep, ATHLETE_B.id);
                return json(route, { success: true, platform: 'web' });
            }
        }
        return json(route, {});
    });

    await page.goto(base);
    await page.getByRole('button', { name: 'Konto, hjelp og personvern' }).waitFor({ state: 'visible' });
    await page.getByRole('button', { name: 'Konto, hjelp og personvern' }).click();
    await page.getByTestId('account-logout').click();
    await page.waitForFunction(() => !localStorage.getItem('jnm_session'));

    // Log in as B -> first release fails with 500.
    await page.getByPlaceholder('Skriv inn brukernavn').fill('ben');
    await page.getByPlaceholder('Skriv inn passord').fill('secret');
    await page.getByRole('button', { name: 'Logg inn' }).click();
    await page.getByRole('button', { name: 'Konto, hjelp og personvern' }).waitFor({ state: 'visible' });

    // Wait past idle registration delay to verify B does NOT POST while release failed.
    await page.waitForTimeout(2500);
    assert.equal(
        await page.evaluate((key) => localStorage.getItem(key), PENDING_CLEANUP_KEY),
        DEVICE_ENDPOINT,
        'marker must remain after failed release'
    );
    assert.equal(
        events.some((e) => e.method === 'POST' && e.auth === 'Bearer athlete-b-token'),
        false,
        'B must not register before release succeeds'
    );

    // Reload app (next start with B's session) -> release retries, succeeds, marker clears, B registers.
    await page.reload();
    await page.waitForFunction((key) => !localStorage.getItem(key), PENDING_CLEANUP_KEY, { timeout: 4000 });
    await page.waitForTimeout(2500);

    const bEvents = events.filter((e) => e.auth === 'Bearer athlete-b-token');
    assert.deepEqual(
        bEvents.map((e) => e.method),
        ['RELEASE-fail', 'RELEASE-ok', 'POST'],
        `expected failed release on login, then ok release and POST on next start; got ${JSON.stringify(bEvents)}`
    );
    assert.equal(serverOwner.get(DEVICE_ENDPOINT), ATHLETE_B.id);
});

test('delayed POST pending past B cleanup timeout releases A immediately on completion without restart even when B registration fails', async (t) => {
    const context = await browser.newContext();
    t.after(() => context.close());
    const page = await context.newPage();

    const serverOwner = new Map();
    const events = [];
    let notifyPostStarted;
    const postStarted = new Promise((resolve) => { notifyPostStarted = resolve; });
    let releaseDelayedPost;
    const delayedPostGate = new Promise((resolve) => { releaseDelayedPost = resolve; });
    t.after(() => releaseDelayedPost());
    let notifyBPostFailed;
    const bPostFailed = new Promise((resolve) => { notifyBPostFailed = resolve; });

    await seedInitialSessionOnce(page, makeSession(ATHLETE_A, 'athlete-a-token'));
    await installWebPushStub(page);

    await page.route('**/.netlify/functions/**', async (route) => {
        const request = route.request();
        const url = new URL(request.url());
        if (url.pathname.endsWith('/data')) {
            return json(route, { dietPlan: '', workoutPlan: '', stepGoal: 10000, stepGoalSet: false, checkins: [], periods: [], galleryImages: [] });
        }
        if (url.pathname.endsWith('/auth') && request.method() === 'POST') {
            return json(route, { ...ATHLETE_B, token: 'athlete-b-token' });
        }
        if (url.pathname.endsWith('/push-subscriptions')) {
            const auth = request.headers()['authorization'] || '';
            const body = request.postDataJSON();
            if (request.method() === 'POST') {
                const ep = body?.subscription?.endpoint;
                if (auth === 'Bearer athlete-a-token') {
                    events.push({ method: 'POST-start', auth, endpoint: ep });
                    notifyPostStarted();
                    await delayedPostGate;
                    serverOwner.set(ep, ATHLETE_A.id);
                    events.push({ method: 'POST-done', auth, endpoint: ep });
                    return json(route, { success: true, platform: 'web' }).catch(() => {});
                }
                events.push({ method: 'POST-fail', auth, endpoint: ep });
                notifyBPostFailed();
                return json(route, { error: 'Registrering feilet' }, 500);
            }
            if (request.method() === 'DELETE') {
                events.push({ method: 'DELETE', auth, endpoint: body?.endpoint, release: Boolean(body?.release) });
                if (body?.release) {
                    serverOwner.delete(body.endpoint);
                } else if (auth === 'Bearer athlete-a-token' && serverOwner.get(body?.endpoint) === ATHLETE_A.id) {
                    serverOwner.delete(body.endpoint);
                }
                return json(route, { success: true });
            }
        }
        return json(route, {});
    });

    await page.goto(base);
    // 1. A's POST is pending.
    await postStarted;

    // 2. A logs out and logout times out with marker persisted.
    await page.getByRole('button', { name: 'Konto, hjelp og personvern' }).click();
    await page.getByTestId('account-logout').click();
    await page.waitForFunction(() => !localStorage.getItem('jnm_session'), { timeout: 4000 });
    assert.equal(await page.evaluate((key) => localStorage.getItem(key), PENDING_CLEANUP_KEY), DEVICE_ENDPOINT);
    assert.equal(events.filter((e) => e.method === 'DELETE').length, 0);

    // 3. B logs in and B's cleanup times out while A's POST is still running.
    await page.getByPlaceholder('Skriv inn brukernavn').fill('ben');
    await page.getByPlaceholder('Skriv inn passord').fill('secret');
    await page.getByRole('button', { name: 'Logg inn' }).click();
    await page.getByRole('button', { name: 'Konto, hjelp og personvern' }).waitFor({ state: 'visible' });

    // Wait past B's 1500ms cleanup timeout while A's POST is still pending.
    await page.waitForTimeout(2200);
    assert.equal(events.filter((e) => e.method === 'DELETE').length, 0, 'no release may run before A POST settles');
    assert.equal(events.filter((e) => e.auth === 'Bearer athlete-b-token').length, 0, 'B must stay blocked while A POST is pending');
    assert.equal(await page.evaluate((key) => localStorage.getItem(key), PENDING_CLEANUP_KEY), DEVICE_ENDPOINT);

    // 4. A's POST completes -> release must run immediately in the same page session (no reload),
    // clear the marker, and remove A's subscription even when B's subsequent registration fails.
    releaseDelayedPost();
    await page.waitForFunction((key) => !localStorage.getItem(key), PENDING_CLEANUP_KEY, { timeout: 4000 });
    await bPostFailed;
    await page.waitForTimeout(150);

    const deleteEvents = events.filter((e) => e.method === 'DELETE');
    assert.equal(deleteEvents.length, 1, `expected exactly one release for endpoint, got ${JSON.stringify(events)}`);
    assert.equal(deleteEvents[0].auth, 'Bearer athlete-b-token');
    assert.equal(deleteEvents[0].release, true);
    assert.equal(deleteEvents[0].endpoint, DEVICE_ENDPOINT);
    assert.equal(serverOwner.has(DEVICE_ENDPOINT), false, 'A subscription must be removed without a restart');
    assert.equal(await page.evaluate((key) => localStorage.getItem(key), PENDING_CLEANUP_KEY), null, 'marker must be cleared');
    assert.deepEqual(
        events.map((e) => `${e.method}:${e.auth}`),
        [
            'POST-start:Bearer athlete-a-token',
            'POST-done:Bearer athlete-a-token',
            'DELETE:Bearer athlete-b-token',
            'POST-fail:Bearer athlete-b-token'
        ]
    );
});
