import React, { useState, useEffect, useCallback, useRef, Suspense } from 'react';
import { Pause, Eye, SignOut, CaretLeft } from '@phosphor-icons/react';

// Lib
import { saveSession, getSession, getToken, clearSession, hasValidSession } from './lib/session';
import { api, cache } from './lib/api';
import { INITIAL_DATA_STATE, TAB_ORDER } from './lib/config';
import { clearUiState, isUiStateFresh, readUiState, saveUiState } from './lib/uiState';
import { getNotificationPermission, prefetchViews, supportsPushNotifications, supportsWebPushNotifications, urlBase64ToUint8Array } from './lib/browserCapabilities';
import { isNativeApp } from './lib/platform';
import {
    checkNativeNotificationPermission,
    getDeliveredCoachHints,
    registerNativePush,
    registerNativePushListeners,
    removeDeliveredNotificationsForClient,
    requestNativeNotificationPermission,
    toApnsEndpoint
} from './lib/nativePush';
import { applyPushHintsToUsers, extractPushHint } from './lib/pushHints';
import { createPushLifecycle } from './lib/pushLifecycle';

import { getReadBound } from './lib/readBound';
import { setAppBadgeCount, unreadCheckinTotal } from './lib/appBadge';
import { haptic } from './lib/haptic';
import { todayLocalISODate } from './lib/formatters';

// Hooks
import { useSwipe, usePullToRefresh, useOnlineStatus, useShellMode } from './hooks';
import { useActivity } from './lib/useActivity';
import { useRailBackStack } from './lib/railBack';
import { SHELL_RAIL, SHELL_WIDE } from './lib/shellMode';

// Components (eagerly loaded — small and used everywhere)
import { Skeleton, Button, IconButton, PageTitle } from './components/ui';
import { useToast } from './components/Toast';
import LoginScreen from './components/LoginScreen';
import ReauthPrompt from './components/ReauthPrompt';
import Header from './components/Header';
import Navigation from './components/Navigation';
import InstallPrompt from './components/InstallPrompt';
import { ViewErrorBoundary, ViewSkeleton } from './components/ViewBoundary';
import { lazyView } from './lib/lazyView';

// Varsel-trykk som kom mens bruker ikke var innlogget; åpnes etter innlogging.
const PENDING_PUSH_HINT_KEY = 'jnm_pending_push_client';
const PENDING_PUSH_TAB_KEY = 'jnm_pending_push_tab';
const PUSH_OPT_OUT_KEY = 'jnm_push_opt_out';
const NATIVE_PUSH_ENDPOINT_KEY = 'jnm_native_push_endpoint';
const PENDING_PUSH_CLEANUP_KEY = 'jnm_pending_push_cleanup';

const isValidTab = (tab) => typeof tab === 'string' && TAB_ORDER.includes(tab);
const readStoredString = (key) => {
    try { return localStorage.getItem(key) || ''; } catch { return ''; }
};
const writeStoredString = (key, value) => {
    try { localStorage.setItem(key, value); } catch {}
};
const removeStoredKey = (key) => {
    try { localStorage.removeItem(key); } catch {}
};

// Views (lazy loaded — each gets its own chunk)
const CoachDashboard = lazyView(() => import('./views/CoachDashboard'));
const DashboardView = lazyView(() => import('./views/DashboardView'));
const WeightProgressView = lazyView(() => import('./views/WeightProgressView'));
const GalleryView = lazyView(() => import('./views/GalleryView'));
const NamedPlansSection = lazyView(() => import('./views/NamedPlansSection'));
const CheckInView = lazyView(() => import('./views/CheckInView'));
const ATHLETE_VIEWS = [DashboardView, CheckInView, NamedPlansSection, GalleryView, WeightProgressView];

const isPlainObject = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

const mergeUserData = (previous, incoming) => {
    if (!isPlainObject(incoming)) return previous;
    return {
        ...previous,
        ...incoming,
        checkins: Array.isArray(incoming.checkins) ? incoming.checkins : previous.checkins,
        periods: Array.isArray(incoming.periods) ? incoming.periods : previous.periods,
        galleryImages: Array.isArray(incoming.galleryImages) ? incoming.galleryImages : previous.galleryImages
    };
};

const readBootUser = () => {
    const user = getSession();
    return user && getToken() ? user : null;
};

const readCachedUserData = (userId) => {
    const cached = cache.get(`user-data-${userId}`, { allowStale: true });
    return isPlainObject(cached) ? mergeUserData(INITIAL_DATA_STATE, cached) : INITIAL_DATA_STATE;
};

const scheduleIdle = (fn, timeout, fallbackDelay) => {
    if (typeof window !== 'undefined' && typeof window.requestIdleCallback === 'function') {
        const idleId = window.requestIdleCallback(fn, { timeout });
        return () => window.cancelIdleCallback?.(idleId);
    }
    const timeoutId = window.setTimeout(fn, fallbackDelay);
    return () => window.clearTimeout(timeoutId);
};

const TOUCH_EVENTS = ['onTouchStart', 'onTouchMove', 'onTouchEnd', 'onTouchCancel'];

// Keep gesture state below App so dragging only redraws the refresh indicator.
// The children keep their identity while this component updates its own state.
const RefreshFrame = ({ children, onRefresh, enabled, swipeHandlers }) => {
    const { handlers, pullIndicator } = usePullToRefresh(onRefresh, { enabled });
    const touchProps = Object.fromEntries(TOUCH_EVENTS.map((name) => [
        name,
        (event) => {
            swipeHandlers[name](event);
            handlers[name](event);
        }
    ]));
    return (
        <div className="app-frame app-frame-nav" {...touchProps}>
            {pullIndicator}
            {children}
        </div>
    );
};

