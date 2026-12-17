// Behaviour tests for batch queue durability.
//
// MV3 kills the service worker after ~30s idle, so a queue held only in memory
// loses captured items. These tests cover the mirror/restore helpers that are
// supposed to prevent that: what gets written, what gets skipped, and whether a
// restored queue still flushes with the remaining wait time.
const { readSource, extractFunction } = require('./lib/extract');

function loadBatchHelpers(options = {}) {
    const src = readSource('service-worker.js');
    const code = ['serializeBatchQueues', 'persistBatchQueues', 'restoreBatchQueues']
        .map((name) => extractFunction(src, name))
        .join('\n');

    const calls = { set: [], remove: [], flushes: [], warns: [] };
    const timers = [];
    const batchQueues = options.batchQueues || new Map();
    const inFlightBatches = options.inFlightBatches || new Map();
    const stored = options.stored;

    const chrome = {
        storage: {
            local: {
                get: async (key) => ({ [key]: stored }),
                set: async (payload) => { calls.set.push(payload); },
                remove: async (key) => { calls.remove.push(key); }
            }
        }
    };

    const factory = new Function(
        'batchQueues', 'inFlightBatches', 'chrome', 'setTimeout', 'flushBatch', 'debugLog',
        'safeJSONStringify', 'BATCH_STORAGE_KEY', 'BATCH_DEFAULT_WAIT_MS', 'BATCH_PERSIST_BYTE_LIMIT', 'BATCH_HARD_CAP', 'console',
        `${code}
        return { serializeBatchQueues, persistBatchQueues, restoreBatchQueues };`
    );

    const api = factory(
        batchQueues,
        inFlightBatches,
        chrome,
        (fn, ms) => { timers.push({ fn, ms }); return timers.length; },
        async (key, webhook) => { calls.flushes.push({ key, webhook }); },
        () => {},
        options.stringify || ((obj) => JSON.stringify(obj)),
        'pendingBatches',
        5000,
        2 * 1024 * 1024,
        20,
        { warn: (...args) => calls.warns.push(args.join(' ')), error: () => {} }
    );

    return { api, batchQueues, inFlightBatches, calls, timers };
}

const webhook = { id: 'wh1', url: 'https://hooks.example.com/in', name: 'Hook' };

