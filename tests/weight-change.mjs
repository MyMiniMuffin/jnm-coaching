import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getWeightProgress, formatWeightChange } from '../src/lib/weightChange.js';

const computeTotalWeightChange = (checkins, round, profileWeight) =>
    getWeightProgress(checkins, round ? [round] : [], profileWeight).change;

const __dirname = path.dirname(fileURLToPath(import.meta.url));

test('uses the initial startingWeight with one round', () => {
    const checkins = [
        { id: 1, periodId: 2, date: '2026-09-07', timestamp: 1000, weight: 81.2 },
        { id: 2, periodId: 2, date: '2026-09-14', timestamp: 2000, weight: 80.5 }
    ];
    const activePeriod = { id: 2, startingWeight: 82.0, isActive: true };
    assert.equal(computeTotalWeightChange(checkins, activePeriod), -1.5);
    assert.equal(formatWeightChange(-1.5), '-1,5');
});

test('falls back to oldest valid report when no startingWeight exists', () => {
    const checkins = [
        { id: 1, periodId: 2, date: '2026-09-07', timestamp: 1000, weight: 80.0 },
        { id: 2, periodId: 2, date: '2026-09-14', timestamp: 2000, weight: 81.4 }
    ];
    const activePeriod = { id: 2, startingWeight: null, isActive: true };
    assert.equal(computeTotalWeightChange(checkins, activePeriod), 1.4);
    assert.equal(formatWeightChange(1.4), '+1,4');
});

test('uses the first round across all reports, even when the profile has been reset', () => {
    const periods = [
        { id: 2, startDate: '2026-09-01', startingWeight: 82, isActive: true },
        { id: 1, startDate: '2026-01-01', startingWeight: '97.5' }
    ];
    const old = { periodId: 1, date: '2026-01-10', weight: 95 };
    const latest = { periodId: 2, date: '2026-09-14', weight: 80.8 };
    const progress = getWeightProgress([latest, old], periods, 82);
    assert.equal(progress.baseline, 97.5);
    assert.equal(progress.change, -16.7);
    assert.equal(getWeightProgress([old], periods, 82).change, -2.5);
    assert.equal(periods[0].id, 2);
    periods[1].startingWeight = null;
    assert.equal(getWeightProgress([latest, old], periods, 82).change, -14.2);
});

test('keeps an earlier unassigned weigh-in and skips invalid weights', () => {
    const result = getWeightProgress([
        { date: '2026-01-01', weight: 0 },
        { date: '2026-02-01', weight: 90 },
        { date: '2026-04-01', periodId: 2, weight: 80 },
        { date: '2026-05-01', weight: null }
    ], [{ id: 2, startDate: '2026-03-01', startingWeight: 85 }], 85);
    assert.equal(result.baseline, 90);
    assert.equal(result.latestWeight, 80);
    assert.equal(result.change, -10);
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
    assert.match(dashboard, /getWeightProgress\(/);
    assert.match(weightView, /from '\.\.\/lib\/weightChange'/);
    assert.match(weightView, /getWeightProgress\(/);
    assert.doesNotMatch(dashboard, /newestRelevantWeight/);
    assert.doesNotMatch(weightView, /parseFloat\(last\.weight\)\s*-\s*parseFloat\(first\.weight\)/);
});

test('uses the saved profile start weight from the first report when the round has no baseline', () => {
    const checkins = [{ periodId: 2, weight: 81.5 }];
    assert.equal(computeTotalWeightChange(checkins, null, '83'), -1.5);
    assert.equal(computeTotalWeightChange(checkins, { id: 2 }, '80'), 1.5);
    assert.equal(computeTotalWeightChange(checkins, { id: 2, startingWeight: 81.5 }, '80'), 0);
});

test('no valid weigh-in does not create an artificial weight change', () => {
    assert.equal(getWeightProgress([null, { weight: 0 }, { weight: 'invalid' }], [], 90).change, null);
});