const App = () => {
    const toast = useToast();
    const isOnline = useOnlineStatus();
    const shell = useShellMode();
    const isWide = shell === SHELL_WIDE;
    const isRail = shell === SHELL_RAIL;
    const { top: registeredRailBack } = useRailBackStack();
    const [currentUser, setCurrentUser] = useState(readBootUser);
    const [activeTab, setActiveTab] = useState('dashboard');
    const [allUsers, setAllUsers] = useState(() => {
        const user = readBootUser();
        if (user?.role !== 'coach') return [];
        const cached = cache.get('users-list', { allowStale: true });
        return Array.isArray(cached) ? cached : [];
    });
    const [viewingClient, setViewingClient] = useState(() => {
        const user = readBootUser();
        return user?.role === 'athlete' ? user : null;
    });

    const [isClientPreview, setIsClientPreview] = useState(false);
    const [isClientLoading, setIsClientLoading] = useState(false);
    const [showWeightHistory, setShowWeightHistory] = useState(false);
    const selectClientRef = useRef(0);

    const [currentData, setCurrentData] = useState(() => {
        const user = readBootUser();
        return user?.role === 'athlete' ? readCachedUserData(user.id) : INITIAL_DATA_STATE;
    });
    const [isUsersLoading, setIsUsersLoading] = useState(false);
    const [showReauthPrompt, setShowReauthPrompt] = useState(false);
    const [notificationPermission, setNotificationPermission] = useState(getNotificationPermission);
    const [pushOptedOut, setPushOptedOut] = useState(() => readStoredString(PUSH_OPT_OUT_KEY) === '1');
    const [pushBusy, setPushBusy] = useState(false);
    const currentUserRef = useRef(currentUser);
    currentUserRef.current = currentUser;
    const loggingOutRef = useRef(false);
    const notificationPermissionRef = useRef(notificationPermission);
    notificationPermissionRef.current = notificationPermission;
    const pushOptedOutRef = useRef(pushOptedOut);
    pushOptedOutRef.current = pushOptedOut;
    const ensurePushSubscriptionRef = useRef(null);
    const deferredPushRegistrationRef = useRef(false);
    const nativePushEndpointRef = useRef(readStoredString(NATIVE_PUSH_ENDPOINT_KEY));
    const refreshAthleteDataRef = useRef(null);
    const [swipeDirection, setSwipeDirection] = useState('none');
    const [swipeEdge, setSwipeEdge] = useState(null);
    const coachUnreadSnapshotRef = useRef(new Map());
    const hasPrimedCoachNotificationsRef = useRef(false);
    const serviceWorkerRegistrationRef = useRef(null);
    const latestUiStateRef = useRef(null);
    const hasRestoredUiStateRef = useRef(false);
    const restoreScrollYRef = useRef(null);
    const skipNextAthleteFetchRef = useRef(readBootUser()?.role === 'athlete');
    const swipeEdgeTimeoutRef = useRef(null);
    // Speiler currentData slik at handleSelectClient kan lese siste data uten å bli
    // gjenskapt ved hver dataendring (som ellers bryter React.memo på CoachDashboard).
    const currentDataRef = useRef(currentData);

    useEffect(() => {
        currentDataRef.current = currentData;
    }, [currentData]);

    // Hold utøverens arkivstatus i sync med serveren uten ny innlogging.
    const syncAthleteArchiveStatus = useCallback((isArchived) => {
        const archived = Boolean(isArchived);
        let nextUser = null;

        setCurrentUser(prev => {
            if (!prev || prev.role !== 'athlete') return prev;
            if (Boolean(prev.is_archived) === archived) return prev;
            nextUser = { ...prev, is_archived: archived };
            return nextUser;
        });

        // For utøvere er viewingClient alltid dem selv; activity-callback
        // sendes kun for athlete-rollen, så dette treffer ikke coach-valg.
        setViewingClient(prev => {
            if (!prev) return prev;
            if (Boolean(prev.is_archived) === archived) return prev;
            return { ...prev, is_archived: archived };
        });

        if (nextUser) {
            const token = getToken();
            if (token) saveSession({ ...nextUser, token });
        }
    }, []);

    const applyAthleteData = useCallback((data) => {
        if (!data || typeof data !== 'object') return;
        setCurrentData(prev => mergeUserData(prev, data));
        if ('isArchived' in data) syncAthleteArchiveStatus(data.isArchived);
    }, [syncAthleteArchiveStatus]);

    const handleActivityStatus = useCallback((status) => {
        if (status && 'isArchived' in status) {
            syncAthleteArchiveStatus(status.isArchived);
        }
    }, [syncAthleteArchiveStatus]);

    useActivity(
        currentUser?.id,
        currentUser?.role === 'athlete' ? handleActivityStatus : undefined
    );

    const deliverCoachCheckinAlert = useCallback((clientsWithNewCheckins) => {
        if (!clientsWithNewCheckins.length) return;

        const totalNewCheckins = clientsWithNewCheckins.reduce((sum, client) => sum + client.delta, 0);
        const firstClient = clientsWithNewCheckins[0]?.name;
        const multipleClients = clientsWithNewCheckins.length > 1;
        const message = multipleClients
            ? `${totalNewCheckins} nye ukesrapporter fra ${clientsWithNewCheckins.length} utøvere`
            : `${firstClient} har sendt ${totalNewCheckins > 1 ? `${totalNewCheckins} nye ukesrapporter` : 'en ny ukesrapport'}`;

        toast(message, 'info');

        if (
            typeof window === 'undefined' ||
            !('Notification' in window) ||
            Notification.permission !== 'granted' ||
            document.visibilityState === 'visible'
        ) {
            return;
        }

        const body = multipleClients
            ? clientsWithNewCheckins.map(client => `${client.name}: +${client.delta}`).join(', ')
            : 'Åpne appen for å lese ukesrapporten.';

        const notification = new Notification('Ny ukesrapport', {
            body,
            icon: '/icon-192.png',
            badge: '/icon-192.png',
            tag: 'coach-checkin-alert'
        });

        notification.onclick = () => {
            window.focus();
            notification.close();
        };
    }, [toast]);

    const usersFetchGenerationRef = useRef(0);
    const allUsersRef = useRef(allUsers);

    const applyUsersList = useCallback((nextUsers, { notify = false } = {}) => {
        if (!Array.isArray(nextUsers)) return;
        const normalizedUsers = nextUsers.map(user => (
            user && typeof user === 'object'
                ? { ...user, is_archived: Boolean(user.is_archived) }
                : user
        ));
        allUsersRef.current = normalizedUsers;
        setAllUsers(normalizedUsers);
        cache.set('users-list', normalizedUsers);

        setCurrentUser(prevUser => {
            if (!prevUser) return prevUser;
            const refreshedUser = normalizedUsers.find(user => user.id === prevUser.id);
            return refreshedUser ? { ...prevUser, ...refreshedUser } : prevUser;
        });

        // Hold åpen klient i sync med arkivstatus fra listen, ellers kan diet/trening
        // og andre arkiv-guards bruke utdatert is_archived.
        setViewingClient(prevClient => {
            if (!prevClient) return prevClient;
            const refreshedClient = normalizedUsers.find(user => user.id === prevClient.id);
            return refreshedClient ? { ...prevClient, ...refreshedClient } : prevClient;
        });

        const nextUnreadSnapshot = new Map(
            normalizedUsers
                .filter(user => user.role === 'athlete')
                .map(user => [user.id, Number(user.unreadCheckins) || 0])
        );

        if (!hasPrimedCoachNotificationsRef.current) {
            coachUnreadSnapshotRef.current = nextUnreadSnapshot;
            hasPrimedCoachNotificationsRef.current = true;
            return;
        }

        if (notify) {
            const clientsWithNewCheckins = normalizedUsers
                .filter(user => user.role === 'athlete')
                .map(user => {
                    const previousUnread = coachUnreadSnapshotRef.current.get(user.id) || 0;
                    const currentUnread = Number(user.unreadCheckins) || 0;
                    return currentUnread > previousUnread
                        ? { id: user.id, name: user.name, delta: currentUnread - previousUnread }
                        : null;
                })
                .filter(Boolean);

            deliverCoachCheckinAlert(clientsWithNewCheckins);
        }

        coachUnreadSnapshotRef.current = nextUnreadSnapshot;
    }, [deliverCoachCheckinAlert]);

    // Bruk push-hint optimistisk på lista før serveren har svart. Skrives ikke til cachen;
    // snapshot holdes i sync slik at påfølgende server-svar ikke gir dobbel toast.
    const applyPushHints = useCallback((hints) => {
        const nextUsers = applyPushHintsToUsers(allUsersRef.current, hints);
        if (nextUsers === allUsersRef.current) return;
        nextUsers.forEach((user, index) => {
            if (user !== allUsersRef.current[index] && user?.role === 'athlete') {
                coachUnreadSnapshotRef.current.set(user.id, Number(user.unreadCheckins) || 0);
            }
        });
        allUsersRef.current = nextUsers;
        setAllUsers(nextUsers);
    }, []);

    const getWebPushSubscription = useCallback(async () => {
        if (isNativeApp() || !supportsWebPushNotifications()) return null;
        let registration = serviceWorkerRegistrationRef.current;
        if (!registration) {
            registration = await navigator.serviceWorker.getRegistration();
            if (registration) serviceWorkerRegistrationRef.current = registration;
        }
        return (await registration?.pushManager?.getSubscription()) || null;
    }, []);

    const setOptedOutState = useCallback((optedOut) => {
        if (optedOut) {
            writeStoredString(PUSH_OPT_OUT_KEY, '1');
        } else {
            removeStoredKey(PUSH_OPT_OUT_KEY);
        }
        pushOptedOutRef.current = optedOut;
        setPushOptedOut(optedOut);
    }, []);

    const pushLifecycleRef = useRef(null);
    if (!pushLifecycleRef.current) {
        pushLifecycleRef.current = createPushLifecycle({
            isBlocked: () => {
                const user = currentUserRef.current;
                if (!user) return true;
                return user.role === 'athlete' && (pushOptedOutRef.current || Boolean(user.is_archived));
            },
            canRunCleanup: () => {
                const user = currentUserRef.current;
                return Boolean(user && getToken() && (user.role === 'coach' || user.role === 'athlete'));
            },
            getOptedOut: () => pushOptedOutRef.current,
            setOptedOut: setOptedOutState,
            saveSubscription: (payload) => api.savePushSubscription(payload),
            deleteSubscription: (endpoint) => api.deletePushSubscription(endpoint),
            releaseSubscription: (endpoint) => api.releasePushSubscription(endpoint),
            getPendingCleanup: () => readStoredString(PENDING_PUSH_CLEANUP_KEY),
            setPendingCleanup: (endpoint) => {
                if (endpoint) {
                    writeStoredString(PENDING_PUSH_CLEANUP_KEY, endpoint);
                } else {
                    removeStoredKey(PENDING_PUSH_CLEANUP_KEY);
                }
            },
            getDeviceEndpoints: async () => {
                if (isNativeApp()) {
                    const endpoint = nativePushEndpointRef.current || readStoredString(NATIVE_PUSH_ENDPOINT_KEY);
                    return endpoint ? [endpoint] : [];
                }
                const subscription = await getWebPushSubscription();
                return subscription?.endpoint ? [subscription.endpoint] : [];
            },
            unsubscribeDevice: async () => {
                if (isNativeApp()) return;
                const subscription = await getWebPushSubscription();
                await subscription?.unsubscribe().catch(() => {});
            },
            onNativeEndpointSaved: (endpoint) => {
                nativePushEndpointRef.current = endpoint;
                writeStoredString(NATIVE_PUSH_ENDPOINT_KEY, endpoint);
            },
            onNativeEndpointCleared: () => {
                nativePushEndpointRef.current = '';
                removeStoredKey(NATIVE_PUSH_ENDPOINT_KEY);
            },
            onDeferredCleanupResult: (result) => {
                if (result?.authError) {
                    setShowReauthPrompt(true);
                    return;
                }
                if (!result?.ready || !deferredPushRegistrationRef.current) return;
                deferredPushRegistrationRef.current = false;
                const user = currentUserRef.current;
                if (!user || !getToken()) return;
                if (user.role !== 'coach' && user.role !== 'athlete') return;
                if (user.role === 'athlete' && (pushOptedOutRef.current || Boolean(user.is_archived))) return;
                if (notificationPermissionRef.current !== 'granted') return;
                if (isNativeApp()) {
                    registerNativePush().catch(error => console.error('[Push] Kunne ikke registrere iOS-varsler:', error));
                } else {
                    ensurePushSubscriptionRef.current?.().catch(error => {
                        console.error('[Push] Kunne ikke sikre push-abonnement:', error);
                    });
                }
            }
        });
    }

    const saveNativePushToken = useCallback(async (deviceToken) => {
        if (!deviceToken) throw new Error('Mangler enhetstoken for push');
        const endpoint = toApnsEndpoint(deviceToken);
        const result = await pushLifecycleRef.current.save({
            payload: {
                platform: 'ios',
                deviceToken,
                endpoint
            },
            endpoint,
            isNative: true
        });
        if (result.authError) {
            setShowReauthPrompt(true);
            return false;
        }
        return Boolean(result.saved);
    }, []);

    useEffect(() => {
        allUsersRef.current = allUsers;
    }, [allUsers]);

    const handleSelectClientRef = useRef(null);
    const refreshUsersRef = useRef(null);
    // Utøver fra push-trykk som ikke fantes i lista; åpnes/droppes når serverlista kommer.
    const pendingPushClientRef = useRef(null);
    const viewingClientRef = useRef(null);
    const PENDING_PUSH_MAX_AGE_MS = 15000;
    const readDeliveredHintsRef = useRef(null);

    const ensurePushSubscription = useCallback(async ({ retryPendingCleanup = false } = {}) => {
        if (pushLifecycleRef.current.isRegistrationBlocked()) return false;

        const cleanup = await pushLifecycleRef.current.flushPendingCleanup({ retry: retryPendingCleanup });
        if (cleanup.authError) {
            setShowReauthPrompt(true);
            return false;
        }
        if (!cleanup.ready) {
            if (cleanup.pendingInFlight) {
                deferredPushRegistrationRef.current = true;
            }
            if (retryPendingCleanup && cleanup.error) throw cleanup.error;
            return false;
        }
        deferredPushRegistrationRef.current = false;
        if (pushLifecycleRef.current.isRegistrationBlocked()) return false;

        if (isNativeApp()) {
            await registerNativePush();
            return true;
        }

        if (!supportsWebPushNotifications()) {
            throw new Error('Push støttes ikke på denne enheten');
        }

        const vapidPublicKey = import.meta.env.VITE_WEB_PUSH_PUBLIC_KEY;
        if (!vapidPublicKey) {
            throw new Error('Mangler VITE_WEB_PUSH_PUBLIC_KEY');
        }

        // Bruk eksisterende registrering (registreres én gang i useEffect ved oppstart)
        let registration = serviceWorkerRegistrationRef.current;
        if (!registration) {
            registration = await navigator.serviceWorker.ready;
            serviceWorkerRegistrationRef.current = registration;
        }
        if (pushLifecycleRef.current.isRegistrationBlocked()) return false;

        let subscription = await registration.pushManager.getSubscription();
        if (pushLifecycleRef.current.isRegistrationBlocked()) return false;
        if (!subscription) {
            subscription = await registration.pushManager.subscribe({
                userVisibleOnly: true,
                applicationServerKey: urlBase64ToUint8Array(vapidPublicKey)
            });
            if (pushLifecycleRef.current.isRegistrationBlocked()) {
                await subscription.unsubscribe().catch(() => {});
                return false;
            }
        }

        const subJson = subscription.toJSON();
        const result = await pushLifecycleRef.current.save({
            payload: subJson,
            endpoint: subJson?.endpoint || subscription.endpoint || '',
            isNative: false
        });
        if (result.authError) {
            setShowReauthPrompt(true);
            return false;
        }
        return Boolean(result.saved);
    }, []);
    ensurePushSubscriptionRef.current = ensurePushSubscription;

    const [clientListState, setClientListState] = useState(null);

    // Header «Ny utøver» → CoachDashboard owns the modal and opens it when this counter changes.
    const [newAthleteRequest, setNewAthleteRequest] = useState(0);
    const requestNewAthlete = useCallback(() => setNewAthleteRequest((count) => count + 1), []);

    const requestPushNotifications = useCallback(async () => {
        if (!supportsPushNotifications()) {
            toast('Denne enheten støtter ikke pushvarsler', 'error');
            setNotificationPermission('unsupported');
            return;
        }

        const toastBlocked = () => toast(
            isNativeApp()
                ? 'Varsler er blokkert. Åpne iOS-innstillinger for JNM Coaching for å tillate varsler.'
                : 'Systemvarsler er blokkert i nettleseren.',
            'error'
        );

        let permission = notificationPermission;
        if (permission === 'denied') {
            toastBlocked();
            return;
        }

        setPushBusy(true);
        try {
            if (permission !== 'granted') {
                permission = isNativeApp()
                    ? await requestNativeNotificationPermission()
                    : await Notification.requestPermission();
                setNotificationPermission(permission);
            }
            if (permission !== 'granted') {
                if (permission === 'denied') toastBlocked();
                return;
            }

            const wasOptedOut = pushOptedOutRef.current;
            pushLifecycleRef.current.clearOptOut();

            const shouldRegisterNow = !isNativeApp() || notificationPermission === 'granted' || wasOptedOut;
            const saved = shouldRegisterNow ? await ensurePushSubscription({ retryPendingCleanup: true }) : true;
            if (saved !== false) toast('Pushvarsler er aktivert');
        } catch (error) {
            console.error('[Push] Kunne ikke aktivere pushvarsler:', error);
            toast(error.message || 'Kunne ikke aktivere pushvarsler', 'error');
        } finally {
            setPushBusy(false);
        }
    }, [notificationPermission, ensurePushSubscription, toast]);

    const disablePushNotifications = useCallback(async () => {
        setPushBusy(true);
        try {
            const result = await pushLifecycleRef.current.disable();
            if (result.authError) {
                setShowReauthPrompt(true);
                return;
            }
            toast('Varsler er slått av');
        } catch (error) {
            console.error('[Push] Kunne ikke slå av varsler:', error);
            toast(error.message || 'Kunne ikke slå av varsler', 'error');
        } finally {
            setPushBusy(false);
        }
    }, [toast]);

    const handleToggleAthleteNotifications = useCallback((nextEnabled) => {
        if (nextEnabled) return requestPushNotifications();
        return disablePushNotifications();
    }, [requestPushNotifications, disablePushNotifications]);

    // ============================================
    // FIKSET INIT - Vis UI umiddelbart, oppdater i bakgrunn
    // ============================================
    useEffect(() => {
        const init = async () => {
            // 1. Sjekk lokal session FØRST - bruk den umiddelbart
            const sessionUser = getSession();
            const token = getToken();

            if (sessionUser && token) {
                setCurrentUser(sessionUser);

                if (sessionUser.role === 'athlete') {
                    skipNextAthleteFetchRef.current = true;
                    setViewingClient(sessionUser);
                    api.getUserData(sessionUser.id, false).then(result => {
                        if (result.authError) {
                            setShowReauthPrompt(true);
                        } else if (result.data) {
                            applyAthleteData(result.data);
                        }
                    }).catch(e => console.error('[Init] Feil ved henting av athlete-data:', e));
                }

                if (sessionUser.role === 'coach') {
                    // Vis evt. cached brukerliste umiddelbart. Selve nettverkskallet gjøres
                    // av coach-polling-effekten, slik at vi unngår to identiske kall ved oppstart.
                    const cachedUsers = cache.get('users-list');
                    if (Array.isArray(cachedUsers) && cachedUsers.length) {
                        setAllUsers(cachedUsers);
                    }
                }
            }
        };
        init();
    }, []);

    useEffect(() => {
        let cancelled = false;

        const refreshPermission = async () => {
            if (isNativeApp()) {
                const permission = await checkNativeNotificationPermission();
                if (!cancelled) setNotificationPermission(permission);
                return;
            }
            if (!cancelled) setNotificationPermission(getNotificationPermission());
        };

        refreshPermission();
        return () => {
            cancelled = true;
        };
    }, [currentUser?.role]);

    useEffect(() => {
        if (isNativeApp() || !currentUser || typeof window === 'undefined' || !('serviceWorker' in navigator)) {
            return;
        }
        return scheduleIdle(() => {
            navigator.serviceWorker.register('/sw.js')
                .then(registration => { serviceWorkerRegistrationRef.current = registration; })
                .catch(error => console.error('[Push] Kunne ikke registrere service worker:', error));
        }, 3000, 1500);
    }, [currentUser?.id]);

    // Prefetch view-chunks når appen er lastet (gjør tab-bytte instant)
    useEffect(() => {
        if (!currentUser) return;
        const views = currentUser.role === 'coach' ? [CoachDashboard, ...ATHLETE_VIEWS] : ATHLETE_VIEWS;
        return scheduleIdle(() => prefetchViews(views), 3000, 2000);
    }, [currentUser?.role]);

    // Visibility change handler - sjekk session når app blir synlig
    useEffect(() => {
        const handleVisibility = async () => {
            if (document.visibilityState === 'visible' && currentUser) {
                if (isNativeApp()) {
                    setNotificationPermission(await checkNativeNotificationPermission());
                } else {
                    setNotificationPermission(getNotificationPermission());
                }
                if (!hasValidSession()) {
                    console.warn('[Visibility] Session borte - viser re-auth prompt');
                    setShowReauthPrompt(true);
                }
            }
        };

        document.addEventListener('visibilitychange', handleVisibility);
        return () => document.removeEventListener('visibilitychange', handleVisibility);
    }, [currentUser]);

    useEffect(() => {
        if (currentUser?.role !== 'coach') return;
        const unread = unreadCheckinTotal(allUsers);
        if (unread > 0) setAppBadgeCount(unread);
    }, [currentUser?.role, allUsers]);

    useEffect(() => {
        if (currentUser?.role !== 'coach') {
            coachUnreadSnapshotRef.current = new Map();
            hasPrimedCoachNotificationsRef.current = false;
            return;
        }

        let isCancelled = false;

        const refreshUsers = async (notify = true) => {
            const generation = usersFetchGenerationRef.current;
            try {
                const result = await api.getUsers(false);
                // Ignorer utdaterte svar — en nyere mutasjon/poll eier listen.
                if (isCancelled || generation !== usersFetchGenerationRef.current) return;
                if (result.authError) {
                    pendingPushClientRef.current = null;
                    setShowReauthPrompt(true);
                    return;
                }
                if (result.data) {
                    const fresh = !result.fromCache && !result.networkError;
                    if (fresh) {
                        readDeliveredHintsRef.current = null;
                        if (unreadCheckinTotal(result.data) === 0) setAppBadgeCount(0);
                    }
                    if (fresh || !allUsersRef.current.length) applyUsersList(result.data, { notify });

                    // Push-trykk på utøver som ikke fantes i cachen: listen har fylt inn resten
                    // via merge av viewingClient. Finnes utøveren fortsatt ikke, dropp stille.
                    let pending = pendingPushClientRef.current;
                    if (pending && Date.now() - pending.at > PENDING_PUSH_MAX_AGE_MS) {
                        pendingPushClientRef.current = null;
                        pending = null;
                    }
                    // Ved nettverksfeil (tom/cachet liste) avgjør vi ikke om utøveren finnes.
                    if (pending && Array.isArray(result.data) && !result.networkError && !result.fromCache) {
                        pendingPushClientRef.current = null;
                        const found = result.data.find(user => String(user?.id) === String(pending.id));
                        if (found && !pending.name) {
                            // Trykket kom uten navn: åpne nå som listen er her.
                            handleSelectClientRef.current?.(
                                { ...found, is_archived: Boolean(found.is_archived), unreadCheckins: Math.max(1, Number(found.unreadCheckins) || 0) },
                                { fresh: true }
                            );
                        } else if (!found && pending.name && String(viewingClientRef.current?.id) === String(pending.id)) {
                            selectClientRef.current += 1;
                            setViewingClient(null);
                            setIsClientLoading(false);
                        }
                    }
                }
            } catch (error) {
                if (!isCancelled && generation === usersFetchGenerationRef.current) {
                    pendingPushClientRef.current = null;
                    console.error('[Coach Poll] Kunne ikke oppdatere brukerliste:', error);
                }
            } finally {
                if (!isCancelled && generation === usersFetchGenerationRef.current) {
                    setIsUsersLoading(false);
                }
            }
        };

        refreshUsersRef.current = refreshUsers;

        const applyDeliveredHints = () => {
            const generation = usersFetchGenerationRef.current;
            const read = async () => {
                const hints = await getDeliveredCoachHints();
                if (readDeliveredHintsRef.current === read && generation === usersFetchGenerationRef.current) {
                    applyPushHints(hints);
                }
            };
            readDeliveredHintsRef.current = read;
            void read();
        };

        // Ikke poll i bakgrunnen; visibilitychange henter ferske data ved retur.
        const intervalId = window.setInterval(() => {
            if (document.visibilityState === 'visible') refreshUsers(true);
        }, 60000);

        setIsUsersLoading(true);
        applyDeliveredHints();
        refreshUsers(false);

        const handleVisibilityRefresh = () => {
            if (document.visibilityState === 'visible') {
                applyDeliveredHints();
                refreshUsers(true);
            }
        };

        document.addEventListener('visibilitychange', handleVisibilityRefresh);

        return () => {
            isCancelled = true;
            refreshUsersRef.current = null;
            readDeliveredHintsRef.current = null;
            window.clearInterval(intervalId);
            document.removeEventListener('visibilitychange', handleVisibilityRefresh);
        };
    }, [currentUser?.role, currentUser?.id, applyUsersList, applyPushHints]);

    useEffect(() => {
        if (!currentUser || !getToken()) return undefined;
        if (currentUser.role !== 'coach' && currentUser.role !== 'athlete') return undefined;

        let cancelled = false;
        pushLifecycleRef.current.flushPendingCleanup().then((result) => {
            if (cancelled) return;
            if (result?.authError) {
                setShowReauthPrompt(true);
            }
        });

        return () => {
            cancelled = true;
        };
    }, [currentUser?.id, currentUser?.role]);

    useEffect(() => {
        if (isNativeApp() || !currentUser || notificationPermission !== 'granted') {
            return undefined;
        }
        if (currentUser.role !== 'coach' && currentUser.role !== 'athlete') {
            return undefined;
        }
        if (currentUser.role === 'athlete' && (pushOptedOut || currentUser.is_archived)) {
            return undefined;
        }

        // Ikke konkurrer med den kritiske oppstartshentingen.
        return scheduleIdle(() => {
            ensurePushSubscription().catch(error => {
                console.error('[Push] Kunne ikke sikre push-abonnement:', error);
            });
        }, 4000, 2000);
    }, [currentUser?.role, currentUser?.id, currentUser?.is_archived, notificationPermission, pushOptedOut, ensurePushSubscription]);

    const refreshAthleteData = useCallback(async () => {
        if (!currentUser?.id || currentUser.role !== 'athlete') return;
        try {
            const result = await api.getUserData(currentUser.id, false);
            if (result.authError) {
                setShowReauthPrompt(true);
            } else if (result.data) {
                applyAthleteData(result.data);
            }
        } catch (error) {
            console.error('[App] Kunne ikke hente oppdatert utøverdata:', error);
        }
    }, [currentUser?.id, currentUser?.role, applyAthleteData]);

    useEffect(() => {
        refreshAthleteDataRef.current = refreshAthleteData;
    }, [refreshAthleteData]);

    useEffect(() => {
        if (viewingClient && currentUser?.role === 'athlete') {
            if (skipNextAthleteFetchRef.current) {
                skipNextAthleteFetchRef.current = false;
                return;
            }
            setIsClientLoading(true);
            api.getUserData(viewingClient.id, false)
                .then(result => {
                    if (result.authError) {
                        console.warn('[App] Auth-feil ved henting av klientdata');
                        setShowReauthPrompt(true);
                    } else if (result.data) {
                        applyAthleteData(result.data);
                    }
                })
                .catch(() => {
                    console.error('[App] Kunne ikke hente athlete-data');
                })
                .finally(() => setIsClientLoading(false));
        }
    }, [viewingClient, currentUser?.role, applyAthleteData]);

    const handleLogin = useCallback((user) => {
        cache.invalidateAll();
        hasRestoredUiStateRef.current = false;
        deferredPushRegistrationRef.current = false;
        pushLifecycleRef.current.resetSession();
        currentUserRef.current = user;
        setCurrentUser(user);
        saveSession(user);
        setShowReauthPrompt(false);
        if (user.role === 'athlete') {
            setCurrentData(INITIAL_DATA_STATE);
            setViewingClient(user);
        }
    }, []);

    const handleReauth = useCallback(() => {
        setClientListState(null);
        setIsClientPreview(false);
        clearSession();
        cache.invalidateAll();
        clearUiState();
        deferredPushRegistrationRef.current = false;
        pushLifecycleRef.current.resetSession();
        hasRestoredUiStateRef.current = false;
        restoreScrollYRef.current = null;
        currentUserRef.current = null;
        setCurrentUser(null);
        setViewingClient(null);
        setShowReauthPrompt(false);
    }, []);

    const handleLogout = useCallback(async () => {
        if (loggingOutRef.current) return;
        loggingOutRef.current = true;
        try {
            await pushLifecycleRef.current.cleanupForLogout({ hasAuth: Boolean(getToken()) });
        } finally {
            loggingOutRef.current = false;
            handleReauth();
            setActiveTab('dashboard');
            setAppBadgeCount(0);
        }
    }, [handleReauth]);

    const handleNewCheckin = useCallback(async (entry) => {
        if (!viewingClient) return;
        const result = await api.submitCheckin(viewingClient.id, entry);
        if (result.authError) {
            setShowReauthPrompt(true);
            return null;
        }
        const savedCheckin = result.data?.checkin;
        if (!savedCheckin) {
            throw new Error('Mangler lagret ukesrapport fra serveren');
        }
        setCurrentData(prev => ({
            ...prev,
            checkins: [savedCheckin, ...prev.checkins]
        }));
        return savedCheckin;
    }, [viewingClient]);

    // Ref for å spore pågående lagring og hindre dobbelt-klikk
    const savingRef = React.useRef(false);
    const periodActionSavingRef = React.useRef(false);

    const handleUpdateData = useCallback(async (keyOrObj, value) => {
        if (!viewingClient) return { error: 'Velg en utøver før du lagrer.' };

        const updates = typeof keyOrObj === 'string' ? { [keyOrObj]: value } : keyOrObj;
        const isPeriodAction = ['create_period', 'end_period', 'update_period', 'delete_period'].includes(updates?.action);
        const lockRef = isPeriodAction ? periodActionSavingRef : savingRef;

        if (lockRef.current) {
            return isPeriodAction ? undefined : { error: 'En annen endring lagres. Prøv igjen om litt.' };
        }
        lockRef.current = true;

        let previousData;
        const requireAuth = (result) => {
            if (!result.authError) return false;
            setShowReauthPrompt(true);
            if (previousData) setCurrentData(previousData);
            return true;
        };
        const AUTH_ERROR = { error: 'Økten er utløpt. Logg inn på nytt.' };

        try {
            if (updates.action === 'create_period') {
                const result = await api.createPeriod(viewingClient.id, updates.name, updates.startingWeight, updates.goalWeight);
                if (requireAuth(result)) return AUTH_ERROR;
                const newPeriod = result.data?.period;
                if (!newPeriod) return { error: 'Kunne ikke opprette runden.' };
                setCurrentData(prev => ({
                    ...prev,
                    periods: [newPeriod, ...(prev.periods || []).map(p => ({ ...p, isActive: false }))],
                    currentPeriodId: newPeriod.id,
                    startingWeight: newPeriod.startingWeight
                }));
                return true;
            }
            if (updates.action === 'end_period') {
                const result = await api.endPeriod(viewingClient.id, updates.periodId);
                if (requireAuth(result)) return AUTH_ERROR;
                const endDate = new Date().toISOString();
                setCurrentData(prev => ({
                    ...prev,
                    periods: (prev.periods || []).map(p => p.id === updates.periodId ? { ...p, isActive: false, endDate } : p),
                    currentPeriodId: prev.currentPeriodId === updates.periodId ? null : prev.currentPeriodId
                }));
                return true;
            }
            if (updates.action === 'update_period') {
                const { periodId, ...periodUpdates } = updates;
                const result = await api.updatePeriod(viewingClient.id, periodId, periodUpdates);
                if (requireAuth(result)) return AUTH_ERROR;
                setCurrentData(prev => ({
                    ...prev,
                    periods: (prev.periods || []).map(period => period.id !== periodId ? period : {
                        ...period,
                        ...(periodUpdates.name !== undefined ? { name: periodUpdates.name.trim() } : {}),
                        ...(periodUpdates.startDate !== undefined ? { startDate: periodUpdates.startDate || null } : {}),
                        ...(periodUpdates.endDate !== undefined ? { endDate: periodUpdates.endDate || null } : {}),
                        ...(periodUpdates.startingWeight !== undefined ? { startingWeight: parseFloat(periodUpdates.startingWeight) } : {}),
                        ...(periodUpdates.goalWeight !== undefined ? { goalWeight: periodUpdates.goalWeight ? parseFloat(periodUpdates.goalWeight) : null } : {}),
                        ...(periodUpdates.notes !== undefined ? { notes: periodUpdates.notes } : {})
                    }),
                    startingWeight: prev.currentPeriodId === periodId && periodUpdates.startingWeight !== undefined
                        ? parseFloat(periodUpdates.startingWeight)
                        : prev.startingWeight
                }));
                return true;
            }
            if (updates.action === 'delete_period') {
                const result = await api.deletePeriod(viewingClient.id, updates.periodId);
                if (requireAuth(result)) return AUTH_ERROR;
                setCurrentData(prev => ({
                    ...prev,
                    periods: (prev.periods || []).filter(p => p.id !== updates.periodId),
                    currentPeriodId: prev.currentPeriodId === updates.periodId ? null : prev.currentPeriodId,
                    startingWeight: prev.currentPeriodId === updates.periodId ? null : prev.startingWeight,
                    checkins: (prev.checkins || []).map(c => c.periodId === updates.periodId ? { ...c, periodId: null } : c)
                }));
                return true;
            }
            if (updates.action === 'pause' || updates.action === 'resume') {
                const isPause = updates.action === 'pause';
                const result = await api.saveUserData(viewingClient.id, updates);
                if (requireAuth(result)) return AUTH_ERROR;
                setCurrentData(prev => ({
                    ...prev,
                    isPaused: result.data?.isPaused ?? isPause,
                    pausedAt: isPause ? (result.data?.pausedAt || new Date().toISOString()) : (result.data?.pausedAt ?? null),
                    ...(isPause ? {} : { startDate: result.data?.startDate ?? prev.startDate })
                }));
                toast(isPause ? 'Planen er pauset' : 'Planen er gjenopptatt');
                return true;
            }

            // Standard oppdateringer - optimistisk UI med rollback
            setCurrentData(prev => {
                previousData = prev;
                return {
                    ...prev,
                    ...updates,
                    ...(updates.stepGoal !== undefined ? { stepGoalSet: true } : {}),
                    ...(updates.startDate !== undefined ? { isPaused: false, pausedAt: null } : {})
                };
            });
            const result = await api.saveUserData(viewingClient.id, updates);
            if (requireAuth(result)) return AUTH_ERROR;
            toast('Lagret');
            return true;
        } catch (e) {
            if (previousData) setCurrentData(previousData);
            const message = e?.message || 'Kunne ikke lagre. Endringene ble tilbakestilt. Prøv igjen.';
            toast(message, 'error');
            return { error: message };
        } finally {
            lockRef.current = false;
        }
    }, [viewingClient, toast]);

    const handleSaveDietPlan = useCallback((val) => handleUpdateData('dietPlan', val), [handleUpdateData]);
    const handleSaveWorkoutPlan = useCallback(async (val) => {
        const result = await handleUpdateData('workoutPlan', val);
        if (result !== true) throw new Error(result?.error || 'Kunne ikke lagre treningsplanen');
    }, [handleUpdateData]);

    const mutateCheckinsOptimistically = useCallback(async (optimisticUpdate, request, errorFallback, onSuccess) => {
        if (!viewingClient) return;
        let previousCheckins;
        setCurrentData(prev => {
            previousCheckins = prev.checkins;
            return { ...prev, checkins: optimisticUpdate(prev.checkins) };
        });
        try {
            const result = await request(viewingClient.id);
            if (result.authError) {
                setShowReauthPrompt(true);
                setCurrentData(prev => ({ ...prev, checkins: previousCheckins }));
                return;
            }
            onSuccess?.(result);
        } catch (e) {
            toast(e.message || errorFallback, 'error');
            setCurrentData(prev => ({ ...prev, checkins: previousCheckins }));
        }
    }, [viewingClient, toast]);

    const handleUpdateCheckin = useCallback((checkinId, updates) => mutateCheckinsOptimistically(
        (list) => list.map(c => c.id === checkinId ? { ...c, ...updates } : c),
        (userId) => api.updateCheckin(userId, checkinId, updates),
        'Kunne ikke oppdatere ukesrapporten',
        (result) => {
            const saved = result.data?.checkin;
            if (saved) setCurrentData(prev => ({ ...prev, checkins: prev.checkins.map(c => c.id === checkinId ? saved : c) }));
            toast('Ukesrapport oppdatert');
        }
    ), [mutateCheckinsOptimistically, toast]);

    const handleDeleteCheckin = useCallback((checkinId) => mutateCheckinsOptimistically(
        (list) => list.filter(c => c.id !== checkinId),
        (userId) => api.deleteCheckin(userId, checkinId),
        'Kunne ikke slette ukesrapporten'
    ), [mutateCheckinsOptimistically]);

    useEffect(() => {
        viewingClientRef.current = viewingClient;
    }, [viewingClient]);

    const handleClearClient = useCallback(() => {
        selectClientRef.current += 1;
        setIsClientLoading(false);
        setShowWeightHistory(false);
        pendingPushClientRef.current = null;
        setIsClientPreview(false);
        setViewingClient(null);
        setActiveTab('dashboard');
    }, []);

    const handleSelectClient = useCallback(async (client, options = {}) => {
        // fresh: cachen er kjent utdatert (åpnet fra push) – vis skjelett til ferske data kommer.
        const { preserveView = false, fresh = false } = options;
        const requestId = ++selectClientRef.current;
        const pendingPush = pendingPushClientRef.current;
        if (pendingPush && String(pendingPush.id) !== String(client.id)) {
            pendingPushClientRef.current = null;
        }
        const previousData = currentDataRef.current;
        const cachedData = cache.get(`user-data-${client.id}`, { allowStale: true });
        const restoreCachedOnFailure = () => {
            const staleData = cache.get(`user-data-${client.id}`, { allowStale: true });
            if (isPlainObject(staleData)) {
                setCurrentData(mergeUserData(INITIAL_DATA_STATE, staleData));
                return true;
            }
            return false;
        };
        setIsClientPreview(false);
        setViewingClient(client);
        if (isPlainObject(cachedData) && !fresh) {
            setCurrentData(mergeUserData(INITIAL_DATA_STATE, cachedData));
            setIsClientLoading(false);
        } else {
            setIsClientLoading(true);
        }
        if (!preserveView) {
            setShowWeightHistory(false);
            setActiveTab('dashboard');
        }

        // Ved fresh er cachen ikke vist ennå: bruk cache for denne utøveren, ellers tom state
        // (aldri forrige utøvers data). Ikke-fresh beholder tidligere oppførsel.
        const fallbackOnFailure = () => {
            if (fresh) {
                if (!restoreCachedOnFailure()) setCurrentData(INITIAL_DATA_STATE);
            } else if (!isPlainObject(cache.get(`user-data-${client.id}`, { allowStale: true }))) {
                setCurrentData(previousData);
            }
        };

        let readBound = null;
        try {
            const result = await api.getUserData(client.id, false);
            if (requestId !== selectClientRef.current) return; // Avbrutt av nyere klikk
            if (result.authError) {
                setShowReauthPrompt(true);
                if (fresh) fallbackOnFailure(); else setCurrentData(previousData);
                setIsClientLoading(false);
                return;
            }
            if (result.data) {
                setCurrentData(mergeUserData(INITIAL_DATA_STATE, result.data));
                readBound = getReadBound(result);
            } else if (fresh || result.networkError) {
                fallbackOnFailure();
            }
        } catch (e) {
            if (requestId !== selectClientRef.current) return;
            console.error('Kunne ikke hente klientdata:', e);
            fallbackOnFailure();
        }

        setIsClientLoading(false);

        // Marker bare som lest det coach faktisk har fått se: ikke ved feil, cache eller uten rapporter.
        const previousUnread = Number(client.unreadCheckins) || 0;
        if (previousUnread <= 0 || !readBound) return;

        setAllUsers(prev => prev.map(u =>
            u.id === client.id ? { ...u, unreadCheckins: 0 } : u
        ));
        // Hold poll-snapshot i sync, ellers mistes varsel hvis N nye rapporter kommer før neste poll.
        coachUnreadSnapshotRef.current.set(client.id, 0);
        readDeliveredHintsRef.current = null;
        removeDeliveredNotificationsForClient(client.id);

        const restoreUnread = () => {
            setAllUsers(prev => prev.map(u => u.id === client.id ? { ...u, unreadCheckins: previousUnread } : u));
            coachUnreadSnapshotRef.current.set(client.id, previousUnread);
        };

        api.markCheckinsRead(client.id, readBound.upToId).then(result => {
            if (result.authError) {
                setShowReauthPrompt(true);
                restoreUnread();
                return;
            }

            const syncedTotal = Number(result.data?.unreadTotal);
            if (Number.isFinite(syncedTotal)) {
                setAppBadgeCount(syncedTotal);
            }
        }).catch(e => {
            console.error('Kunne ikke markere innsjekk som lest:', e);
            restoreUnread();
        });
    }, []);

    useEffect(() => {
        handleSelectClientRef.current = handleSelectClient;
    }, [handleSelectClient]);

    // Åpner utøveren et push-varsel gjelder. Felles for iOS-trykk, web-varsel (service worker) og dyplenke.
    const openClientFromHint = useCallback((hint) => {
        if (!handleSelectClientRef.current) return;
        // Push-trykk vinner over gjenoppretting av lagret visning.
        hasRestoredUiStateRef.current = true;
        restoreScrollYRef.current = null;

        const client = allUsersRef.current.find((user) => String(user.id) === String(hint.clientId));
        if (client) {
            pendingPushClientRef.current = null;
        } else if (hint.clientName) {
            // Ukjent i cachen: åpne med navn nå, listen fyller inn resten og validerer.
            pendingPushClientRef.current = { id: hint.clientId, name: hint.clientName, at: Date.now() };
            refreshUsersRef.current?.(false);
        } else {
            // Uten navn venter vi på listen før klienten åpnes.
            pendingPushClientRef.current = { id: hint.clientId, name: '', at: Date.now() };
            refreshUsersRef.current?.(false);
            return;
        }
        // Sørg for at mark-as-read kjører selv om poll ikke har oppdatert unread ennå.
        // Gjelder også placeholder, slik at rapporten markeres som lest på serveren.
        const base = client || { id: hint.clientId, name: hint.clientName, role: 'athlete' };
        handleSelectClientRef.current(
            { ...base, unreadCheckins: Math.max(1, Number(base.unreadCheckins) || 0) },
            { fresh: true }
        );
    }, []);

    const openTabFromPush = useCallback((tab) => {
        if (!isValidTab(tab)) return;
        // Push-trykk vinner over gjenoppretting av lagret visning.
        hasRestoredUiStateRef.current = true;
        restoreScrollYRef.current = null;
        setSwipeDirection('none');
        setShowWeightHistory(false);
        setActiveTab(tab);
        void refreshAthleteDataRef.current?.();
    }, []);

    const isCoachRef = useRef(false);
    isCoachRef.current = currentUser?.role === 'coach';
    const isAthleteRef = useRef(false);
    isAthleteRef.current = currentUser?.role === 'athlete';
    const isLoggedInRef = useRef(false);
    isLoggedInRef.current = Boolean(currentUser);

    // Lytter uansett innloggingsstatus: trykk mens innloggingsskjermen vises lagres til innlogging.
    useEffect(() => {
        if (isNativeApp() || !('serviceWorker' in navigator)) return undefined;

        const onMessage = (event) => {
            if (event.data?.type === 'jnm-open-client') {
                const hint = extractPushHint({ data: event.data });
                if (!hint) return;
                if (isCoachRef.current) {
                    openClientFromHint(hint);
                } else {
                    try { sessionStorage.setItem(PENDING_PUSH_HINT_KEY, JSON.stringify(hint)); } catch (e) {}
                }
                return;
            }
            if (event.data?.type === 'jnm-open-tab') {
                const tab = event.data.tab;
                if (!isValidTab(tab)) return;
                if (isAthleteRef.current) {
                    openTabFromPush(tab);
                } else if (!isLoggedInRef.current) {
                    try { sessionStorage.setItem(PENDING_PUSH_TAB_KEY, tab); } catch (e) {}
                }
            }
        };
        navigator.serviceWorker.addEventListener('message', onMessage);
        return () => navigator.serviceWorker.removeEventListener('message', onMessage);
    }, [openClientFromHint, openTabFromPush]);

    useEffect(() => {
        if (isNativeApp() || currentUser?.role !== 'coach') return;

        let stored = null;
        try {
            stored = JSON.parse(sessionStorage.getItem(PENDING_PUSH_HINT_KEY) || 'null');
            sessionStorage.removeItem(PENDING_PUSH_HINT_KEY);
        } catch (e) {}
        const storedHint = stored && extractPushHint({ data: stored });
        if (storedHint) openClientFromHint(storedHint);

        // Kaldstart fra varsel: service workeren åpner /app/?client=<id>&name=<navn>.
        const params = new URLSearchParams(window.location.search);
        if (params.has('client')) {
            const hint = extractPushHint({ data: { clientId: params.get('client'), clientName: params.get('name') || '' } });
            params.delete('client');
            params.delete('name');
            const query = params.toString();
            window.history.replaceState(window.history.state, '', `${window.location.pathname}${query ? `?${query}` : ''}${window.location.hash}`);
            if (hint) openClientFromHint(hint);
        }
    }, [currentUser?.role, openClientFromHint]);

    useEffect(() => {
        if (currentUser?.role !== 'athlete') return;

        let storedTab = null;
        try {
            storedTab = sessionStorage.getItem(PENDING_PUSH_TAB_KEY);
            sessionStorage.removeItem(PENDING_PUSH_TAB_KEY);
        } catch (e) {}
        if (isValidTab(storedTab)) openTabFromPush(storedTab);

        const params = new URLSearchParams(window.location.search);
        if (params.has('tab')) {
            const tab = params.get('tab');
            params.delete('tab');
            const query = params.toString();
            window.history.replaceState(window.history.state, '', `${window.location.pathname}${query ? `?${query}` : ''}${window.location.hash}`);
            if (isValidTab(tab)) openTabFromPush(tab);
        }
    }, [currentUser?.role, openTabFromPush]);

    useEffect(() => {
        if (!isNativeApp() || !currentUser) return undefined;
        if (currentUser.role !== 'coach' && currentUser.role !== 'athlete') return undefined;
        if (currentUser.role === 'athlete' && currentUser.is_archived) return undefined;

        const isCoachUser = currentUser.role === 'coach';
        let removeListeners = () => {};
        let cancelled = false;

        registerNativePushListeners({
            onRegistration: async (deviceToken) => {
                if (cancelled) return;
                if (isCoachUser) {
                    void readDeliveredHintsRef.current?.();
                } else if (pushOptedOutRef.current) {
                    return;
                }
                try {
                    await saveNativePushToken(deviceToken);
                } catch (error) {
                    console.error('[Push] Kunne ikke lagre iOS-token:', error);
                }
            },
            onRegistrationError: (error) => {
                console.error('[Push] iOS-registrering feilet:', error);
            },
            onNotificationReceived: (notification) => {
                if (isCoachUser) {
                    const title = notification?.title || 'Ny ukesrapport';
                    const body = notification?.body || '';
                    toast(body ? `${title}. ${body}` : title, 'info');
                    const unreadTotal = Number(notification?.data?.unreadTotal);
                    if (Number.isFinite(unreadTotal)) {
                        setAppBadgeCount(unreadTotal);
                    }
                    // Marker utøveren med en gang og hent ferske data uten alert (push-toasten over dekker det).
                    const hint = extractPushHint(notification);
                    if (hint) applyPushHints([hint]);
                    refreshUsersRef.current?.(false);
                    return;
                }

                toast(notification?.title || 'Planen din er oppdatert', 'info');
                void refreshAthleteDataRef.current?.();
            },
            onNotificationAction: (action) => {
                if (isCoachUser) {
                    const hint = extractPushHint(action?.notification);
                    if (hint) openClientFromHint(hint);
                    return;
                }

                const data = action?.notification?.data;
                let tab = data?.tab;
                if (!isValidTab(tab) && typeof data?.url === 'string') {
                    try {
                        tab = new URL(data.url, window.location.origin).searchParams.get('tab');
                    } catch {}
                }
                if (isValidTab(tab)) openTabFromPush(tab);
            }
        }).then(async (cleanup) => {
            if (cancelled) {
                cleanup();
                return;
            }
            removeListeners = cleanup;
            const shouldAutoRegister = notificationPermission === 'granted' && (isCoachUser || !pushOptedOut);
            if (shouldAutoRegister) {
                const pendingCleanup = await pushLifecycleRef.current.flushPendingCleanup();
                if (cancelled) return;
                if (pendingCleanup.authError) {
                    setShowReauthPrompt(true);
                    return;
                }
                if (!pendingCleanup.ready) {
                    if (pendingCleanup.pendingInFlight) {
                        deferredPushRegistrationRef.current = true;
                    }
                    return;
                }
                deferredPushRegistrationRef.current = false;
                registerNativePush().catch(error => console.error('[Push] Kunne ikke registrere iOS-varsler:', error));
            }
        });

        return () => {
            cancelled = true;
            removeListeners();
        };
    }, [currentUser?.role, currentUser?.id, currentUser?.is_archived, notificationPermission, pushOptedOut, saveNativePushToken, toast, applyPushHints, openClientFromHint, openTabFromPush]);

    useEffect(() => {
        if (!currentUser || hasRestoredUiStateRef.current) return;

        const savedState = readUiState();
        if (!savedState || savedState.userId !== currentUser.id) {
            hasRestoredUiStateRef.current = true;
            return;
        }

        if (!isUiStateFresh(savedState)) {
            clearUiState();
            restoreScrollYRef.current = null;
            setActiveTab('dashboard');
            setShowWeightHistory(false);
            hasRestoredUiStateRef.current = true;
            return;
        }

        const savedTab = TAB_ORDER.includes(savedState.activeTab) ? savedState.activeTab : 'dashboard';
        setActiveTab(savedTab);
        setShowWeightHistory(Boolean(savedState.showWeightHistory));
        restoreScrollYRef.current = Number.isFinite(savedState.scrollY) ? savedState.scrollY : 0;

        if (currentUser.role !== 'coach') {
            hasRestoredUiStateRef.current = true;
            return;
        }

        if (!savedState.viewingClientId) {
            hasRestoredUiStateRef.current = true;
            return;
        }

        const savedClient = allUsers.find(user => user.id === savedState.viewingClientId);
        if (savedClient) {
            hasRestoredUiStateRef.current = true;
            handleSelectClient(savedClient, { preserveView: true });
            return;
        }

        if (!isUsersLoading) {
            hasRestoredUiStateRef.current = true;
        }
    }, [currentUser, allUsers, isUsersLoading, handleSelectClient]);

    useEffect(() => {
        if (!currentUser) {
            latestUiStateRef.current = null;
            return;
        }
        if (!hasRestoredUiStateRef.current || restoreScrollYRef.current !== null) return;

        latestUiStateRef.current = {
            userId: currentUser.id,
            activeTab,
            showWeightHistory,
            viewingClientId: currentUser.role === 'coach' ? viewingClient?.id || null : null
        };

        saveUiState(latestUiStateRef.current);
    }, [currentUser, activeTab, showWeightHistory, viewingClient?.id]);

    useEffect(() => {
        if (!currentUser || !hasRestoredUiStateRef.current || typeof window === 'undefined') return;

        // localStorage.setItem er synkron og blokkerer main thread. Skriv derfor maks
        // én gang per SCROLL_PERSIST_MS mens brukeren scroller, og flush når siden skjules.
        const SCROLL_PERSIST_MS = 400;
        let timeoutId = null;

        const persistCurrentPosition = () => {
            if (timeoutId) {
                window.clearTimeout(timeoutId);
                timeoutId = null;
            }
            if (!latestUiStateRef.current) return;
            saveUiState(latestUiStateRef.current);
        };

        const handleScroll = () => {
            if (timeoutId) return;
            timeoutId = window.setTimeout(() => {
                timeoutId = null;
                if (latestUiStateRef.current) saveUiState(latestUiStateRef.current);
            }, SCROLL_PERSIST_MS);
        };

        const handleVisibilityFlush = () => {
            if (document.visibilityState === 'hidden') persistCurrentPosition();
        };

        window.addEventListener('scroll', handleScroll, { passive: true });
        window.addEventListener('pagehide', persistCurrentPosition);
        document.addEventListener('visibilitychange', handleVisibilityFlush);

        return () => {
            if (timeoutId) window.clearTimeout(timeoutId);
            window.removeEventListener('scroll', handleScroll);
            window.removeEventListener('pagehide', persistCurrentPosition);
            document.removeEventListener('visibilitychange', handleVisibilityFlush);
        };
    }, [currentUser]);

    useEffect(() => {
        if (restoreScrollYRef.current === null || isClientLoading) return;

        const scrollY = restoreScrollYRef.current;
        restoreScrollYRef.current = null;

        let timeoutId = null;
        const restore = () => window.scrollTo({ top: scrollY, behavior: 'auto' });
        const firstFrame = window.requestAnimationFrame(() => {
            restore();
            timeoutId = window.setTimeout(restore, 250);
        });

        return () => {
            window.cancelAnimationFrame(firstFrame);
            if (timeoutId) window.clearTimeout(timeoutId);
        };
    }, [currentUser, activeTab, viewingClient?.id, showWeightHistory, isClientLoading, currentData]);

    const runUserAction = useCallback(async (task, { applyList = false, successMessage, successType, errorFallback }) => {
        try {
            if (applyList) usersFetchGenerationRef.current += 1;
            const result = await task();
            if (result.authError) {
                setShowReauthPrompt(true);
                return;
            }
            if (applyList && result.data) applyUsersList(result.data);
            if (successMessage) toast(successMessage, successType);
        } catch (e) {
            toast(e.message || errorFallback, 'error');
        }
    }, [toast, applyUsersList]);

    const handleAddClient = useCallback((u) => runUserAction(
        () => api.createUser({ ...u, role: 'athlete' }),
        { applyList: true, errorFallback: 'Kunne ikke opprette utøveren' }
    ), [runUserAction]);

    const handleDeleteClient = useCallback((id) => runUserAction(
        () => api.deleteUser(id),
        { applyList: true, successMessage: 'Utøver slettet', errorFallback: 'Kunne ikke slette utøveren' }
    ), [runUserAction]);

    const handleResetPassword = useCallback((id, newPassword) => runUserAction(
        () => api.resetPassword(id, newPassword),
        { successMessage: 'Passord tilbakestilt', successType: 'success', errorFallback: 'Kunne ikke tilbakestille passordet' }
    ), [runUserAction]);

    const handleArchiveClient = useCallback(async (id, archive) => {
        const previousUsers = allUsersRef.current;
        const sameId = (user) => String(user?.id) === String(id);
        const optimisticUsers = previousUsers.map(user => (
            sameId(user) ? { ...user, is_archived: archive } : user
        ));

        // Oppdater listen med én gang, og avvis samtidige poll-svar som fortsatt
        // har gammel arkivstatus.
        usersFetchGenerationRef.current += 1;
        applyUsersList(optimisticUsers);

        try {
            const result = await api.archiveUser(id, archive);
            if (result.authError) {
                applyUsersList(previousUsers);
                setShowReauthPrompt(true);
                return;
            }

            if (Array.isArray(result.data)) {
                applyUsersList(result.data);
            } else if (result.data && typeof result.data === 'object' && result.data.id != null) {
                const confirmed = Boolean(result.data.is_archived);
                applyUsersList(
                    allUsersRef.current.map(user => (
                        String(user?.id) === String(result.data.id)
                            ? { ...user, is_archived: confirmed }
                            : user
                    ))
                );
            }

            toast(archive ? 'Utøver arkivert' : 'Utøver gjenopprettet');
        } catch (e) {
            applyUsersList(previousUsers);
            toast(e.message || (archive ? 'Kunne ikke arkivere utøveren' : 'Kunne ikke gjenopprette utøveren'), 'error');
        }
    }, [toast, applyUsersList]);

    const handleAddGalleryImage = useCallback(async (imageUrl, label, date, weight) => {
        if (!viewingClient) return;
        const tempId = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
            ? `temp_${crypto.randomUUID()}`
            : `temp_${Date.now()}_${Math.random().toString(36).slice(2)}`;
        const normalizedLabel = typeof label === 'string' ? label.trim().slice(0, 200) : '';
        const optimisticImage = {
            id: tempId,
            url: imageUrl,
            label: normalizedLabel,
            date: date || todayLocalISODate(),
            weight: weight ? parseFloat(weight) : null,
            timestamp: Date.now()
        };
        setCurrentData(prev => ({
            ...prev,
            galleryImages: [...(prev.galleryImages || []), optimisticImage]
        }));
        try {
            const result = await api.addGalleryImage(viewingClient.id, imageUrl, normalizedLabel, date, weight);
            if (result.authError) {
                setShowReauthPrompt(true);
                setCurrentData(prev => ({
                    ...prev,
                    galleryImages: (prev.galleryImages || []).filter(img => img.id !== tempId)
                }));
                throw new Error('Innloggingen feilet. Logg inn på nytt.');
            }

            const persistedId = result.data?.imageId;
            if (!persistedId) throw new Error('Serveren returnerte ikke bilde-ID');
            setCurrentData(prev => ({
                ...prev,
                galleryImages: (prev.galleryImages || []).map(img => (
                    img.id === tempId ? { ...img, id: persistedId } : img
                ))
            }));
        } catch (e) {
            setCurrentData(prev => ({
                ...prev,
                galleryImages: (prev.galleryImages || []).filter(img => img.id !== tempId)
            }));
            throw e;
        }
    }, [viewingClient]);

    const handleDeleteGalleryImage = useCallback(async (imageId) => {
        if (!viewingClient) return;
        if (String(imageId).startsWith('temp_')) {
            throw new Error('Bildet lagres fortsatt');
        }

        const result = await api.deleteGalleryImage(viewingClient.id, imageId);
        if (result.authError) {
            setShowReauthPrompt(true);
            return;
        }

        setCurrentData(prev => ({
            ...prev,
            galleryImages: (prev.galleryImages || []).filter(img => img.id !== imageId)
        }));
        toast('Bildet er slettet');
    }, [viewingClient, toast]);

    const handleOpenWeightHistory = useCallback(() => setShowWeightHistory(true), []);
    const handleCloseWeightHistory = useCallback(() => setShowWeightHistory(false), []);

    const handleTabChange = useCallback((tab) => {
        setSwipeDirection('none');
        setActiveTab(tab);
        setShowWeightHistory(false);
    }, []);
    const handleOpenCheckin = useCallback(() => {
        haptic('tap');
        handleTabChange('checkin');
    }, [handleTabChange]);

    // Swipe og pull-to-refresh hooks MÅ være før alle returns
    const currentTabIndex = TAB_ORDER.indexOf(activeTab);

    const stepTab = useCallback((delta, direction) => {
        const nextIndex = currentTabIndex + delta;
        if (nextIndex < 0 || nextIndex >= TAB_ORDER.length || showWeightHistory) return false;
        haptic('tap');
        setSwipeDirection(direction);
        setSwipeEdge(null);
        setActiveTab(TAB_ORDER[nextIndex]);
        window.scrollTo({ top: 0, behavior: 'auto' });
        return true;
    }, [currentTabIndex, showWeightHistory]);

    const handleSwipeLeft = useCallback(() => stepTab(1, 'left'), [stepTab]);

    const goHistoryDashboard = useCallback(() => setActiveTab('dashboard'), []);

    /** Back action for edge-swipe and Duo rail pill. */
    const getBackAction = useCallback(() => {
        if (registeredRailBack?.onBack) return registeredRailBack.onBack;
        if (showWeightHistory) return handleCloseWeightHistory;
        if (currentUser?.role === 'coach' && viewingClient && !isClientPreview) return handleClearClient;
        if (activeTab === 'history') return goHistoryDashboard;
        return null;
    }, [
        registeredRailBack,
        showWeightHistory,
        handleCloseWeightHistory,
        currentUser?.role,
        viewingClient,
        isClientPreview,
        handleClearClient,
        activeTab,
        goHistoryDashboard,
    ]);

    const handleSwipeRight = useCallback(() => {
        if (stepTab(-1, 'right')) return true;
        if (currentTabIndex === 0 || showWeightHistory) {
            const back = getBackAction();
            if (typeof back === 'function') {
                haptic('tap');
                back();
                return true;
            }
        }
        return false;
    }, [stepTab, currentTabIndex, showWeightHistory, getBackAction]);

    const handleEdgeSwipe = useCallback((direction) => {
        if (swipeEdgeTimeoutRef.current) {
            window.clearTimeout(swipeEdgeTimeoutRef.current);
        }
        setSwipeEdge(direction);
        swipeEdgeTimeoutRef.current = window.setTimeout(() => {
            setSwipeEdge(null);
            swipeEdgeTimeoutRef.current = null;
        }, 240);
    }, []);

    useEffect(() => () => {
        if (swipeEdgeTimeoutRef.current) {
            window.clearTimeout(swipeEdgeTimeoutRef.current);
        }
    }, []);

    // Swipe stays on phone + Duo rail (closed/unfolded). Off for desktop left-sidebar.
    // Rail sits on the right edge and does not collide with edge-swipe from the left;
    // .app-rail-inner also stopPropagates + data-swipe-ignore.
    const swipeHandlers = useSwipe(handleSwipeLeft, handleSwipeRight, {
        threshold: 64,
        velocityThreshold: 0.35,
        onEdgeSwipe: handleEdgeSwipe,
        enabled: !isWide && !isClientLoading && (TAB_ORDER.includes(activeTab) || showWeightHistory)
    });

    const handleRefresh = useCallback(async () => {
        if (viewingClient) {
            const result = await api.getUserData(viewingClient.id, false);
            if (result.authError) {
                setShowReauthPrompt(true);
            } else if (result.data) {
                if (currentUser?.role === 'athlete') {
                    applyAthleteData(result.data);
                } else {
                    setCurrentData(prev => mergeUserData(prev, result.data));
                }
            }
        }
    }, [viewingClient, currentUser?.role, applyAthleteData]);

    if (!currentUser) return <LoginScreen onLogin={handleLogin} />;

    const isCoach = currentUser.role === 'coach' && !isClientPreview;
    const displayUser = isClientPreview ? viewingClient : currentUser;
    // Arkiv-veggen er kun for innloggede utøvere — coach (inkl. forhåndsvisning) skal se vanlig UI.
    const isArchived = Boolean(displayUser?.is_archived) && currentUser.role !== 'coach';
    const toggleClientPreview = () => {
        setIsClientPreview(value => !value);
        setShowWeightHistory(false);
        setActiveTab('dashboard');
        setSwipeDirection('none');
        window.scrollTo({ top: 0, behavior: 'auto' });
    };

    // Arkivert bruker - begrenset tilgang
    if (isArchived) {
        return (
            <div className="app-frame">
                <div className="app-stage">
                {showReauthPrompt && <ReauthPrompt onReauth={handleReauth} />}
                <Header user={displayUser} onLogout={handleLogout} isOffline={!isOnline} isClientPreview={isClientPreview} onToggleClientPreview={toggleClientPreview} />
                <main className="app-content">
                    <div className="flex flex-col items-center justify-center min-h-[70vh] text-center px-6 animate-fade-in">
                        <div className="w-20 h-20 bg-surface-100 rounded-xl flex items-center justify-center text-ink-muted mb-6">
                            <Pause size={40} />
                        </div>
                        <PageTitle className="mb-3">Kontoen er pauset</PageTitle>
                        <p className="text-ink-muted leading-relaxed mb-8">
                            Coachen har satt kontoen din på pause.
                            Du kan se historikken, men ikke sende nye ukesrapporter.
                        </p>

                        <div className="w-full space-y-3">
                            <Button
                                variant="secondary"
                                size="lg"
                                className="w-full"
                                onClick={() => setActiveTab('history')}
                            >
                                <Eye size={18} /> Se historikk
                            </Button>
                            <Button
                                variant="ghost"
                                size="lg"
                                className="w-full"
                                onClick={handleLogout}
                            >
                                <SignOut size={18} /> Logg ut
                            </Button>
                        </div>
                    </div>

                    {activeTab === 'history' && (
                        <div className="fixed inset-0 bg-surface-50 z-50 overflow-auto">
                            <div className="sticky top-0 z-10 border-b border-surface-200 bg-surface-50/95 backdrop-blur-md">
                                <div className="app-header-top-inset" aria-hidden="true" />
                                <div className="header-inner flex items-center gap-3 py-3 duo:py-3.5 duo-lg:py-4">
                                    <IconButton onClick={() => setActiveTab('dashboard')} aria-label="Tilbake til oversikten" className="-ml-2">
                                        <CaretLeft size={22} />
                                    </IconButton>
                                    <PageTitle>Historikk</PageTitle>
                                </div>
                            </div>
                            <div className="p-4 pb-8">
                                <ViewErrorBoundary resetKey="archived-history"><Suspense fallback={<ViewSkeleton />}>
                                    <CheckInView
                                        checkins={currentData.checkins || []}
                                        onNewCheckin={() => {}}
                                        onDelete={() => {}}
                                        isReadOnly={true}
                                        stepGoal={currentData.stepGoal}
                                        hideForm={true}
                                    />
                                </Suspense></ViewErrorBoundary>
                            </div>
                        </div>
                    )}
                </main>
                </div>
            </div>
        );
    }

    if (isCoach && !viewingClient) {
        return (
            <div className="app-frame">
                <div className="app-stage app-stage-wide">
                {showReauthPrompt && <ReauthPrompt onReauth={handleReauth} />}
                <Header
                    user={displayUser}
                    onLogout={handleLogout}
                    isOffline={!isOnline}
                    isClientPreview={isClientPreview}
                    onToggleClientPreview={toggleClientPreview}
                    coachHome
                    onNewAthlete={requestNewAthlete}
                    notificationPermission={notificationPermission}
                    onEnableNotifications={requestPushNotifications}
                />
                <main className="app-content app-content-wide">
                    <ViewErrorBoundary><Suspense fallback={<ViewSkeleton />}>
                        <CoachDashboard
                            allUsers={allUsers}
                            isLoading={isUsersLoading}
                            initialListState={clientListState}
                            onSaveListState={setClientListState}
                            newAthleteRequest={newAthleteRequest}
                            onSelectClient={handleSelectClient}
                            onAddClient={handleAddClient}
                            onDeleteClient={handleDeleteClient}
                            onArchiveClient={handleArchiveClient}
                            onResetPassword={handleResetPassword}
                        />
                    </Suspense></ViewErrorBoundary>
                </main>
                </div>
            </div>
        );
    }

    const contentWide = activeTab === 'gallery';
    const isPushEnabled = notificationPermission === 'granted' && !pushOptedOut;
    const canEnableAthleteNotifications = !isPushEnabled && notificationPermission !== 'denied' && notificationPermission !== 'unsupported';
    const athleteEnableNotifications = isClientPreview ? undefined : requestPushNotifications;

    // Keep the rail arrow for nested views. The header always links to the client list.
    const backAction = getBackAction();
    const railBackHandler = isRail && backAction !== handleClearClient && typeof backAction === 'function' ? backAction : null;

    return (
        <RefreshFrame
            onRefresh={handleRefresh}
            enabled={!isWide && !isClientLoading && !!viewingClient}
            swipeHandlers={swipeHandlers}
        >
            <Navigation
                activeTab={activeTab}
                setActiveTab={handleTabChange}
                shell={shell}
                onBack={railBackHandler}
                onHome={currentUser.role === 'coach' ? handleClearClient : undefined}
            />
            <div className={`app-stage ${contentWide ? 'app-stage-wide' : ''}`} data-testid="app-stage">
            {showReauthPrompt && <ReauthPrompt onReauth={handleReauth} />}
            <Header
                user={displayUser}
                isClientPreview={isClientPreview}
                onToggleClientPreview={toggleClientPreview}
                previewDisabled={isClientLoading}
                viewingClient={isCoach ? viewingClient : null}
                onLogout={handleLogout}
                onClearClient={handleClearClient}
                hideLogo={isWide}
                isOffline={!isOnline}
                notificationPermission={notificationPermission}
                isPushEnabled={isPushEnabled}
                pushBusy={pushBusy}
                onEnableNotifications={requestPushNotifications}
                onToggleNotifications={handleToggleAthleteNotifications}
            />
            <main className={`app-content ${contentWide ? 'app-content-wide' : ''}`}>
                {isClientLoading ? (
                    <div className="space-y-4 pt-4">
                        <Skeleton className="h-40 w-full" />
                        <div className="grid grid-cols-2 gap-4">
                            <Skeleton className="h-32 w-full" />
                            <Skeleton className="h-32 w-full" />
                        </div>
                    </div>
                ) : (
                    <ViewErrorBoundary resetKey={`${activeTab}-${showWeightHistory ? 'weight' : 'main'}-${viewingClient?.id || 'self'}`}>
                        <Suspense fallback={<ViewSkeleton tab={activeTab} />}>
                        <div
                            key={`${activeTab}-${isClientPreview ? 'preview' : 'coach'}`}
                            className={`${swipeDirection !== 'none' ? `view-enter view-enter-${swipeDirection}` : ''} ${swipeEdge ? `view-edge-${swipeEdge}` : ''}`}
                        >
                            {activeTab === 'dashboard' ? (
                                showWeightHistory ? (
                                    <WeightProgressView
                                        checkins={currentData.checkins || []}
                                        periods={currentData.periods || []}
                                        onBack={handleCloseWeightHistory}
                                    />
                                ) : (
                                    <DashboardView
                                        userData={currentData}
                                        isCoach={isCoach}
                                        onUpdateData={handleUpdateData}
                                        onOpenWeightHistory={handleOpenWeightHistory}
                                        onOpenCheckin={handleOpenCheckin}
                                        notificationPermission={notificationPermission}
                                        isPushEnabled={isPushEnabled}
                                        pushBusy={pushBusy}
                                        onEnableNotifications={athleteEnableNotifications}
                                    />
                                )
                            ) :
                            activeTab === 'gallery' ? <GalleryView
                                checkins={currentData.checkins || []}
                                galleryImages={currentData.galleryImages || []}
                                isCoach={isCoach}
                                uploadUserId={viewingClient?.id}
                                onAddGalleryImage={handleAddGalleryImage}
                                onDeleteGalleryImage={handleDeleteGalleryImage}
                                onOpenCheckin={handleOpenCheckin}
                            /> :
                            activeTab === 'diet' ? <NamedPlansSection key="diet" type="diet" content={currentData.dietPlan} onSave={handleSaveDietPlan} isReadOnly={!isCoach || Boolean(viewingClient?.is_archived)} isArchived={Boolean(isCoach && viewingClient?.is_archived)} canEnableNotifications={canEnableAthleteNotifications} pushBusy={pushBusy} onEnableNotifications={athleteEnableNotifications} /> :
                            activeTab === 'workout' ? <NamedPlansSection key="workout" type="workout" content={currentData.workoutPlan} onSave={handleSaveWorkoutPlan} isReadOnly={!isCoach || Boolean(viewingClient?.is_archived)} isArchived={Boolean(isCoach && viewingClient?.is_archived)} canEnableNotifications={canEnableAthleteNotifications} pushBusy={pushBusy} onEnableNotifications={athleteEnableNotifications} /> :
                            <CheckInView canDownloadImages={isCoach} checkins={currentData.checkins || []} onNewCheckin={handleNewCheckin} onDelete={handleDeleteCheckin} onUpdate={handleUpdateCheckin} canEdit={Boolean(viewingClient) && !isClientPreview} isReadOnly={isCoach} isPreview={isClientPreview} canDelete={Boolean(viewingClient) && !isClientPreview} stepGoal={currentData.stepGoal} draftKey={viewingClient?.id || currentUser?.id || 'default'} uploadUserId={viewingClient?.id} startDate={currentData.startDate} totalWeeks={currentData.totalWeeks} />}
                        </div>
                        </Suspense>
                    </ViewErrorBoundary>
                )}
            </main>
            </div>
            <InstallPrompt engaged={!isClientLoading} />
        </RefreshFrame>
    );
};

export default App;
