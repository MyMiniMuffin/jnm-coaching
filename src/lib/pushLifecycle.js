export const DEFAULT_LOGOUT_CLEANUP_TIMEOUT_MS = 1500;

const isDefinitiveClientError = (errorOrResult) => {
    const status = Number(errorOrResult?.status);
    return Number.isInteger(status) && status >= 400 && status < 500 && status !== 401 && status !== 408 && status !== 429;
};

export const createPushLifecycle = ({
    isBlocked,
    canRunCleanup,
    setOptedOut,
    getOptedOut,
    saveSubscription,
    deleteSubscription,
    releaseSubscription,
    getPendingCleanup,
    setPendingCleanup,
    getDeviceEndpoints,
    unsubscribeDevice,
    onNativeEndpointSaved,
    onNativeEndpointCleared,
    onDeferredCleanupResult
}) => {
    let generation = 0;
    let sessionGeneration = 0;
    let loggingOut = false;
    let disablingCount = 0;
    let memoryPendingCleanup = '';
    let cleanupState = 'idle';
    let cleanupPromise = null;
    let definitiveFailedEndpoint = '';
    let deferredCleanupSessionGeneration = 0;
    let pendingSettledStaleCleanup = false;
    const inFlightSaves = new Set();

    const readPendingCleanup = () => {
        const value = getPendingCleanup ? getPendingCleanup() : memoryPendingCleanup;
        return typeof value === 'string' ? value.trim() : '';
    };

    const writePendingCleanup = (endpoint) => {
        const next = typeof endpoint === 'string' ? endpoint.trim() : '';
        if (setPendingCleanup) {
            setPendingCleanup(next);
        } else {
            memoryPendingCleanup = next;
        }
    };

    const getStaleInFlightSaves = (forSessionGeneration = sessionGeneration) => (
        [...inFlightSaves].filter((item) => item.sessionGeneration !== forSessionGeneration)
    );

    const isRegistrationBlocked = () => loggingOut || Boolean(isBlocked());

    const resetSession = () => {
        sessionGeneration += 1;
        cleanupState = 'idle';
        cleanupPromise = null;
        definitiveFailedEndpoint = '';
        deferredCleanupSessionGeneration = 0;
        pendingSettledStaleCleanup = false;
    };

    const flushPendingCleanup = async ({ retry = false, timeoutMs = DEFAULT_LOGOUT_CLEANUP_TIMEOUT_MS } = {}) => {
        const endpoint = readPendingCleanup();
        const initialStaleSaves = getStaleInFlightSaves(sessionGeneration);
        if (!endpoint && initialStaleSaves.length === 0) {
            cleanupState = 'ready';
            definitiveFailedEndpoint = '';
            return { ready: true };
        }

        if (cleanupState === 'running' && cleanupPromise) {
            return cleanupPromise;
        }
        if (initialStaleSaves.length === 0 && definitiveFailedEndpoint && definitiveFailedEndpoint === endpoint) {
            return { ready: true, definitiveFailure: true };
        }
        if (cleanupState === 'waiting' && initialStaleSaves.length > 0 && !retry) {
            return { ready: false, pendingInFlight: true };
        }
        if (cleanupState === 'failed' && !retry) {
            return { ready: false };
        }

        const flushSessionGeneration = sessionGeneration;
        cleanupState = 'running';

        const run = async () => {
            const staleSaves = getStaleInFlightSaves(flushSessionGeneration);
            if (staleSaves.length) {
                let timer;
                try {
                    await Promise.race([
                        Promise.allSettled(staleSaves.map((item) => item.promise)),
                        new Promise((resolve) => { timer = setTimeout(resolve, timeoutMs); })
                    ]);
                } finally {
                    clearTimeout(timer);
                }
            }

            if (sessionGeneration !== flushSessionGeneration || loggingOut) {
                return { ready: false, cancelled: true };
            }

            if (getStaleInFlightSaves(flushSessionGeneration).length > 0) {
                cleanupState = 'waiting';
                deferredCleanupSessionGeneration = flushSessionGeneration;
                return { ready: false, pendingInFlight: true };
            }

            const targetEndpoint = readPendingCleanup() || endpoint;
            if (!targetEndpoint) {
                definitiveFailedEndpoint = '';
                cleanupState = 'ready';
                return { ready: true };
            }

            const releaseFn = releaseSubscription || deleteSubscription;
            try {
                const result = await releaseFn(targetEndpoint);
                if (sessionGeneration !== flushSessionGeneration || loggingOut) {
                    return { ready: false, cancelled: true };
                }
                if (result?.authError) {
                    cleanupState = 'failed';
                    return { ready: false, authError: true };
                }
                if (isDefinitiveClientError(result)) {
                    definitiveFailedEndpoint = targetEndpoint;
                    cleanupState = 'ready';
                    return { ready: true, definitiveFailure: true };
                }
                if (result?.ok === false) {
                    cleanupState = 'failed';
                    return { ready: false };
                }
                if (readPendingCleanup() === targetEndpoint) {
                    writePendingCleanup('');
                }
                definitiveFailedEndpoint = '';
                cleanupState = 'ready';
                return { ready: true, released: true };
            } catch (error) {
                if (sessionGeneration !== flushSessionGeneration || loggingOut) {
                    return { ready: false, cancelled: true };
                }
                if (isDefinitiveClientError(error)) {
                    definitiveFailedEndpoint = targetEndpoint;
                    cleanupState = 'ready';
                    return { ready: true, definitiveFailure: true };
                }
                cleanupState = 'failed';
                return { ready: false, error };
            }
        };

        const promise = run().finally(() => {
            if (cleanupPromise === promise) {
                cleanupPromise = null;
            }
        });
        cleanupPromise = promise;
        return promise;
    };

    const scheduleSettledStaleCleanup = () => {
        if (loggingOut || disablingCount > 0) return;
        if (getStaleInFlightSaves(sessionGeneration).length > 0) return;
        if (!readPendingCleanup()) return;
        if (cleanupState === 'running' && cleanupPromise) return;

        const canCleanupNow = canRunCleanup ? Boolean(canRunCleanup()) : !isBlocked();
        if (!canCleanupNow && deferredCleanupSessionGeneration !== sessionGeneration) {
            return;
        }

        const triggerSessionGeneration = sessionGeneration;
        deferredCleanupSessionGeneration = 0;
        flushPendingCleanup({ retry: true })
            .then((result) => {
                if (!result || result.cancelled || sessionGeneration !== triggerSessionGeneration || loggingOut) {
                    return;
                }
                onDeferredCleanupResult?.(result);
            })
            .catch(() => {});
    };

    const save = async ({ payload, endpoint = '', isNative = false }) => {
        if (isRegistrationBlocked()) {
            return { skipped: true };
        }

        if (readPendingCleanup() || cleanupState === 'running' || getStaleInFlightSaves().length > 0) {
            const cleanup = await flushPendingCleanup();
            if (cleanup.authError) {
                return { authError: true };
            }
            if (!cleanup.ready || isRegistrationBlocked() || getStaleInFlightSaves().length > 0) {
                return { skipped: true };
            }
        }

        const saveGeneration = generation;
        const saveSessionGeneration = sessionGeneration;
        let resolveTrack;
        const trackedPromise = new Promise((resolve) => { resolveTrack = resolve; });
        const entry = { endpoint, promise: trackedPromise, sessionGeneration: saveSessionGeneration };
        inFlightSaves.add(entry);
        let postStarted = false;

        try {
            if (isRegistrationBlocked() || generation !== saveGeneration) {
                return { skipped: true };
            }

            postStarted = true;
            const result = await saveSubscription(payload);

            // Opt-out or logout started while POST was in flight: drop local token;
            // disable()/cleanupForLogout() awaits inFlightSaves and deletes this endpoint.
            if (isRegistrationBlocked() || generation !== saveGeneration || sessionGeneration !== saveSessionGeneration) {
                return { skipped: true };
            }
            if (result?.authError) {
                return { authError: true };
            }

            if (isNative && endpoint) {
                onNativeEndpointSaved?.(endpoint);
            }
            return { saved: true };
        } catch (error) {
            if (isRegistrationBlocked() || generation !== saveGeneration || sessionGeneration !== saveSessionGeneration) {
                return { skipped: true };
            }
            throw error;
        } finally {
            inFlightSaves.delete(entry);
            const staleSession = sessionGeneration !== saveSessionGeneration;
            const staleSave = postStarted && (isRegistrationBlocked() || generation !== saveGeneration || staleSession);

            if (staleSave && !loggingOut && (disablingCount === 0 || staleSession)) {
                if (endpoint) {
                    writePendingCleanup(endpoint);
                }
                if (staleSession && cleanupState !== 'running') {
                    cleanupState = 'idle';
                    definitiveFailedEndpoint = '';
                }
            }

            resolveTrack();

            if (staleSession && !loggingOut) {
                if (disablingCount > 0) {
                    pendingSettledStaleCleanup = true;
                } else {
                    scheduleSettledStaleCleanup();
                }
            }
        }
    };

    const collectEndpoints = async (inFlightSnapshot) => {
        const endpoints = new Set();
        for (const item of inFlightSnapshot) {
            if (item.endpoint) endpoints.add(item.endpoint);
        }
        const deviceEndpoints = await getDeviceEndpoints();
        for (const endpoint of deviceEndpoints) {
            if (endpoint) endpoints.add(endpoint);
        }
        return [...endpoints];
    };

    const disable = async () => {
        const wasOptedOut = Boolean(getOptedOut());
        generation += 1;
        const disableGeneration = generation;
        disablingCount += 1;
        setOptedOut(true);

        try {
            const pending = [...inFlightSaves];
            if (pending.length) {
                await Promise.allSettled(pending.map((item) => item.promise));
            }

            const endpoints = await collectEndpoints(pending);
            for (const endpoint of endpoints) {
                const result = await deleteSubscription(endpoint);
                if (result?.authError) {
                    return { authError: true };
                }
            }

            await unsubscribeDevice?.();
            onNativeEndpointCleared?.();
            return { disabled: true };
        } catch (error) {
            if (generation === disableGeneration && !wasOptedOut) {
                setOptedOut(false);
            }
            throw error;
        } finally {
            disablingCount -= 1;
            if (disablingCount === 0 && pendingSettledStaleCleanup && !loggingOut) {
                pendingSettledStaleCleanup = false;
                scheduleSettledStaleCleanup();
            }
        }
    };

    const clearOptOut = () => {
        generation += 1;
        setOptedOut(false);
    };

    const cleanupForLogout = async ({ timeoutMs = DEFAULT_LOGOUT_CLEANUP_TIMEOUT_MS, hasAuth = true } = {}) => {
        loggingOut = true;
        generation += 1;
        sessionGeneration += 1;
        cleanupState = 'idle';
        cleanupPromise = null;
        definitiveFailedEndpoint = '';
        deferredCleanupSessionGeneration = 0;
        pendingSettledStaleCleanup = false;
        const logoutSessionGeneration = sessionGeneration;
        let timedOut = false;
        let timer;

        const pending = [...inFlightSaves];
        const existingPending = readPendingCleanup();
        const unconfirmed = new Set();
        if (existingPending) {
            unconfirmed.add(existingPending);
        }
        for (const item of pending) {
            if (item.endpoint) unconfirmed.add(item.endpoint);
        }

        const persistUnconfirmed = () => {
            const remaining = [...unconfirmed];
            if (remaining.length > 0) {
                writePendingCleanup(remaining[remaining.length - 1]);
            } else {
                writePendingCleanup('');
            }
        };

        const work = async () => {
            // Read device endpoints immediately so a timeout while awaiting an in-flight
            // POST still persists the endpoint for the next session to release.
            const deviceEndpointsPromise = Promise.resolve()
                .then(() => getDeviceEndpoints())
                .then((endpoints) => {
                    for (const endpoint of endpoints || []) {
                        if (endpoint) unconfirmed.add(endpoint);
                    }
                    if (timedOut && sessionGeneration === logoutSessionGeneration && unconfirmed.size > 0) {
                        persistUnconfirmed();
                    }
                    return endpoints || [];
                })
                .catch(() => []);

            if (!hasAuth) {
                await deviceEndpointsPromise;
                if (!timedOut) {
                    persistUnconfirmed();
                    onNativeEndpointCleared?.();
                }
                return;
            }

            if (pending.length) {
                await Promise.allSettled(pending.map((item) => item.promise));
            }
            await deviceEndpointsPromise;
            if (timedOut) return;

            const endpoints = [...unconfirmed];
            if (endpoints.length) {
                await Promise.allSettled(
                    endpoints.map(async (endpoint) => {
                        const isExistingPending = Boolean(existingPending && endpoint === existingPending);
                        if (isExistingPending && !releaseSubscription) {
                            return;
                        }
                        const result = isExistingPending
                            ? await releaseSubscription(endpoint)
                            : await deleteSubscription(endpoint);
                        if (result?.authError || result?.ok === false) {
                            return;
                        }
                        unconfirmed.delete(endpoint);
                    })
                );
            }
            if (!timedOut) {
                persistUnconfirmed();
                onNativeEndpointCleared?.();
            }
        };

        try {
            await Promise.race([
                work().catch(() => {}),
                new Promise((resolve) => {
                    timer = setTimeout(() => {
                        timedOut = true;
                        resolve();
                    }, timeoutMs);
                })
            ]);
            if (timedOut) {
                persistUnconfirmed();
                onNativeEndpointCleared?.();
            }
        } finally {
            clearTimeout(timer);
            loggingOut = false;
        }
    };

    return {
        isRegistrationBlocked,
        resetSession,
        flushPendingCleanup,
        save,
        disable,
        clearOptOut,
        cleanupForLogout
    };
};
