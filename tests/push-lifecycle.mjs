import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createPushLifecycle } from '../src/lib/pushLifecycle.js';

const deferred = () => {
    let resolve;
    let reject;
    const promise = new Promise((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
};

test('opt-out sets flag immediately and drops a registration arriving while DELETE is in flight', async () => {
    let optedOut = false;
    let storedNativeEndpoint = 'apns:' + 'a'.repeat(64);
    const serverSubscriptions = new Set([storedNativeEndpoint]);
    const events = [];
    const deleteGate = deferred();

    const lifecycle = createPushLifecycle({
        isBlocked: () => optedOut,
        getOptedOut: () => optedOut,
        setOptedOut: (next) => {
            optedOut = next;
            events.push(`opt-out:${next}`);
        },
        saveSubscription: async (payload) => {
            events.push(`post:${payload.endpoint}`);
            serverSubscriptions.add(payload.endpoint);
            return { authError: false };
        },
        deleteSubscription: async (endpoint) => {
            events.push(`delete-start:${endpoint}`);
            await deleteGate.promise;
            serverSubscriptions.delete(endpoint);
            events.push(`delete-done:${endpoint}`);
            return { authError: false };
        },
        getDeviceEndpoints: async () => (storedNativeEndpoint ? [storedNativeEndpoint] : []),
        onNativeEndpointSaved: (endpoint) => {
            storedNativeEndpoint = endpoint;
        },
        onNativeEndpointCleared: () => {
            storedNativeEndpoint = '';
        }
    });

    const disablePromise = lifecycle.disable();
    // Opt-out is flipped synchronously before DELETE resolves.
    assert.equal(optedOut, true);
    assert.equal(lifecycle.isRegistrationBlocked(), true);
    assert.equal(events[0], 'opt-out:true');

    // In-flight/late native registration arrives while DELETE is still pending -> dropped before POST.
    const lateTokenEndpoint = 'apns:' + 'b'.repeat(64);
    const lateSave = await lifecycle.save({
        payload: { platform: 'ios', deviceToken: 'b'.repeat(64), endpoint: lateTokenEndpoint },
        endpoint: lateTokenEndpoint,
        isNative: true
    });
    assert.deepEqual(lateSave, { skipped: true });
    assert.equal(serverSubscriptions.has(lateTokenEndpoint), false);

    deleteGate.resolve();
    const disableResult = await disablePromise;
    assert.deepEqual(disableResult, { disabled: true });
    assert.equal(optedOut, true);
    assert.equal(storedNativeEndpoint, '');
    assert.equal(serverSubscriptions.size, 0);
    assert.equal(events.some((event) => event.startsWith('post:')), false);
});

test('opt-out started while a save POST is already in flight deletes that endpoint after POST settles', async () => {
    let optedOut = false;
    let storedNativeEndpoint = '';
    const serverSubscriptions = new Set();
    const events = [];
    const postGate = deferred();
    const endpoint = 'apns:' + 'c'.repeat(64);

    const lifecycle = createPushLifecycle({
        isBlocked: () => optedOut,
        getOptedOut: () => optedOut,
        setOptedOut: (next) => {
            optedOut = next;
            events.push(`opt-out:${next}`);
        },
        saveSubscription: async (payload) => {
            events.push(`post-start:${payload.endpoint}`);
            await postGate.promise;
            serverSubscriptions.add(payload.endpoint);
            events.push(`post-done:${payload.endpoint}`);
            return { authError: false };
        },
        deleteSubscription: async (ep) => {
            events.push(`delete:${ep}`);
            serverSubscriptions.delete(ep);
            return { authError: false };
        },
        getDeviceEndpoints: async () => (storedNativeEndpoint ? [storedNativeEndpoint] : []),
        onNativeEndpointSaved: (ep) => {
            storedNativeEndpoint = ep;
        },
        onNativeEndpointCleared: () => {
            storedNativeEndpoint = '';
        }
    });

    // Save POST starts before opt-out.
    const savePromise = lifecycle.save({
        payload: { platform: 'ios', deviceToken: 'c'.repeat(64), endpoint },
        endpoint,
        isNative: true
    });

    // User turns off notifications while POST is still in flight.
    const disablePromise = lifecycle.disable();
    assert.equal(optedOut, true);

    // Let the in-flight POST complete on the server.
    postGate.resolve();
    const [saveResult, disableResult] = await Promise.all([savePromise, disablePromise]);

    assert.deepEqual(saveResult, { skipped: true });
    assert.deepEqual(disableResult, { disabled: true });
    assert.equal(storedNativeEndpoint, '');
    assert.equal(serverSubscriptions.size, 0, 'final server state must have no subscription for this device');
    assert.deepEqual(events, [
        `post-start:${endpoint}`,
        'opt-out:true',
        `post-done:${endpoint}`,
        `delete:${endpoint}`
    ]);
});

test('re-enabling after opt-out allows saving again', async () => {
    let optedOut = true;
    const serverSubscriptions = new Set();
    const endpoint = 'https://push.test/web-device';

    const lifecycle = createPushLifecycle({
        isBlocked: () => optedOut,
        getOptedOut: () => optedOut,
        setOptedOut: (next) => { optedOut = next; },
        saveSubscription: async (payload) => {
            serverSubscriptions.add(payload.endpoint);
            return { authError: false };
        },
        deleteSubscription: async (ep) => {
            serverSubscriptions.delete(ep);
            return { authError: false };
        },
        getDeviceEndpoints: async () => [endpoint]
    });

    assert.deepEqual(await lifecycle.save({ payload: { endpoint }, endpoint }), { skipped: true });
    assert.equal(serverSubscriptions.size, 0);

    lifecycle.clearOptOut();
    assert.equal(optedOut, false);
    assert.deepEqual(await lifecycle.save({ payload: { endpoint }, endpoint }), { saved: true });
    assert.equal(serverSubscriptions.has(endpoint), true);
});

test('cleanupForLogout deletes device subscription without setting opt-out and respects timeout', async () => {
    let optedOut = false;
    let storedNativeEndpoint = 'apns:' + 'd'.repeat(64);
    const deleted = [];

    const lifecycle = createPushLifecycle({
        isBlocked: () => optedOut,
        getOptedOut: () => optedOut,
        setOptedOut: (next) => { optedOut = next; },
        saveSubscription: async () => ({ authError: false }),
        deleteSubscription: async (ep) => {
            deleted.push(ep);
            return { authError: false };
        },
        getDeviceEndpoints: async () => (storedNativeEndpoint ? [storedNativeEndpoint] : []),
        onNativeEndpointCleared: () => { storedNativeEndpoint = ''; }
    });

    await lifecycle.cleanupForLogout({ timeoutMs: 200 });
    assert.deepEqual(deleted, ['apns:' + 'd'.repeat(64)]);
    assert.equal(storedNativeEndpoint, '');
    assert.equal(optedOut, false, 'logout must not set athlete opt-out flag');

    // Hanging DELETE never hangs logout past timeoutMs.
    const hangingLifecycle = createPushLifecycle({
        isBlocked: () => false,
        getOptedOut: () => false,
        setOptedOut: () => {},
        saveSubscription: async () => ({ authError: false }),
        deleteSubscription: () => new Promise(() => {}),
        getDeviceEndpoints: async () => ['https://push.test/hang']
    });
    const startedAt = Date.now();
    await hangingLifecycle.cleanupForLogout({ timeoutMs: 60 });
    const elapsedMs = Date.now() - startedAt;
    assert.ok(elapsedMs < 500, `logout cleanup took too long (${elapsedMs}ms)`);
});

test('logout with delayed POST resolving after timeout persists marker and next session releases before saving', async () => {
    const endpoint = 'https://push.test/delayed-post';
    let currentUser = 'A';
    let pendingCleanup = '';
    const serverOwner = new Map();
    const events = [];
    const postGate = deferred();

    const lifecycle = createPushLifecycle({
        isBlocked: () => !currentUser,
        getOptedOut: () => false,
        setOptedOut: () => {},
        saveSubscription: async (payload) => {
            const actor = currentUser;
            events.push(`post-start:${actor}`);
            if (actor === 'A') {
                await postGate.promise;
            }
            serverOwner.set(payload.endpoint, actor);
            events.push(`post-done:${actor}`);
            return { authError: false };
        },
        deleteSubscription: async (ep) => {
            events.push(`delete:${currentUser}:${ep}`);
            if (serverOwner.get(ep) === currentUser) {
                serverOwner.delete(ep);
            }
            return { authError: false };
        },
        releaseSubscription: async (ep) => {
            events.push(`release:${currentUser}:${ep}`);
            serverOwner.delete(ep);
            return { authError: false };
        },
        getPendingCleanup: () => pendingCleanup,
        setPendingCleanup: (next) => { pendingCleanup = next; },
        getDeviceEndpoints: async () => [endpoint]
    });

    const saveA = lifecycle.save({ payload: { endpoint }, endpoint });
    await lifecycle.cleanupForLogout({ timeoutMs: 40 });
    currentUser = null;
    lifecycle.resetSession();

    // Logout timed out -> marker persisted with endpoint only, 0 DELETE calls ran.
    assert.equal(pendingCleanup, endpoint);
    assert.equal(events.filter((e) => e.startsWith('delete:') || e.startsWith('release:')).length, 0);

    // Delayed POST from A settles after logout wait -> server now has A's row.
    postGate.resolve();
    assert.deepEqual(await saveA, { skipped: true });
    assert.equal(serverOwner.get(endpoint), 'A');

    // User B logs in -> release runs first, clears marker, then B registers.
    currentUser = 'B';
    lifecycle.resetSession();
    const flushResult = await lifecycle.flushPendingCleanup();
    assert.deepEqual(flushResult, { ready: true, released: true });
    assert.equal(pendingCleanup, '');
    assert.equal(serverOwner.has(endpoint), false);

    assert.deepEqual(await lifecycle.save({ payload: { endpoint }, endpoint }), { saved: true });
    assert.equal(serverOwner.get(endpoint), 'B');
    assert.deepEqual(events, [
        'post-start:A',
        'post-done:A',
        `release:B:${endpoint}`,
        'post-start:B',
        'post-done:B'
    ]);
});

test('failed logout DELETE persists marker; failed release blocks registration and retries next session', async () => {
    const endpoint = 'apns:' + 'e'.repeat(64);
    let currentUser = 'A';
    let pendingCleanup = '';
    let releaseAttempt = 0;
    const events = [];

    const lifecycle = createPushLifecycle({
        isBlocked: () => !currentUser,
        getOptedOut: () => false,
        setOptedOut: () => {},
        saveSubscription: async () => {
            events.push(`post:${currentUser}`);
            return { authError: false };
        },
        deleteSubscription: async () => {
            events.push(`delete:${currentUser}`);
            const error = new Error('Serverfeil');
            error.status = 500;
            throw error;
        },
        releaseSubscription: async (ep) => {
            releaseAttempt += 1;
            events.push(`release:${currentUser}:${releaseAttempt}`);
            if (releaseAttempt === 1) {
                const error = new Error('Serverfeil');
                error.status = 500;
                throw error;
            }
            return { authError: false };
        },
        getPendingCleanup: () => pendingCleanup,
        setPendingCleanup: (next) => { pendingCleanup = next; },
        getDeviceEndpoints: async () => [endpoint]
    });

    await lifecycle.cleanupForLogout({ timeoutMs: 200 });
    assert.equal(pendingCleanup, endpoint);

    // B logs in -> release fails (500) -> marker kept and registration blocked.
    currentUser = 'B';
    lifecycle.resetSession();
    const firstFlush = await lifecycle.flushPendingCleanup();
    assert.equal(firstFlush.ready, false);
    assert.equal(pendingCleanup, endpoint);
    assert.deepEqual(await lifecycle.save({ payload: { endpoint }, endpoint }), { skipped: true });
    assert.equal(events.includes('post:B'), false, 'B must not register when release failed with 5xx');

    // Next app start (new session) -> release retried, succeeds, clears marker, B registers.
    lifecycle.resetSession();
    const secondFlush = await lifecycle.flushPendingCleanup();
    assert.deepEqual(secondFlush, { ready: true, released: true });
    assert.equal(pendingCleanup, '');
    assert.deepEqual(await lifecycle.save({ payload: { endpoint }, endpoint }), { saved: true });
    assert.deepEqual(events, ['delete:A', 'release:B:1', 'release:B:2', 'post:B']);
});

test('definitive 4xx release failure unblocks registration without clearing marker, while 401 blocks', async () => {
    const endpoint = 'https://push.test/bad-endpoint';
    let pendingCleanup = endpoint;
    let statusToThrow = 400;
    const events = [];

    const lifecycle = createPushLifecycle({
        isBlocked: () => false,
        getOptedOut: () => false,
        setOptedOut: () => {},
        saveSubscription: async () => {
            events.push('post');
            return { authError: false };
        },
        deleteSubscription: async () => ({ authError: false }),
        releaseSubscription: async () => {
            events.push(`release:${statusToThrow}`);
            if (statusToThrow === 401) return { authError: true };
            const error = new Error('Bad Request');
            error.status = statusToThrow;
            throw error;
        },
        getPendingCleanup: () => pendingCleanup,
        setPendingCleanup: (next) => { pendingCleanup = next; },
        getDeviceEndpoints: async () => [endpoint]
    });

    const res400 = await lifecycle.flushPendingCleanup();
    assert.deepEqual(res400, { ready: true, definitiveFailure: true });
    assert.equal(pendingCleanup, endpoint, 'marker is only cleared on success');
    assert.deepEqual(await lifecycle.save({ payload: { endpoint }, endpoint }), { saved: true });
    assert.deepEqual(events, ['release:400', 'post']);

    // On 401 auth error, marker is kept and save is blocked.
    statusToThrow = 401;
    lifecycle.resetSession();
    const res401 = await lifecycle.flushPendingCleanup();
    assert.deepEqual(res401, { ready: false, authError: true });
    assert.equal(pendingCleanup, endpoint);
    assert.deepEqual(await lifecycle.save({ payload: { endpoint }, endpoint }), { skipped: true });
    assert.deepEqual(events, ['release:400', 'post', 'release:401']);
});

test('delayed POST still pending past B cleanup timeout blocks B, then releases immediately on completion without restart even if B registration fails', async () => {
    const endpoint = 'https://push.test/delayed-post-timeout-b';
    let currentUser = 'A';
    let pendingCleanup = '';
    let failNextBSave = true;
    const serverOwner = new Map();
    const events = [];
    const postGate = deferred();
    const deferredCleanupDone = deferred();

    const lifecycle = createPushLifecycle({
        isBlocked: () => !currentUser,
        getOptedOut: () => false,
        setOptedOut: () => {},
        saveSubscription: async (payload) => {
            const actor = currentUser;
            events.push(`post-start:${actor}`);
            if (actor === 'A') {
                await postGate.promise;
                serverOwner.set(payload.endpoint, 'A');
                events.push('post-done:A');
                return { authError: false };
            }
            if (failNextBSave) {
                failNextBSave = false;
                events.push('post-fail:B');
                const error = new Error('Registrering feilet');
                error.status = 500;
                throw error;
            }
            serverOwner.set(payload.endpoint, actor);
            events.push(`post-done:${actor}`);
            return { authError: false };
        },
        deleteSubscription: async (ep) => {
            events.push(`delete:${currentUser}:${ep}`);
            if (serverOwner.get(ep) === currentUser) {
                serverOwner.delete(ep);
            }
            return { authError: false };
        },
        releaseSubscription: async (ep) => {
            events.push(`release:${currentUser}:${ep}`);
            serverOwner.delete(ep);
            return { authError: false };
        },
        getPendingCleanup: () => pendingCleanup,
        setPendingCleanup: (next) => { pendingCleanup = next; },
        getDeviceEndpoints: async () => [endpoint],
        onDeferredCleanupResult: (result) => {
            deferredCleanupDone.resolve(result);
        }
    });

    // 1. A's POST is pending.
    const saveA = lifecycle.save({ payload: { endpoint }, endpoint });

    // 2. A logs out and logout times out.
    await lifecycle.cleanupForLogout({ timeoutMs: 40 });
    currentUser = null;
    lifecycle.resetSession();
    assert.equal(pendingCleanup, endpoint);
    assert.equal(events.filter((e) => e.startsWith('delete:') || e.startsWith('release:')).length, 0);

    // 3. B logs in and B's cleanup times out while A's POST is still running.
    currentUser = 'B';
    lifecycle.resetSession();
    const flushB = await lifecycle.flushPendingCleanup({ timeoutMs: 40 });
    assert.equal(flushB.ready, false, 'B must stay blocked while A POST is unresolved');
    assert.equal(pendingCleanup, endpoint);
    assert.equal(events.filter((e) => e.startsWith('release:')).length, 0, 'no premature release while A POST is pending');

    // 4. B attempts registration while A's POST is still pending -> blocked.
    assert.deepEqual(await lifecycle.save({ payload: { endpoint }, endpoint }), { skipped: true });
    assert.equal(events.some((e) => e.includes(':B')), false, 'B must not POST while A POST is pending');

    // 5. A's POST completes -> cleanup runs immediately in the same session with no restart.
    postGate.resolve();
    assert.deepEqual(await saveA, { skipped: true });
    const deferredResult = await deferredCleanupDone.promise;
    assert.deepEqual(deferredResult, { ready: true, released: true });
    assert.equal(pendingCleanup, '', 'marker must be cleared after confirmed release');
    assert.equal(serverOwner.has(endpoint), false, 'A subscription must be removed without a restart');

    // 6. B's registration fails (500) -> A is still gone, marker cleared, still exactly 1 release.
    await assert.rejects(
        () => lifecycle.save({ payload: { endpoint }, endpoint }),
        /Registrering feilet/
    );
    assert.equal(serverOwner.has(endpoint), false);
    assert.equal(pendingCleanup, '');
    assert.equal(events.filter((e) => e === `release:B:${endpoint}`).length, 1, 'exactly one release for endpoint');

    // 7. Subsequent registration for B succeeds once cleanup has completed.
    assert.deepEqual(await lifecycle.save({ payload: { endpoint }, endpoint }), { saved: true });
    assert.equal(serverOwner.get(endpoint), 'B');
    assert.deepEqual(events, [
        'post-start:A',
        'post-done:A',
        `release:B:${endpoint}`,
        'post-start:B',
        'post-fail:B',
        'post-start:B',
        'post-done:B'
    ]);
});

test('delayed POST settling with failure blocks later users until settled, triggers cleanup immediately, and keeps marker on release failure', async () => {
    const endpoint = 'https://push.test/delayed-post-fails';
    let currentUser = 'A';
    let pendingCleanup = '';
    let releaseAttempt = 0;
    const serverOwner = new Map([[endpoint, 'A']]);
    const events = [];
    const postGate = deferred();
    const deferredCleanupDone = deferred();

    const lifecycle = createPushLifecycle({
        isBlocked: () => !currentUser,
        getOptedOut: () => false,
        setOptedOut: () => {},
        saveSubscription: async (payload) => {
            const actor = currentUser;
            events.push(`post-start:${actor}`);
            if (actor === 'A') {
                await postGate.promise;
            }
            serverOwner.set(payload.endpoint, actor);
            events.push(`post-done:${actor}`);
            return { authError: false };
        },
        deleteSubscription: async () => ({ authError: false }),
        releaseSubscription: async (ep) => {
            releaseAttempt += 1;
            events.push(`release:${currentUser}:${releaseAttempt}`);
            if (releaseAttempt === 1) {
                const error = new Error('Midlertidig feil');
                error.status = 500;
                throw error;
            }
            serverOwner.delete(ep);
            return { authError: false };
        },
        getPendingCleanup: () => pendingCleanup,
        setPendingCleanup: (next) => { pendingCleanup = next; },
        getDeviceEndpoints: async () => [endpoint],
        onDeferredCleanupResult: (result) => {
            deferredCleanupDone.resolve(result);
        }
    });

    const saveA = lifecycle.save({ payload: { endpoint }, endpoint });
    await lifecycle.cleanupForLogout({ timeoutMs: 40 });
    currentUser = 'B';
    lifecycle.resetSession();
    assert.equal((await lifecycle.flushPendingCleanup({ timeoutMs: 40 })).ready, false);

    // Another later user C logs in while A's POST is still unresolved -> also blocked.
    currentUser = 'C';
    lifecycle.resetSession();
    assert.equal((await lifecycle.flushPendingCleanup({ timeoutMs: 40 })).ready, false);
    assert.deepEqual(await lifecycle.save({ payload: { endpoint }, endpoint }), { skipped: true });
    assert.equal(releaseAttempt, 0);

    // A's POST settles with failure -> cleanup runs immediately for C, fails (500), keeps marker and blocks C.
    postGate.reject(new Error('Network error'));
    assert.deepEqual(await saveA, { skipped: true });
    const deferredResult = await deferredCleanupDone.promise;
    assert.equal(deferredResult.ready, false);
    assert.equal(pendingCleanup, endpoint, 'marker must be kept when release fails');
    assert.deepEqual(await lifecycle.save({ payload: { endpoint }, endpoint }), { skipped: true });

    // Next start/login retries release, succeeds, clears marker, and allows C to register.
    lifecycle.resetSession();
    assert.deepEqual(await lifecycle.flushPendingCleanup(), { ready: true, released: true });
    assert.equal(pendingCleanup, '');
    assert.equal(serverOwner.has(endpoint), false);
    assert.deepEqual(await lifecycle.save({ payload: { endpoint }, endpoint }), { saved: true });
    assert.equal(serverOwner.get(endpoint), 'C');
    assert.deepEqual(events, [
        'post-start:A',
        'release:C:1',
        'release:C:2',
        'post-start:C',
        'post-done:C'
    ]);
});