module.exports = async ({ check }) => {
    // ---- serializeBatchQueues -------------------------------------------------
    {
        const queues = new Map([
            ['empty', { items: [], webhook, maxWaitMs: 5000 }],
            ['live', { items: [{ url: '/api/a' }], webhook, maxWaitMs: 5000 }]
        ]);
        const { api } = loadBatchHelpers({ batchQueues: queues });
        const entries = api.serializeBatchQueues();

        check('persist: empty queues are not serialised', entries.length, 1);
        check('persist: live queue keeps its key', entries[0].key, 'live');
        check('persist: items survive serialisation', entries[0].items.length, 1);
        check('persist: wait time is recorded', entries[0].maxWaitMs, 5000);
        check('persist: retry count defaults to 0', entries[0].retryCount, 0);
        check('persist: savedAt is a timestamp', typeof entries[0].savedAt, 'number');
    }

    {
        const queues = new Map([
            ['retry', {
                items: [{ url: '/api/b' }],
                webhook,
                extraParams: { orgCode: 'X1' },
                maxWaitMs: 3000,
                _retryCount: 2
            }]
        ]);
        const { api } = loadBatchHelpers({ batchQueues: queues });
        const [entry] = api.serializeBatchQueues();

        check('persist: extraParams are preserved', entry.extraParams, { orgCode: 'X1' });
        check('persist: retry count is preserved', entry.retryCount, 2);
        check('persist: queue webhook is preserved', entry.webhook.url, webhook.url);
        check('persist: waiting queue is marked not in-flight', entry.inFlight, false);
    }

    {
        const inFlight = new Map([
            ['live::1', {
                items: [{ url: '/api/c' }],
                webhook,
                extraParams: null,
                maxWaitMs: 0,
                _dueAt: Date.now() + 35000,
                _retryCount: 0
            }]
        ]);
        const { api } = loadBatchHelpers({ inFlightBatches: inFlight });
        const entries = api.serializeBatchQueues();

        check('persist: in-flight batch is serialised', entries.length, 1);
        check('persist: in-flight batch is flagged', entries[0].inFlight, true);
        check('persist: in-flight batch keeps dueAt', typeof entries[0].dueAt, 'number');
    }

    // ---- persistBatchQueues ---------------------------------------------------
    {
        const { api, calls } = loadBatchHelpers({ batchQueues: new Map() });
        await api.persistBatchQueues();

        check('persist: nothing pending removes the record', calls.remove, ['pendingBatches']);
        check('persist: nothing pending writes nothing', calls.set.length, 0);
    }

    {
        const queues = new Map([['live', { items: [{ url: '/api/a' }], webhook, maxWaitMs: 5000 }]]);
        const { api, calls } = loadBatchHelpers({ batchQueues: queues });
        await api.persistBatchQueues();

        check('persist: pending queue is written', calls.set.length, 1);
        check('persist: written under the pendingBatches key', Array.isArray(calls.set[0].pendingBatches), true);
    }

    {
        const queues = new Map([['live', { items: [{ url: '/api/a' }], webhook, maxWaitMs: 5000 }]]);
        const { api, calls } = loadBatchHelpers({
            batchQueues: queues,
            // safeJSONStringify reports an over-limit payload this way
            stringify: () => '{"_error":"Payload too large","_truncated":true}'
        });
        await api.persistBatchQueues();

        check('persist: oversized batch is not written', calls.set.length, 0);
        check('persist: oversized batch warns', calls.warns.length, 1);
    }

    // ---- restoreBatchQueues ---------------------------------------------------
    {
        const savedAt = Date.now() - 2000;
        const { api, batchQueues, timers } = loadBatchHelpers({
            stored: [{
                key: 'live',
                items: [{ url: '/api/a' }],
                webhook,
                extraParams: null,
                maxWaitMs: 5000,
                retryCount: 0,
                savedAt
            }]
        });
        await api.restoreBatchQueues();

        check('restore: queue is rebuilt', batchQueues.has('live'), true);
        check('restore: items are rebuilt', batchQueues.get('live').items.length, 1);
        check('restore: one timer is armed', timers.length, 1);
        check('restore: remaining wait is used', timers[0].ms <= 3000 && timers[0].ms >= 2900, true);
    }

    {
        const savedAt = Date.now() - 600000; // ten minutes old
        const { api, timers } = loadBatchHelpers({
            stored: [{ key: 'stale', items: [{ url: '/api/a' }], webhook, maxWaitMs: 5000, savedAt }]
        });
        await api.restoreBatchQueues();

        check('restore: overdue queue flushes immediately', timers.length, 1);
        check('restore: overdue delay is clamped to zero', timers[0].ms, 0);
    }

    {
        const { api, batchQueues, timers } = loadBatchHelpers({
            stored: [{ key: 'nohook', items: [{ url: '/api/a' }], webhook: null, maxWaitMs: 5000, savedAt: Date.now() }]
        });
        await api.restoreBatchQueues();

        check('restore: entry without a webhook is dropped', batchQueues.has('nohook'), false);
        check('restore: entry without a webhook arms no timer', timers.length, 0);
    }

    {
        // Worker died after persisting an explicit dueAt: restore must honour it.
        const dueAt = Date.now() + 2000;
        const { api, batchQueues, timers } = loadBatchHelpers({
            stored: [{ key: 'due', items: [{ url: '/api/a' }], webhook, maxWaitMs: 5000, savedAt: Date.now() - 60000, dueAt }]
        });
        await api.restoreBatchQueues();

        check('restore: persisted dueAt is used', batchQueues.has('due'), true);
        check('restore: dueAt delay is respected', timers[0].ms <= 2000 && timers[0].ms >= 1900, true);
    }

    {
        // In-flight snapshot for the same key merges ahead of fresh items.
        const existing = new Map([['live', { items: [{ url: '/api/fresh' }], webhook, maxWaitMs: 5000 }]]);
        const { api, batchQueues, timers } = loadBatchHelpers({
            batchQueues: existing,
            stored: [{
                key: 'live',
                items: [{ url: '/api/inflight' }],
                webhook,
                maxWaitMs: 5000,
                retryCount: 1,
                savedAt: Date.now() - 1000,
                inFlight: true
            }]
        });
        await api.restoreBatchQueues();

        check('restore: in-flight items are prepended to pending items',
            batchQueues.get('live').items.map(i => i.url), ['/api/inflight', '/api/fresh']);
        check('restore: in-flight batch flushes immediately', timers.length, 1);
        check('restore: in-flight batch delay is zero', timers[0].ms, 0);
        check('restore: in-flight retry count is incremented', batchQueues.get('live')._retryCount, 2);
    }

    {
        // Retry count is capped at 2 even if the stored counter is already high.
        const { api, batchQueues } = loadBatchHelpers({
            stored: [{
                key: 'cap',
                items: [{ url: '/api/a' }],
                webhook,
                maxWaitMs: 5000,
                retryCount: 5,
                savedAt: Date.now(),
                inFlight: true
            }]
        });
        await api.restoreBatchQueues();

        check('restore: in-flight retry count is capped', batchQueues.get('cap')._retryCount, 2);
    }

    {
        // In-flight overflow is capped to the hard cap, dropping oldest items.
        const manyItems = Array.from({ length: 25 }, (_, i) => ({ url: `/api/${i}` }));
        const { api, batchQueues } = loadBatchHelpers({
            stored: [{
                key: 'big',
                items: manyItems,
                webhook,
                maxWaitMs: 5000,
                savedAt: Date.now(),
                inFlight: true
            }]
        });
        await api.restoreBatchQueues();

        check('restore: in-flight batch is capped', batchQueues.get('big').items.length, 20);
        check('restore: newest items are kept', batchQueues.get('big').items[19].url, '/api/24');
    }

    {
        const existing = new Map([['live', { items: [{ url: '/api/fresh' }], webhook, maxWaitMs: 5000 }]]);
        const { api, batchQueues, timers } = loadBatchHelpers({
            batchQueues: existing,
            stored: [{ key: 'live', items: [{ url: '/api/old' }], webhook, maxWaitMs: 5000, savedAt: Date.now() }]
        });
        await api.restoreBatchQueues();

        check('restore: live queue is not overwritten', batchQueues.get('live').items[0].url, '/api/fresh');
        check('restore: live queue arms no duplicate timer', timers.length, 0);
    }

    {
        const { api, batchQueues, timers } = loadBatchHelpers({ stored: null });
        await api.restoreBatchQueues();

        check('restore: empty storage is a no-op', batchQueues.size, 0);
        check('restore: empty storage arms no timer', timers.length, 0);
    }

    {
        const { api, timers, calls } = loadBatchHelpers({
            stored: [{ key: 'live', items: [{ url: '/api/a' }], webhook, maxWaitMs: 5000, savedAt: Date.now() }]
        });
        await api.restoreBatchQueues();
        await timers[0].fn();

        check('restore: timer flushes the restored queue', calls.flushes.length, 1);
        check('restore: flush uses the stored webhook', calls.flushes[0].webhook.url, webhook.url);
        check('restore: flush uses the stored key', calls.flushes[0].key, 'live');
    }
};
