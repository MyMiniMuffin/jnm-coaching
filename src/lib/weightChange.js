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

const measurementDay = entry => normalizeDateKey(entry?.date)
    || (entry?.timestamp ? normalizeDateKey(new Date(Number(entry.timestamp))) : '');

const compareCheckins = (a, b) => {
    const dateA = measurementDay(a);
    const dateB = measurementDay(b);
    if (dateA && dateB && dateA !== dateB) return dateA.localeCompare(dateB);
    return toTimestamp(a.timestamp) - toTimestamp(b.timestamp);
};

// Profilvekten oppdateres for hver nye runde. Bare første runde kan
// angi den opprinnelige startvekten, og eldre innveiinger går foran.
export const getWeightProgress = (checkins, periods = [], profileStartingWeight = null) => {
    const measurements = (Array.isArray(checkins) ? checkins : [])
        .filter(entry => parseValidWeight(entry?.weight) !== null)
        .sort(compareCheckins);
    const first = measurements[0];
    const latestWeight = parseValidWeight(measurements.at(-1)?.weight);
    const rounds = Array.isArray(periods) ? periods.filter(Boolean) : [];
    const firstRound = rounds.reduce((earliest, round) =>
        !earliest || normalizeDateKey(round.startDate) < normalizeDateKey(earliest.startDate)
            ? round : earliest, null);
    const firstDay = measurementDay(first);
    const roundDay = normalizeDateKey(firstRound?.startDate);
    const predatesRounds = Boolean(firstDay && roundDay && firstDay < roundDay);
    const savedStart = parseValidWeight(firstRound?.startingWeight)
        ?? (rounds.length <= 1 ? parseValidWeight(profileStartingWeight) : null);
    const baseline = predatesRounds || savedStart === null ? parseValidWeight(first?.weight) : savedStart;
    const comparable = measurements.length > 1 || (!predatesRounds && savedStart !== null);
    const change = latestWeight !== null && comparable
        ? Math.round((latestWeight - baseline) * 10) / 10
        : null;

    return { measurements, latestWeight, baseline, change: Object.is(change, -0) ? 0 : change };
};

export const formatWeightChange = (change) => {
    if (change === null || change === undefined || !Number.isFinite(change)) return null;
    const normalized = Object.is(change, -0) ? 0 : change;
    const prefix = normalized > 0 ? '+' : '';
    return `${prefix}${normalized.toFixed(1).replace('.', ',')}`;
};
