const parseValidWeight = (value) => {
    const parsed = Number.parseFloat(value);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
};

const normalizeDateKey = (value) => {
    if (typeof value === 'string') {
        const trimmed = value.trim();
        if (/^\d{4}-\d{2}-\d{2}/.test(trimmed)) return trimmed.slice(0, 10);
    }
    if (value instanceof Date && !Number.isNaN(value.getTime())) {
        return value.toISOString().slice(0, 10);
    }
    return '';
};

const toTimestamp = (value) => {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : 0;
};

const compareCheckins = (a, b) => {
    const dateA = normalizeDateKey(a.date);
    const dateB = normalizeDateKey(b.date);
    if (dateA && dateB && dateA !== dateB) return dateA.localeCompare(dateB);
    return toTimestamp(a.timestamp) - toTimestamp(b.timestamp);
};

export const computeTotalWeightChange = (checkins, activePeriod = null, profileStartingWeight = null) => {
    if (!Array.isArray(checkins) || checkins.length === 0) return null;

    const hasActivePeriodId = activePeriod?.id !== null && activePeriod?.id !== undefined;
    const relevant = checkins.filter((checkin) => {
        if (!checkin || typeof checkin !== 'object') return false;
        if (hasActivePeriodId && checkin.periodId !== activePeriod.id) return false;
        return parseValidWeight(checkin.weight) !== null;
    });

    if (relevant.length === 0) return null;

    const sorted = [...relevant].sort(compareCheckins);
    const oldest = sorted[0];
    const latest = sorted[sorted.length - 1];
    const latestWeight = parseValidWeight(latest.weight);
    const startWeight = parseValidWeight(activePeriod?.startingWeight) ?? parseValidWeight(profileStartingWeight);

    let baseline;
    if (startWeight !== null) {
        baseline = startWeight;
    } else {
        if (sorted.length < 2) return null;
        baseline = parseValidWeight(oldest.weight);
    }

    const rounded = Math.round((latestWeight - baseline) * 10) / 10;
    return Object.is(rounded, -0) ? 0 : rounded;
};

export const formatWeightChange = (change) => {
    if (change === null || change === undefined || !Number.isFinite(change)) return null;
    const normalized = Object.is(change, -0) ? 0 : change;
    const prefix = normalized > 0 ? '+' : '';
    return `${prefix}${normalized.toFixed(1).replace('.', ',')}`;
};
