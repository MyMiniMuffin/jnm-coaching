import { PushNotifications } from '@capacitor/push-notifications';
import { isNativeApp } from './platform.js';
import { extractPushHint } from './pushHints.js';

export const APNS_ENDPOINT_PREFIX = 'apns:';

export const toApnsEndpoint = (deviceToken) => `${APNS_ENDPOINT_PREFIX}${String(deviceToken || '').replace(/\s+/g, '')}`;

export const mapNativePermission = (receive) => {
    if (receive === 'granted') return 'granted';
    if (receive === 'denied') return 'denied';
    if (receive === 'prompt' || receive === 'prompt-with-rationale') return 'default';
    return 'unsupported';
};

export const checkNativeNotificationPermission = async () => {
    if (!isNativeApp()) return 'unsupported';
    try {
        const status = await PushNotifications.checkPermissions();
        return mapNativePermission(status.receive);
    } catch (error) {
        console.error('[Push] Kunne ikke sjekke native tillatelse:', error);
        return 'unsupported';
    }
};

export const requestNativeNotificationPermission = async () => {
    if (!isNativeApp()) return 'unsupported';
    try {
        const status = await PushNotifications.requestPermissions();
        return mapNativePermission(status.receive);
    } catch (error) {
        console.error('[Push] Kunne ikke be om native tillatelse:', error);
        return 'denied';
    }
};

export const registerNativePushListeners = async ({
    onRegistration,
    onRegistrationError,
    onNotificationReceived,
    onNotificationAction
}) => {
    if (!isNativeApp()) return () => {};

    const handles = await Promise.all([
        PushNotifications.addListener('registration', (token) => {
            onRegistration?.(token?.value || '');
        }),
        PushNotifications.addListener('registrationError', (error) => {
            onRegistrationError?.(error);
        }),
        PushNotifications.addListener('pushNotificationReceived', (notification) => {
            onNotificationReceived?.(notification);
        }),
        PushNotifications.addListener('pushNotificationActionPerformed', (action) => {
            onNotificationAction?.(action);
        })
    ]);

    return () => {
        handles.forEach((handle) => {
            try {
                handle.remove();
            } catch (_) {
                // ignore
            }
        });
    };
};

export const registerNativePush = async () => {
    if (!isNativeApp()) {
        throw new Error('Pushvarsler er kun tilgjengelig i iOS-appen.');
    }
    await PushNotifications.register();
};

/** Tøm Notification Center og sett iOS-badge til 0. */
export const clearNativeDeliveredNotifications = async () => {
    if (!isNativeApp()) return;
    try {
        await PushNotifications.removeAllDeliveredNotifications();
    } catch (error) {
        console.warn('[Push] Kunne ikke tømme leverte varsler:', error);
    }
};

const getDeliveredNotifications = async () => {
    if (isNativeApp()) {
        const delivered = await PushNotifications.getDeliveredNotifications();
        return delivered.notifications;
    }
    const registration = await globalThis.navigator?.serviceWorker?.getRegistration();
    return registration?.getNotifications?.() ?? [];
};

export const getDeliveredCoachHints = async () => {
    try {
        const delivered = await getDeliveredNotifications();
        return delivered.map(extractPushHint).filter(Boolean);
    } catch (error) {
        console.warn('[Push] Kunne ikke lese leverte varsler:', error);
        return [];
    }
};

/** Fjern leverte varsler for én utøver (uten å nullstille hele badge-tallet). */
export const removeDeliveredNotificationsForClient = async (clientId) => {
    if (clientId == null) return;
    try {
        const delivered = await getDeliveredNotifications();
        const matching = delivered.filter(
            (notification) => String(notification?.data?.clientId) === String(clientId)
        );
        if (!matching.length) return;
        if (isNativeApp()) {
            await PushNotifications.removeDeliveredNotifications({ notifications: matching });
        } else {
            matching.forEach(notification => notification.close());
        }
    } catch (error) {
        console.warn('[Push] Kunne ikke fjerne varsler for utøver:', error);
    }
};
