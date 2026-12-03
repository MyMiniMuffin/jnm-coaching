const SESSION_KEY = 'jnm_session';
const SESSION_TIMEOUT_MS = 30 * 24 * 60 * 60 * 1000;

export const saveSession = (userData) => {
    try {
        const sessionData = {
            user: {
                id: userData.id,
                username: userData.username,
                name: userData.name,
                role: userData.role,
                is_archived: Boolean(userData.is_archived)
            },
            token: userData.token,
            expiresAt: Date.now() + SESSION_TIMEOUT_MS,
            savedAt: Date.now()
        };
        localStorage.setItem(SESSION_KEY, JSON.stringify(sessionData));
    } catch (e) {
        console.error('[Session] Lagringsfeil:', e);
    }
};

export const getSession = () => {
    try {
        const data = localStorage.getItem(SESSION_KEY);
        if (!data) return null;

        const session = JSON.parse(data);

        if (session.expiresAt && Date.now() > session.expiresAt) {
            localStorage.removeItem(SESSION_KEY);
            return null;
        }

        return session.user || (session.id ? session : null);
    } catch (e) {
        console.error('[Session] Parse-feil:', e);
        return null;
    }
};

export const getToken = () => {
    try {
        const data = localStorage.getItem(SESSION_KEY);
        if (!data) return null;
        const session = JSON.parse(data);
        return session.token || null;
    } catch (e) {
        console.error('[Session] Token-feil:', e);
        return null;
    }
};

export const clearSession = () => {
    localStorage.removeItem(SESSION_KEY);
};

export const hasValidSession = () => getSession() !== null && getToken() !== null;
