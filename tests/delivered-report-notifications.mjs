import test from 'node:test';
import assert from 'node:assert/strict';
import * as notifications from '../src/lib/nativePush.js';

test('web coach reads delivered report hints and dismisses only the selected athlete', async (t) => {
    const ada = { data: { clientId: '12', clientName: 'Ada' }, close: t.mock.fn() };
    const per = { data: { clientId: 23 }, close: t.mock.fn() };
    const other = { data: {}, close: t.mock.fn() };
    const registration = { getNotifications: async () => [ada, per, other] };
    Object.defineProperty(navigator, 'serviceWorker', {
        configurable: true, value: { getRegistration: async () => registration }
    });
    t.after(() => { delete navigator.serviceWorker; });

    assert.deepEqual(await notifications.getDeliveredCoachHints(), [
        { clientId: 12, clientName: 'Ada' }, { clientId: 23, clientName: '' }
    ]);
    await notifications.removeDeliveredNotificationsForClient(12);
    assert.equal(ada.close.mock.callCount(), 1);
    assert.equal(per.close.mock.callCount(), 0);
    assert.equal(other.close.mock.callCount(), 0);
});
