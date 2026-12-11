import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { computeTotalWeightChange, formatWeightChange } from '../src/lib/weightChange.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

test('computes weight change from active round startingWeight', () => {
    const checkins = [
        { id: 1, periodId: 2, date: '2026-09-07', timestamp: 1000, weight: 81.2 },
        { id: 2, periodId: 2, date: '2026-09-14', timestamp: 2000, weight: 80.5 }
    ];
    const activePeriod = { id: 2, startingWeight: 82.0, isActive: true };
    assert.equal(computeTotalWeightChange(checkins, activePeriod), -1.5);
    assert.equal(formatWeightChange(-1.5), '-1,5');
});

test('falls back to oldest valid report in the active round when no startingWeight exists', () => {
    const checkins = [
        { id: 1, periodId: 2, date: '2026-09-07', timestamp: 1000, weight: 80.0 },
        { id: 2, periodId: 2, date: '2026-09-14', timestamp: 2000, weight: 81.4 }
    ];
    const activePeriod = { id: 2, startingWeight: null, isActive: true };
    assert.equal(computeTotalWeightChange(checkins, activePeriod), 1.4);
    assert.equal(formatWeightChange(1.4), '+1,4');
});

test('ignores check-ins from older rounds when an active round has an id', () => {
    const checkins = [
        { id: 1, periodId: 1, date: '2026-01-01', timestamp: 100, weight: 95.0 },
        { id: 2, periodId: 2, date: '2026-09-07', timestamp: 1000, weight: 82.0 },
        { id: 3, periodId: 2, date: '2026-09-14', timestamp: 2000, weight: 80.8 }
    ];
    const activePeriod = { id: 2, startingWeight: null, isActive: true };
    assert.equal(computeTotalWeightChange(checkins, activePeriod), -1.2);

    // If active round has no check-ins yet, returns null even though older round has data.
    assert.equal(
        computeTotalWeightChange([{ id: 1, periodId: 1, date: '2026-01-01', timestamp: 100, weight: 95.0 }], activePeriod),
        null
    );
});

test('handles unordered input by sorting by date then timestamp without mutating input', () => {
    const checkins = [
        { id: 3, periodId: null, date: '2026-09-14', timestamp: 500, weight: 79.3 },
        { id: 1, periodId: null, date: '2026-09-01', timestamp: 9999, weight: 82.0 },
        { id: 2, periodId: null, date: '2026-09-14', timestamp: 900, weight: 79.1 }
    ];
    const snapshot = checkins.map((c) => c.id);
    assert.equal(computeTotalWeightChange(checkins, null), -2.9);
    assert.deepEqual(checkins.map((c) => c.id), snapshot);
});

test('returns null for a single report without start weight, and computes change with start weight', () => {
    const single = [{ id: 1, periodId: 3, date: '2026-09-07', timestamp: 1000, weight: 80.0 }];
    assert.equal(computeTotalWeightChange(single, { id: 3, startingWeight: null }), null);
    assert.equal(computeTotalWeightChange(single, null), null);
    assert.equal(computeTotalWeightChange(single, { id: 3, startingWeight: 80.0 }), 0);
    assert.equal(formatWeightChange(0), '0,0');
});

test('returns 0 when two distinct reports have the same weight and no start weight', () => {
    const sameWeight = [
        { id: 1, date: '2026-09-07', timestamp: 1000, weight: 80.0 },
        { id: 2, date: '2026-09-14', timestamp: 2000, weight: 80.0 }
    ];
    assert.equal(computeTotalWeightChange(sameWeight, null), 0);
});

test('both DashboardView and WeightProgressView import the shared weightChange helper', () => {
    const dashboard = fs.readFileSync(path.join(__dirname, '../src/views/DashboardView.jsx'), 'utf8');
    const weightView = fs.readFileSync(path.join(__dirname, '../src/views/WeightProgressView.jsx'), 'utf8');

    assert.match(dashboard, /from '\.\.\/lib\/weightChange'/);
    assert.match(dashboard, /computeTotalWeightChange\(/);
    assert.match(weightView, /from '\.\.\/lib\/weightChange'/);
    assert.match(weightView, /computeTotalWeightChange\(/);
    assert.doesNotMatch(dashboard, /newestRelevantWeight/);
    assert.doesNotMatch(weightView, /parseFloat\(last\.weight\)\s*-\s*parseFloat\(first\.weight\)/);
});

test('uses the saved profile start weight from the first report when the round has no baseline', () => {
    const checkins = [{ periodId: 2, weight: 81.5 }];
    assert.equal(computeTotalWeightChange(checkins, null, '83'), -1.5);
    assert.equal(computeTotalWeightChange(checkins, { id: 2 }, '80'), 1.5);
    assert.equal(computeTotalWeightChange(checkins, { id: 2, startingWeight: 81.5 }, '80'), 0);
});
