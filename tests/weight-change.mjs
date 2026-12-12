import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getWeightProgress, formatWeightChange, weightDividerIndex } from '../src/lib/weightChange.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

test('measures total change across rounds from the first actual weigh-in', () => {
    const checkins = [
        { date: '2026-11-23', weight: 90 },
        { date: '2026-11-28', periodId: 1, weight: 88.8 },
        { date: '2026-12-06', periodId: 2, weight: 87.9 }
    ];
    const result = getWeightProgress(checkins);
    assert.equal(result.baseline, 90);
    assert.equal(result.change, -2.1);
    assert.equal(formatWeightChange(result.change), '-2,1');
    assert.equal(formatWeightChange(getWeightProgress([{ weight: 80 }, { weight: 82.1 }]).change), '+2,1');
});

test('places round starts below same-day and later weigh-ins in descending history', () => {
    const history = ['2026-12-06', '2026-11-28', '2026-11-23'].map(date => ({ timestamp: Date.parse(date) }));
    assert.equal(weightDividerIndex(history, Date.parse('2026-11-13')), 3);
    assert.equal(weightDividerIndex(history, Date.parse('2026-11-28')), 2);
    assert.equal(weightDividerIndex(history, Date.parse('2026-12-01')), 1);
    assert.equal(weightDividerIndex(history, Date.parse('2026-12-07')), 0);
});

test('keeps an earlier unassigned weigh-in and skips invalid weights', () => {
    const result = getWeightProgress([
        { date: '2026-01-01', weight: 0 },
        { date: '2026-02-01', weight: 90 },
        { date: '2026-04-01', periodId: 2, weight: 80 },
        { date: '2026-05-01', weight: null }
    ]);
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
    assert.equal(getWeightProgress(checkins).change, -2.9);
    assert.deepEqual(checkins.map((c) => c.id), snapshot);
});

test('requires two measurements before showing a change', () => {
    const result = getWeightProgress([{ weight: 80 }]);
    assert.equal(result.baseline, 80);
    assert.equal(result.change, null);
    assert.equal(formatWeightChange(0), '0,0');
});

test('returns 0 when two distinct reports have the same weight and no start weight', () => {
    const sameWeight = [
        { id: 1, date: '2026-09-07', timestamp: 1000, weight: 80.0 },
        { id: 2, date: '2026-09-14', timestamp: 2000, weight: 80.0 }
    ];
    assert.equal(getWeightProgress(sameWeight).change, 0);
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

test('no valid weigh-in does not create an artificial weight change', () => {
    assert.equal(getWeightProgress([null, { weight: 0 }, { weight: 'invalid' }]).change, null);
});
