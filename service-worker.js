// API Mirror - Service Worker (Background Script)
// Universal API monitoring and multi-target forwarding system
// Handles configuration management, webhook forwarding, and statistics tracking

// Shared configuration
const DEBUG_MODE = false;

function debugLog(...args) {
    if (DEBUG_MODE) {
        console.log('[API Mirror]', ...args);
    }
}

// Security: Sensitive headers to filter out (lowercase)
// CRITICAL: Must match content-main.js SENSITIVE_HEADERS list
const SENSITIVE_HEADERS = [
    'authorization',
    'cookie',
    'set-cookie',
    'x-api-key',
    'x-auth-token',
    'x-csrf-token',
    'proxy-authorization'
];

// Helper function to filter sensitive headers (defense in depth)
function filterSensitiveHeaders(headers) {
    if (!headers || typeof headers !== 'object') return {};
    
    const filtered = {};
    try {
        for (const [key, value] of Object.entries(headers)) {
            const lowerKey = key.toLowerCase();
            if (!SENSITIVE_HEADERS.includes(lowerKey)) {
                filtered[key] = value;
            }
        }
    } catch (e) {
        debugLog('Failed to filter headers:', e.message);
    }
    return filtered;
}

/**
 * Append extra query parameters to a webhook URL.
 *
 * Used by the API-rule level `extraParams` feature — user-configured static
 * key/value pairs (e.g. { orgCode: "0101041" }) get merged into the outgoing
 * webhook URL's query string, so server-side @RequestParam readers can consume
 * them without any body changes.
 *
 * Rules:
 * - Preserves any existing query string on baseUrl.
 * - Skips keys with null / undefined / empty-string values.
 * - Coerces number and boolean to string; objects → JSON.stringify.
 * - Overwrites (`.set`) rather than appends (`.append`) if the same key
 *   already exists in baseUrl, to avoid accidental duplicates.
 * - On any URL parsing error, returns baseUrl unchanged (fail-safe).
 *
 * @param {string} baseUrl - The webhook URL (may already contain query).
 * @param {object|null|undefined} extraParams - Flat key/value object.
 * @returns {string} The final URL with merged query.
 */
function appendExtraParams(baseUrl, extraParams) {
    if (!extraParams || typeof extraParams !== 'object') return baseUrl;
    if (!baseUrl || typeof baseUrl !== 'string') return baseUrl;

    let url;
    try {
        url = new URL(baseUrl);
    } catch (e) {
        console.warn(`[API Mirror] Invalid webhook URL, skip extraParams merge: ${baseUrl}`);
        return baseUrl;
    }

    try {
        for (const [rawKey, rawValue] of Object.entries(extraParams)) {
            if (rawValue === undefined || rawValue === null || rawValue === '') continue;
            const key = String(rawKey).trim();
            if (!key) continue;

            let value;
            if (typeof rawValue === 'string'
                || typeof rawValue === 'number'
                || typeof rawValue === 'boolean') {
                value = String(rawValue);
            } else {
                try {
                    value = JSON.stringify(rawValue);
                } catch (e) {
                    console.warn(`[API Mirror] Failed to stringify extraParam '${key}':`, e.message);
                    continue;
                }
            }
            url.searchParams.set(key, value);
        }
    } catch (e) {
        console.warn('[API Mirror] Failed to merge extraParams:', e.message);
        return baseUrl;
    }

    return url.toString();
}

// Safe JSON stringify with circular reference detection and size limit
// CRITICAL: Prevents service worker from blocking on large/circular data
function safeJSONStringify(obj, maxSize = 10 * 1024 * 1024) { // 10MB default limit
    try {
        // Circular detection uses an ancestor stack, not a flat WeakSet: a value
        // is only circular when it appears on the current path. A WeakSet would
        // also flag merely repeated references and corrupt them.
        // NOTE: must be a normal function — arrow functions do not receive the
        // holder object as `this`, which the stack unwinding depends on.
        const stack = [];
        const jsonString = JSON.stringify(obj, function (key, value) {
            if (typeof value === 'object' && value !== null) {
                while (stack.length > 0 && stack[stack.length - 1] !== this) stack.pop();
                if (stack.indexOf(value) !== -1) {
                    return '[Circular Reference]';
                }
                stack.push(value);
            }
            return value;
        });

        // JSON.stringify returns undefined for undefined/function/symbol roots
        if (typeof jsonString !== 'string') {
            return JSON.stringify({ _error: 'Nothing to serialise' });
        }
        
        // Check size limit
        if (jsonString.length > maxSize) {
            console.warn('[API Mirror] JSON too large for stringify:', jsonString.length);
            return JSON.stringify({
                _error: 'Payload too large',
                _size: jsonString.length,
                _limit: maxSize,
                _truncated: true
            });
        }
        
        return jsonString;
    } catch (e) {
        console.error('[API Mirror] JSON stringify failed:', e.message);
        return JSON.stringify({
            _error: 'Failed to serialize',
            _message: e.message
        });
    }
}

// ============================================================================
// In-memory config cache — avoids 2× storage reads per API_CAPTURED message
// ============================================================================
let _cachedConfig = null;
let _configLoadPromise = null; // prevents thundering-herd on first access
let _configGen = 0;            // generation counter — bumped on invalidation to
                                // discard stale in-flight reads (see CRITICAL note below)

async function getCachedConfig() {
    if (_cachedConfig) return _cachedConfig;
    // If another call is already loading, piggyback on its promise
    if (_configLoadPromise) return _configLoadPromise;
    // CRITICAL: Snapshot generation BEFORE awaiting storage. If invalidate is
    // called while we're awaiting (e.g. UPDATE_CONFIG fires storage.set →
    // onChanged → invalidate), our read may return stale data. The gen check
    // after await ensures we don't pollute the cache with old data.
    const gen = _configGen;
    _configLoadPromise = (async () => {
        const localConfig = await chrome.storage.local.get(['webhooks', 'savedWebhooks', 'sites']);
        const syncConfig = await chrome.storage.sync.get(['globalConfig']);
        const result = {
            ...localConfig,
            globalConfig: syncConfig.globalConfig
        };
        // Only commit to cache if no invalidation happened during our read
        if (_configGen === gen) {
            _cachedConfig = result;
            _configLoadPromise = null;
        } else {
            // Stale: someone invalidated mid-flight. Don't poison the cache.
            // Caller still gets the data we read (best-effort for this one call).
            _configLoadPromise = null;
        }
        return result;
    })();
    return _configLoadPromise;
}

function invalidateConfigCache() {
    _configGen++;
    _cachedConfig = null;
    _configLoadPromise = null;
}

// Invalidate cache when storage changes externally (e.g. config page)
chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName === 'local' && (changes.sites || changes.savedWebhooks || changes.webhooks)) {
        invalidateConfigCache();
    }
    if (areaName === 'sync' && changes.globalConfig) {
        invalidateConfigCache();
    }
});

// ============================================================================
// Debounced Storage Writer — prevents read-modify-write race on high-traffic sites
// Both captureStats and deliveryLogs updates are buffered and flushed together.
// ============================================================================
let _statsDirty = false;
let _pendingStats = null;      // in-memory captureStats accumulator
let _pendingLogs = null;       // in-memory deliveryLogs accumulator (newest first)
let _logsSeedPromise = null;   // promise lock: prevents thundering-herd on logs seeding
let _statsFlushTimer = null;
let _statsSeedPromise = null;  // promise lock: prevents thundering-herd on stats seeding
const STATS_FLUSH_INTERVAL_MS = 2000; // fallback flush interval for bursts

function flushStatsNow() {
    if (_statsFlushTimer) {
        clearTimeout(_statsFlushTimer);
        _statsFlushTimer = null;
    }
    if (!_statsDirty) return;
    _statsDirty = false;
    const updates = {};
    if (_pendingStats !== null) updates.captureStats = _pendingStats;
    if (_pendingLogs !== null) updates.deliveryLogs = _pendingLogs;
    if (Object.keys(updates).length === 0) return;
    try {
        chrome.storage.local.set(updates, () => {
            if (chrome.runtime.lastError) {
                console.error('[API Mirror] Deferred storage flush error:', chrome.runtime.lastError.message);
            }
        });
    } catch (error) {
        console.error('[API Mirror] Deferred storage flush failed:', error.message);
    }
}

function _scheduleStatsFlush() {
    if (_statsFlushTimer) return;
    _statsFlushTimer = setTimeout(() => {
        _statsFlushTimer = null;
        flushStatsNow();
    }, STATS_FLUSH_INTERVAL_MS);
}

// Durability hook for worker shutdown. MV3 does NOT reliably fire onSuspend, so
// captures flush at event boundaries too; this shortens the window further when
// the hook does run. Attempting a network flush here was worse than useless: the
// worker is typically killed before fetch() resolves.
chrome.runtime.onSuspend?.addListener(() => {
    if (_batchPersistTimer) {
        clearTimeout(_batchPersistTimer);
        _batchPersistTimer = null;
    }
    try {
        persistBatchQueues();
    } catch (err) {
        console.error('[API Mirror] Error persisting pending batches:', err);
    }
    flushStatsNow();
});

// Fetch with timeout protection
// CRITICAL: Prevents webhook requests from hanging indefinitely
async function fetchWithTimeout(url, options = {}, timeoutMs = 30000) {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
    
    try {
        const response = await fetch(url, {
            ...options,
            signal: controller.signal
        });
        clearTimeout(timeoutId);
        return response;
    } catch (error) {
        clearTimeout(timeoutId);
        if (error.name === 'AbortError') {
            throw new Error(`Request timeout after ${timeoutMs}ms`);
        }
        throw error;
    }
}

// Default configuration
const DEFAULT_CONFIG = {
    // Global Webhook library - empty by default
    webhooks: [],
    
    // Site configurations - empty by default, user must configure
    sites: [],
    
    // Global configuration
    globalConfig: {
        // Only enableMonitoring is honoured; body capture is always on.
        enableMonitoring: true
    }
};

// Data migration function: upgrade from V1 to V2 format
// V1 used 'forwardTo' array, V2 uses 'webhooks' array with type field
function migrateConfigToV2(oldConfig) {
    debugLog("Migrating config from V1 to V2...");
    
    const newConfig = {
        savedWebhooks: [],
        sites: [],
        globalConfig: oldConfig.globalConfig || DEFAULT_CONFIG.globalConfig,
        configVersion: 2
    };
    
    // Migrate webhooks to savedWebhooks with usage tracking
    if (oldConfig.webhooks && Array.isArray(oldConfig.webhooks)) {
        newConfig.savedWebhooks = oldConfig.webhooks.map(w => ({
            ...w,
            usageCount: 0,
            createdAt: new Date().toISOString()
        }));
    }
    
    // Migrate sites (key: convert forwardTo structure to webhooks)
    if (oldConfig.sites && Array.isArray(oldConfig.sites)) {
        newConfig.sites = oldConfig.sites.map(site => ({
            ...site,
            apis: (site.apis || []).map(api => {
                // Convert old forwardTo format to new webhooks array
                let webhooks = [];
                
                if (api.forwardTo && Array.isArray(api.forwardTo)) {
                    // CRITICAL: Sort with safe order comparison (handle missing order)
                    webhooks = api.forwardTo
                        .sort((a, b) => {
                            const orderA = typeof a.order === 'number' ? a.order : 0;
                            const orderB = typeof b.order === 'number' ? b.order : 0;
                            return orderA - orderB;
                        })
                        .map(ft => ({
                            type: "reference",
                            webhookId: ft.webhookId,
                            enabled: ft.enabled !== undefined ? ft.enabled : true
                        }));
                }
                
                // Remove old forwardTo field, add new webhooks field
                const newApi = { ...api };
                delete newApi.forwardTo;
                newApi.webhooks = webhooks;
                
                return newApi;
            })
        }));
    }
    
    debugLog("Migration completed:", newConfig);
    return newConfig;
}

// ============================================================================
// Rate Limiting - Prevent webhook spamming on high-traffic sites
// ============================================================================

// Rate limit state (in-memory, resets on service worker restart)
// Note: No periodic cleanup needed — MV3 SW suspends after ~30s idle, clearing
// the Map automatically. Lazy cleanup happens inside isRateLimited() when an
// entry's resetTime has passed. The Map is bounded by the number of webhooks
// (typically <20), so unbounded growth is not a concern.
const rateLimitState = new Map(); // key: webhookId, value: { count, resetTime }

/**
 * Check if webhook has exceeded rate limit
 * @param {string} webhookId - Webhook identifier
 * @param {object} rateLimit - Rate limit config { maxRequests, windowMs }
 * @returns {boolean} - true if rate limited, false if allowed
 */
function isRateLimited(webhookId, rateLimit) {
    if (!rateLimit || !rateLimit.enabled) {
        return false; // No rate limit configured
    }
    
    const now = Date.now();
    const key = webhookId;
    
    let state = rateLimitState.get(key);
    
    // Initialize or reset if window expired
    if (!state || now >= state.resetTime) {
        state = {
            count: 0,
            resetTime: now + (rateLimit.windowMs || 60000) // Default 60s window
        };
        rateLimitState.set(key, state);
    }
    
    // Check limit
    if (state.count >= (rateLimit.maxRequests || 100)) { // Default 100 req/min
        debugLog(`Rate limit exceeded for ${key}: ${state.count}/${rateLimit.maxRequests}`);
        return true; // Rate limited
    }
    
    // Increment counter
    state.count++;
    return false; // Allowed
}

// ============================================================================
// Batch Processing - Queue requests and send in batches
// ============================================================================

// Batch queue state (in-memory)
const batchQueues = new Map(); // key: webhookId, value: { items: [], timer: timeoutId, webhook: object }

// ============================================================================
// Batch queue durability
// ============================================================================
// MV3 terminates the service worker after ~30s idle and does not reliably fire
// chrome.runtime.onSuspend. A queue that only lives in memory therefore loses
// every captured item when the worker dies mid-window. Each mutation mirrors the
// queues into chrome.storage.local and the next worker start restores them with
// the remaining wait time.

const BATCH_STORAGE_KEY = 'pendingBatches';
const BATCH_ALARM_NAME = 'api-mirror-batch-flush';
const BATCH_PERSIST_BYTE_LIMIT = 2 * 1024 * 1024; // stay well inside the local quota
const BATCH_DEFAULT_WAIT_MS = 5000;
const BATCH_INFLIGHT_TIMEOUT_MS = 35000; // fetch timeout is 30s; alarm retries after this
const BATCH_HARD_CAP = 20;

let _batchPersistTimer = null;
let _batchRestorePromise = null;
let _flightSeq = 0;

// Queues currently being sent. They stay persisted until the request resolves
// so a worker crash during a send retries the batch instead of losing it
// (at-least-once delivery).
const inFlightBatches = new Map(); // key: flightId, value: queue-like snapshot

// Debounced: a burst of captures produces one write instead of one per item.
function scheduleBatchPersist() {
    if (_batchPersistTimer) return;
    _batchPersistTimer = setTimeout(() => {
        _batchPersistTimer = null;
        persistBatchQueues();
    }, 250);
}

/**
 * Snapshot the in-memory queues into a serialisable array. Queues without items
 * are dropped so an empty storage record means "nothing pending".
 */
function serializeBatchQueues() {
    const entries = [];
    const pushEntry = (key, queue, inFlight) => {
        if (!queue || !Array.isArray(queue.items) || queue.items.length === 0) return;
        entries.push({
            key: key,
            items: queue.items,
            extraParams: queue.extraParams || null,
            webhook: queue.webhook || null,
            maxWaitMs: queue.maxWaitMs || BATCH_DEFAULT_WAIT_MS,
            retryCount: queue._retryCount || 0,
            savedAt: queue.savedAt || Date.now(),
            dueAt: typeof queue._dueAt === 'number' ? queue._dueAt : null,
            inFlight: !!inFlight
        });
    };
    for (const [key, queue] of batchQueues.entries()) pushEntry(key, queue, false);
    for (const [key, queue] of inFlightBatches.entries()) pushEntry(key, queue, true);
    return entries;
}

// MV3 service workers can be terminated while a batch wait timer is pending.
// chrome.alarms wakes the worker back up; the top-level restore path re-arms the
// remaining wait. setTimeout stays as the fast path while the worker is alive.
function scheduleBatchAlarmForQueues() {
    if (!chrome.alarms) return;
    try {
        let earliest = Infinity;
        for (const store of [batchQueues, inFlightBatches]) {
            for (const queue of store.values()) {
                if (!queue || !Array.isArray(queue.items) || queue.items.length === 0) continue;
                const dueAt = typeof queue._dueAt === 'number'
                    ? queue._dueAt
                    : Date.now() + (queue.maxWaitMs || BATCH_DEFAULT_WAIT_MS);
                if (dueAt < earliest) earliest = dueAt;
            }
        }
        if (earliest === Infinity) {
            const cleared = chrome.alarms.clear(BATCH_ALARM_NAME);
            if (cleared && typeof cleared.catch === 'function') cleared.catch(() => {});
        } else {
            const created = chrome.alarms.create(BATCH_ALARM_NAME, {
                when: Math.max(Date.now() + 1000, earliest)
            });
            if (created && typeof created.catch === 'function') created.catch(() => {});
        }
    } catch (err) {
        debugLog('Failed to schedule batch alarm:', err.message);
    }
}

async function persistBatchQueues() {
    try {
        const entries = serializeBatchQueues();
        if (entries.length === 0) {
            await chrome.storage.local.remove(BATCH_STORAGE_KEY);
            if (typeof scheduleBatchAlarmForQueues === 'function') scheduleBatchAlarmForQueues();
            return;
        }

        const payload = { [BATCH_STORAGE_KEY]: entries };
        // safeJSONStringify only reports an over-limit payload by returning a
        // small {"_error":...} object instead of the data, so the marker has to
        // be checked — measuring .length alone would always look tiny.
        const serialized = safeJSONStringify(payload, BATCH_PERSIST_BYTE_LIMIT);
        if (serialized.startsWith('{"_error"')) {
            // Captured bodies can be large; refuse to write rather than blow the
            // storage quota and break the rest of the configuration.
            console.warn('[API Mirror] Pending batches exceed the persistence limit, kept in memory only');
            return;
        }

        await chrome.storage.local.set(payload);
        if (typeof scheduleBatchAlarmForQueues === 'function') scheduleBatchAlarmForQueues();
    } catch (error) {
        console.error('[API Mirror] Failed to persist pending batches:', error.message);
    }
}

/**
 * Rebuild queues saved by a previous worker instance and re-arm their timers.
 * Entries missing a usable webhook are dropped — there is nothing to send to.
 */
async function restoreBatchQueues() {
    try {
        const stored = await chrome.storage.local.get(BATCH_STORAGE_KEY);
        const entries = stored ? stored[BATCH_STORAGE_KEY] : null;
        if (!Array.isArray(entries) || entries.length === 0) return;

        const now = Date.now();
        let restored = 0;

        const validEntries = entries.filter(entry =>
            entry && typeof entry.key === 'string' &&
            Array.isArray(entry.items) && entry.items.length > 0 &&
            entry.webhook && entry.webhook.url
        );
        // Restore waiting queues first so an in-flight snapshot for the same key
        // can be merged in front of newer items instead of being dropped.
        const pendingEntries = validEntries.filter(entry => !entry.inFlight);
        const flightEntries = validEntries.filter(entry => entry.inFlight);

        for (const entry of pendingEntries) {
            // A live capture may already have rebuilt this queue; keep the newer one.
            if (batchQueues.has(entry.key)) continue;

            const maxWaitMs = entry.maxWaitMs || BATCH_DEFAULT_WAIT_MS;
            const savedAt = entry.savedAt || now;
            const dueAt = typeof entry.dueAt === 'number' ? entry.dueAt : savedAt + maxWaitMs;
            const delay = Math.max(0, dueAt - now);
            const queue = {
                items: entry.items,
                timer: null,
                webhook: entry.webhook,
                extraParams: entry.extraParams || null,
                maxWaitMs: maxWaitMs,
                savedAt: savedAt,
                _dueAt: now + delay,
                _retryCount: entry.retryCount || 0
            };
            batchQueues.set(entry.key, queue);

            queue.timer = setTimeout(() => {
                flushBatch(entry.key, queue.webhook).catch(err => {
                    console.error('[API Mirror] Restored batch flush error:', err.message);
                });
            }, delay);
            restored++;
        }

        for (const entry of flightEntries) {
            const existing = batchQueues.get(entry.key);
            let items = entry.items;
            if (existing) {
                if (!Array.isArray(existing.items)) existing.items = [];
                items = [...items, ...existing.items];
                if (existing.timer) {
                    clearTimeout(existing.timer);
                    existing.timer = null;
                }
            }
            if (items.length > BATCH_HARD_CAP) {
                items = items.slice(-BATCH_HARD_CAP);
            }
            const queue = existing || {
                items: [],
                timer: null,
                webhook: entry.webhook,
                extraParams: entry.extraParams || null,
                maxWaitMs: entry.maxWaitMs || BATCH_DEFAULT_WAIT_MS,
                savedAt: entry.savedAt || now
            };
            queue.items = items;
            queue.timer = null;
            queue.webhook = queue.webhook || entry.webhook;
            queue.extraParams = queue.extraParams || entry.extraParams || null;
            queue.maxWaitMs = entry.maxWaitMs || queue.maxWaitMs || BATCH_DEFAULT_WAIT_MS;
            queue.savedAt = now;
            queue._dueAt = now;
            queue._retryCount = Math.min((entry.retryCount || 0) + 1, 2);
            batchQueues.set(entry.key, queue);
            queue.timer = setTimeout(() => {
                flushBatch(entry.key, queue.webhook).catch(err => {
                    console.error('[API Mirror] Restored in-flight batch flush error:', err.message);
                });
            }, 0);
            restored++;
        }

        if (restored > 0) {
            debugLog(`Restored ${restored} pending batch queue(s) from storage`);
        }
        if (typeof scheduleBatchAlarmForQueues === 'function') scheduleBatchAlarmForQueues();
    } catch (error) {
        console.error('[API Mirror] Failed to restore pending batches:', error.message);
    }
}

/**
 * Add captured data to batch queue or send immediately
 * @param {object} capturedData - Captured API data
 * @param {object} webhook - Webhook configuration
 * @param {object} batchConfig - Batch settings { enabled, maxSize, maxWaitMs }
 */
async function processBatchOrSend(capturedData, webhook, batchConfig, extraParams = null) {
    // The worker may just have been woken by a new capture; wait for the
    // persisted queues to be restored before touching the map so old items are
    // merged into the same queue instead of being overwritten.
    if (_batchRestorePromise) {
        try {
            await _batchRestorePromise;
        } catch (_) {}
        _batchRestorePromise = null;
    }

    if (!batchConfig || !batchConfig.enabled) {
        // No batching, send immediately
        return forwardToWebhook(capturedData, webhook, 0, extraParams);
    }
    
    // NOTE: Batch queue key is (webhook.id || webhook.url) + a stable hash of
    // extraParams so that the SAME webhook triggered by DIFFERENT API rules
    // (with different extraParams) queue independently — otherwise items with
    // conflicting orgCode would get mixed into a single batch send.
    const paramsSig = stableExtraParamsSignature(extraParams);
    const key = (webhook.id || webhook.url) + (paramsSig ? `|${paramsSig}` : '');
    const maxSize = batchConfig.maxSize || 10;
    const maxWaitMs = batchConfig.maxWaitMs || 5000; // Default 5 seconds
    
    let queue = batchQueues.get(key);
    
    if (!queue) {
        queue = {
            items: [],
            timer: null,
            webhook: webhook,
            extraParams: extraParams,
            maxWaitMs: maxWaitMs,
            savedAt: Date.now(),
            _dueAt: 0
        };
        batchQueues.set(key, queue);
    }
    queue.maxWaitMs = maxWaitMs;
    
    // Add to queue
    queue.items.push(capturedData);
    
    // Clear existing timer
    if (queue.timer) {
        clearTimeout(queue.timer);
    }
    
    // Check if batch is full
    if (queue.items.length >= maxSize) {
        // CRITICAL: Wrap in try-catch to prevent errors from breaking flow
        try {
            await flushBatch(key, webhook);
        } catch (err) {
            console.error('[API Mirror] Batch flush error (full):', err.message);
        }
    } else {
        // Set timer to flush after maxWaitMs
        // CRITICAL: Wrap async function in error handler
        queue.savedAt = Date.now();
        queue._dueAt = queue.savedAt + maxWaitMs;
        queue.timer = setTimeout(() => {
            flushBatch(key, webhook).catch(err => {
                console.error('[API Mirror] Batch flush error (timer):', err.message);
            });
        }, maxWaitMs);
    }
    
    // Mirror the new item to storage so a worker restart cannot lose it
    scheduleBatchPersist();
}

/**
 * Produce a stable, short signature for an extraParams object so batch queues
 * belonging to the same webhook but different API-rule extraParams stay
 * isolated. Keys are sorted so `{a:1,b:2}` and `{b:2,a:1}` produce the same
 * signature. Returns empty string when there are no params.
 */
function stableExtraParamsSignature(extraParams) {
    if (!extraParams || typeof extraParams !== 'object') return '';
    const entries = Object.entries(extraParams).filter(([k, v]) =>
        k && (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') && v !== '');
    if (entries.length === 0) return '';
    entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return entries.map(([k, v]) => `${k}=${v}`).join('&');
}

/**
 * Flush batch queue and send to webhook
 */
async function flushBatch(key, webhook) {
    const queue = batchQueues.get(key);
    if (!queue || queue.items.length === 0) {
        return;
    }
    
    const items = [...queue.items];
    // Snapshot extraParams from the queue before deletion so retries reuse them
    const extraParams = queue.extraParams || null;
    const retryCount = queue._retryCount || 0;
    
    // CRITICAL: Clear timer and move the snapshot to in-flight persistence so a
    // worker crash during fetch retries the batch instead of losing it.
    if (queue.timer) {
        clearTimeout(queue.timer);
    }
    batchQueues.delete(key); // Remove waiting queue object after snapshot
    const flightId = `${key}::${++_flightSeq}`;
    inFlightBatches.set(flightId, {
        items: items,
        timer: null,
        webhook: webhook,
        extraParams: extraParams,
        maxWaitMs: 0,
        savedAt: Date.now(),
        _dueAt: Date.now() + BATCH_INFLIGHT_TIMEOUT_MS,
        _retryCount: retryCount
    });
    await persistBatchQueues();
    
    debugLog(`Flushing batch for ${key}: ${items.length} items`);
    
    // Create batch payload
    const batchPayload = {
        source: 'API Mirror Extension',
        batchSize: items.length,
        capturedAt: new Date().toISOString(),
        items: items
    };
    
    // Send batch (reuse forwardToWebhook logic but with batch payload)
    try {
        const startTime = Date.now();
        
        let customHeaders = {};
        if (webhook.headers) {
            if (typeof webhook.headers === 'string') {
                try {
                    customHeaders = JSON.parse(webhook.headers);
                } catch (e) {
                    console.warn('[API Mirror] Failed to parse webhook headers:', e);
                }
            } else if (typeof webhook.headers === 'object') {
                customHeaders = webhook.headers;
            }
        }
        
        const headers = {
            'Content-Type': 'application/json',
            'Accept': 'application/json',
            'X-API-Mirror-Batch': 'true',
            ...customHeaders
        };
        
        // CRITICAL: Use safe JSON stringify to prevent blocking
        const bodyString = safeJSONStringify(batchPayload);
        
        // Merge API-rule level extraParams into URL query (see appendExtraParams)
        const finalUrl = appendExtraParams(webhook.url, extraParams);
        
        const response = await fetchWithTimeout(finalUrl, {
            method: 'POST',
            headers: headers,
            body: bodyString,
            mode: 'cors'
        }, 30000); // 30 second timeout
        
        const duration = Date.now() - startTime;
        
        if (!response.ok) {
            // Single failure entry is written by the catch block below
            const httpError = new Error(`Server responded with status: ${response.status}`);
            httpError.httpStatus = response.status;
            httpError.duration = duration;
            throw httpError;
        }
        
        inFlightBatches.delete(flightId);
        scheduleBatchPersist();
        logDelivery(webhook.name || webhook.url, webhook.url, `Batch (${items.length} items)`, response.status, duration, true);
        debugLog(`Successfully sent batch to ${webhook.name || webhook.url}`);
        
    } catch (error) {
        console.error('[API Mirror] Failed to send batch:', error);
        logDelivery(webhook.name || webhook.url, webhook.url, `Batch (${items.length} items)`, error.httpStatus || 0, error.duration || 0, false, error.message);
        
        // The send attempt is finished — either schedule a retry or drop it.
        inFlightBatches.delete(flightId);
        const isRetryable = error instanceof TypeError || error.message.includes('timeout');
        if (isRetryable && retryCount < 2) {
            // Merge with any new items that arrived during the failed send
            const existingQueue = batchQueues.get(key);
            let mergedItems = existingQueue
                ? [...items, ...existingQueue.items]
                : items;

            // CRITICAL: Hard cap to prevent unbounded memory growth when webhook
            // is persistently failing under high traffic. Drop oldest items first
            // (FIFO) — newest data is most valuable for monitoring, and oldest
            // items have already been retried.
            const droppedCount = mergedItems.length > BATCH_HARD_CAP
                ? mergedItems.length - BATCH_HARD_CAP : 0;
            if (droppedCount > 0) {
                mergedItems = mergedItems.slice(-BATCH_HARD_CAP);
                console.warn(`[API Mirror] Batch queue overflow for ${key}: dropped ${droppedCount} oldest items (cap=${BATCH_HARD_CAP})`);
            }

            if (existingQueue && existingQueue.timer) {
                clearTimeout(existingQueue.timer);
            }
            const retryQueue = {
                items: mergedItems,
                timer: null,
                webhook: webhook,
                // Preserve extraParams across retries — otherwise the retry
                // flushBatch would drop the query params.
                extraParams: (existingQueue && existingQueue.extraParams) || extraParams || null,
                maxWaitMs: 3000, // matches the retry delay below
                savedAt: Date.now(),
                _dueAt: Date.now() + 3000,
                _retryCount: retryCount + 1
            };
            batchQueues.set(key, retryQueue);
            retryQueue.timer = setTimeout(() => {
                flushBatch(key, webhook).catch(err => {
                    console.error('[API Mirror] Batch retry failed:', err.message);
                });
            }, 3000); // retry after 3s
            scheduleBatchPersist();
            debugLog(`Batch re-queued for retry (${retryCount + 1}/2):`, key, `${mergedItems.length} items`);
        } else {
            scheduleBatchPersist();
        }
    }
}

// Check if migration is needed
function needsMigration(config) {
    // No migration needed if configVersion exists and is 2
    if (config.configVersion === 2) {
        return false;
    }

    // Inspect every site/API — a legacy forwardTo field can appear anywhere,
    // not only on the first API of the first site.
    if (config.sites && Array.isArray(config.sites)) {
        return config.sites.some(site =>
            site && Array.isArray(site.apis) &&
            site.apis.some(api => api && api.forwardTo !== undefined)
        );
    }

    return false;
}

// ============================================================================
// Dynamic Content Scripts Registration
// ============================================================================

// CRITICAL: Mutex lock to prevent concurrent registration
// Fixes race condition when multiple config updates happen quickly
let isRegisteringScripts = false;
let registrationPending = false;

/**
 * Check if we have host permissions for a specific domain
 * @param {string} domain - Domain to check permissions for
 * @returns {Promise<boolean>} - True if permission exists, false otherwise
 */
async function hasHostPermissions(domain) {
    try {
        const host = normalizeHost(domain);
        if (!host) return false;

        const origins = [
            `*://${host}/*`
        ];
        
        // Check if we already have permission
        const hasPermission = await chrome.permissions.contains({ origins });
        if (hasPermission) {
            debugLog(`Already have permission for: ${host}`);
            return true;
        }
        
        // Also check with wildcard subdomain
        const originsWithWildcard = [
            `*://${host}/*`,
            `*://*.${host}/*`
        ];
        
        const hasWildcardPermission = await chrome.permissions.contains({ origins: originsWithWildcard });
        return hasWildcardPermission;
    } catch (error) {
        debugLog(`Failed to check permission for ${domain}:`, error.message);
        return false;
    }
}

/**
 * Register content scripts dynamically for a specific site
 * @param {Object} site - Site configuration object with domain and enabled status
 */
async function registerContentScriptsForSite(site) {
    if (!site || !site.enabled || !site.domain) {
        debugLog(`Skipping registration for disabled or invalid site:`, site);
        return;
    }
    
    // CRITICAL: Only register if site has enabled API rules
    // This prevents unnecessary script injection
    const hasEnabledAPIs = site.apis && site.apis.some(api => api.enabled);
    if (!hasEnabledAPIs) {
        debugLog(`Skipping site ${site.domain} - no enabled API rules`);
        return;
    }
    
    const scriptId = `api-mirror-${site.id}`;
    
    try {
        // Build match patterns for the domain.
        // normalizeHost strips scheme, path, trailing dot and port — match patterns
        // cannot express ports, and a port in the pattern makes registration fail.
        const domain = normalizeHost(site.domain);

        // Validate domain format
        if (!domain || domain.includes(' ') || domain.length > 255) {
            console.error(`[API Mirror] Invalid domain format: ${domain}`);
            return;
        }
        
        // CRITICAL: Check permissions before registering scripts
        // We don't auto-request here because chrome.permissions.request() requires user gesture
        const hasPermission = await hasHostPermissions(domain);
        if (!hasPermission) {
            console.warn(`[API Mirror] No permission for ${domain} - user needs to grant access first`);
            console.warn(`[API Mirror] Please click the extension icon or visit extension settings to grant permission`);
            return;
        }
        
        // First, unregister if exists to avoid conflicts
        try {
            await chrome.scripting.unregisterContentScripts({ ids: [scriptId, `${scriptId}-bridge`] });
            debugLog(`Unregistered existing scripts: ${scriptId}`);
        } catch (e) {
            // Script doesn't exist, that's fine
            debugLog('No existing scripts to unregister');
        }
        
        // CRITICAL: Precise domain matching to minimize script injection
        // Only match the exact domain, not all subdomains
        const matchPatterns = [
            `*://${domain}/*`
        ];
        
        // Only add wildcard subdomain pattern for registrable root domains
        // (e.g. example.com or example.co.uk), not for subdomains such as api.example.com.
        if (isRootDomain(domain)) {
            matchPatterns.push(`*://*.${domain}/*`);
        }
        // If it's already a subdomain like "api.example.com", only match that specific subdomain
        
        debugLog(`Registering content scripts for: ${domain}`);
        debugLog(`Match patterns:`, matchPatterns);
        
        // Register main world script (for API interception)
        await chrome.scripting.registerContentScripts([{
            id: scriptId,
            matches: matchPatterns,
            js: ['content-main.js'],
            runAt: 'document_start',
            allFrames: false,
            world: 'MAIN'
        }]);
        
        // Register isolated world script (for bridge communication)
        await chrome.scripting.registerContentScripts([{
            id: `${scriptId}-bridge`,
            matches: matchPatterns,
            js: ['content-bridge.js'],
            runAt: 'document_start',
            allFrames: false
        }]);
        
        debugLog(`✅ Registered content scripts for: ${site.name} (${domain})`);
        
    } catch (error) {
        console.error(`[API Mirror] ❌ Failed to register content scripts for ${site.domain}:`, error);
        // Don't rethrow - allow other sites to register even if one fails
    }
}

/**
 * Register content scripts for all enabled sites in the configuration
 */
async function registerAllContentScripts() {
    // CRITICAL: Mutex lock to prevent concurrent calls
    if (isRegisteringScripts) {
        registrationPending = true;
        debugLog('Script registration already in progress, queued a follow-up pass');
        return;
    }
    
    isRegisteringScripts = true;
    
    try {
        // Get all site configurations from local storage
        const result = await chrome.storage.local.get(['sites']);
        const sites = result.sites || [];
        
        // Clear all existing registrations first
        try {
            await chrome.scripting.unregisterContentScripts();
            debugLog('Cleared all existing content script registrations');
        } catch (e) {
            debugLog('No existing scripts to clear');
        }
        
        // Register content scripts for each enabled site
        let registeredCount = 0;
        for (const site of sites) {
            if (site.enabled) {
                await registerContentScriptsForSite(site);
                registeredCount++;
            }
        }
        
        debugLog(`🚀 Registered content scripts for ${registeredCount} site(s)`);
        
    } catch (error) {
        console.error('[API Mirror] Error registering content scripts:', error);
    } finally {
        // CRITICAL: Always release the lock
        isRegisteringScripts = false;
        if (registrationPending) {
            registrationPending = false;
            registerAllContentScripts();
        }
    }
}

/**
 * Reload all tabs matching the site domain
 * @param {string} domain - Domain to match (e.g., "example.com")
 */
async function reloadTabsForDomain(domain) {
    try {
        // CRITICAL: Validate input
        if (!domain || typeof domain !== 'string') {
            console.warn('[API Mirror] Invalid domain for tab reload:', domain);
            return;
        }
        
        const cleanDomain = normalizeHost(domain);
        
        // Validate cleaned domain
        if (!cleanDomain || cleanDomain.length > 255) {
            console.warn('[API Mirror] Invalid cleaned domain:', cleanDomain);
            return;
        }
        
        // Query tabs matching this domain
        const tabs = await chrome.tabs.query({
            url: [
                `*://${cleanDomain}/*`,
                `*://*.${cleanDomain}/*`
            ]
        });
        
        if (tabs.length > 0) {
            debugLog(`Reloading ${tabs.length} tab(s) for domain: ${cleanDomain}`);
            
            // CRITICAL: Reload tabs in parallel for better performance
            const reloadPromises = tabs.map(tab => 
                chrome.tabs.reload(tab.id).catch(e => {
                    debugLog(`Could not reload tab ${tab.id}:`, e.message);
                })
            );
            
            await Promise.allSettled(reloadPromises);
            
            debugLog(`♻️ Reloaded ${tabs.length} tab(s) for: ${cleanDomain}`);
        }
        
    } catch (error) {
        console.error('[API Mirror] Error reloading tabs:', error);
    }
}

// ============================================================================
// Initialization
// ============================================================================

// Initialize configuration
chrome.runtime.onInstalled.addListener(async () => {
    debugLog("Extension installed/updated");
    
    // Check if configuration already exists in local storage
    const result = await chrome.storage.local.get(['webhooks', 'sites', 'savedWebhooks', 'configVersion']);
    const syncResult = await chrome.storage.sync.get(['globalConfig']);
    
    if (!result.webhooks && !result.savedWebhooks && !result.sites) {
            // First installation, use default configuration (V2 format)
            // Start with empty configuration - user adds sites as needed
            const defaultV2 = {
                savedWebhooks: [],
                sites: [],
                globalConfig: DEFAULT_CONFIG.globalConfig,
                configVersion: 2
            };
            
            // Save to local storage (large data)
            await chrome.storage.local.set({
                savedWebhooks: defaultV2.savedWebhooks,
                webhooks: defaultV2.savedWebhooks,
                sites: defaultV2.sites,
                configVersion: defaultV2.configVersion
            });
            
            // Save to sync storage (small data)
            await chrome.storage.sync.set({
                globalConfig: defaultV2.globalConfig
            });
            
            debugLog("Initialized with empty V2 config - dynamic content scripts enabled");
        } else if (needsMigration(result)) {
            // Migration needed
            const migratedConfig = migrateConfigToV2(result);
            // Save to local storage
            await chrome.storage.local.set({
                savedWebhooks: migratedConfig.savedWebhooks,
                webhooks: migratedConfig.savedWebhooks,
                sites: migratedConfig.sites,
                configVersion: migratedConfig.configVersion
            });
            // Save to sync storage
            await chrome.storage.sync.set({
                globalConfig: migratedConfig.globalConfig
            });
            debugLog("Config migrated to V2");
    } else if (result.savedWebhooks) {
        debugLog("Using existing V2 config");
    } else {
        debugLog("Using existing config");
    }
    
    // Initialize statistics and logs if not present
    chrome.storage.local.get(['captureStats', 'deliveryLogs'], (result) => {
        const updates = {};
        
        if (!result.captureStats) {
            updates.captureStats = {
                totalCount: 0,
                lastCaptureTime: null,
                siteStats: {}
            };
        }
        
        if (!result.deliveryLogs) {
            updates.deliveryLogs = [];
        }
        
        if (Object.keys(updates).length > 0) {
            chrome.storage.local.set(updates);
        }
    });
    
    // Register content scripts for all enabled sites
    await registerAllContentScripts();
});

// On startup, register content scripts
chrome.runtime.onStartup.addListener(async () => {
    debugLog("Extension startup");
    await registerAllContentScripts();
});

// Dynamic registered scripts depend on host permissions, so re-sync whenever the
// user grants or revokes access from Chrome's site controls as well.
if (chrome.permissions && chrome.permissions.onAdded) {
    chrome.permissions.onAdded.addListener(() => {
        registerAllContentScripts();
    });
    chrome.permissions.onRemoved.addListener(() => {
        registerAllContentScripts();
    });
}

// Unified message listener
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (!message || typeof message !== 'object') return;

    // Handle captured API data
    if (message.type === 'API_CAPTURED') {
        handleCapturedAPI(message.data, sendResponse);
        return true;
    }
    
    // Get statistics
    if (message.type === 'GET_STATS') {
        // Serve from in-memory accumulator if available (avoids reading stale storage)
        if (_pendingStats !== null) {
            sendResponse({ stats: _pendingStats });
            return;
        }
        chrome.storage.local.get(['captureStats'], (result) => {
            if (chrome.runtime.lastError) {
                console.error('[API Mirror] GET_STATS error:', chrome.runtime.lastError.message);
                sendResponse({ stats: { totalCount: 0, siteStats: {} } });
                return;
            }
            sendResponse({ stats: result.captureStats || { totalCount: 0, siteStats: {} } });
        });
        return true;
    }
    
    // Clear statistics — also wipes daily buckets
    if (message.type === 'CLEAR_STATS') {
        // Reset in-memory accumulator and persist immediately
        _pendingStats = { totalCount: 0, lastCaptureTime: null, siteStats: {}, dailyStats: {} };
        _statsDirty = true;
        flushStatsNow();
        updateBadge(0);
        sendResponse({ success: true });
        return true;
    }

    // Get aggregated stats for a time period: 'today' | '7d' | '30d' | 'all'
    if (message.type === 'GET_PERIOD_STATS') {
        const period = message.period || 'all';
        const respond = (stats) => {
            const result = computePeriodStats(stats, period);
            // Echo back full siteStats so the UI can show per-API breakdown for 'all'
            // and use lastTime to filter active APIs for time-bound periods.
            result.siteStats = stats?.siteStats || {};
            result.lastCaptureTime = stats?.lastCaptureTime || null;
            sendResponse(result);
        };
        if (_pendingStats !== null) {
            respond(_pendingStats);
            return;
        }
        chrome.storage.local.get(['captureStats'], (result) => {
            if (chrome.runtime.lastError) {
                console.error('[API Mirror] GET_PERIOD_STATS error:', chrome.runtime.lastError.message);
                sendResponse({ total: 0, sites: {}, siteStats: {}, lastCaptureTime: null });
                return;
            }
            respond(result.captureStats || { totalCount: 0, siteStats: {}, dailyStats: {} });
        });
        return true;
    }
    
    // Get complete configuration
    if (message.type === 'GET_CONFIG') {
        chrome.storage.local.get(['webhooks', 'savedWebhooks', 'sites', 'configVersion'], (localResult) => {
            if (chrome.runtime.lastError) {
                console.error('[API Mirror] GET_CONFIG local error:', chrome.runtime.lastError.message);
                sendResponse({ config: DEFAULT_CONFIG });
                return;
            }
            
            chrome.storage.sync.get(['globalConfig'], (syncResult) => {
                if (chrome.runtime.lastError) {
                    console.error('[API Mirror] GET_CONFIG sync error:', chrome.runtime.lastError.message);
                }
                
                // Compatible with old and new formats
                const webhooks = localResult.savedWebhooks || localResult.webhooks || [];
                
                sendResponse({ 
                    config: {
                        savedWebhooks: webhooks,
                        webhooks: webhooks, // Compatible with old code
                        sites: localResult.sites || [],
                        globalConfig: syncResult.globalConfig || DEFAULT_CONFIG.globalConfig,
                        configVersion: localResult.configVersion || 1
                    }
                });
            });
        });
        return true;
    }
    
    // Update configuration
    if (message.type === 'UPDATE_CONFIG') {
        const config = message.config;
        
        // CRITICAL: Use async IIFE to properly handle async operations
        // chrome.storage callbacks should NOT be async functions
        (async () => {
            try {
                // Save to local storage (large data)
                await new Promise((resolve, reject) => {
                    chrome.storage.local.set({ 
                        savedWebhooks: config.savedWebhooks || config.webhooks,
                        webhooks: config.savedWebhooks || config.webhooks, // Maintain compatibility
                        sites: config.sites,
                        configVersion: 2
                    }, () => {
                        if (chrome.runtime.lastError) {
                            reject(new Error(chrome.runtime.lastError.message));
                        } else {
                            resolve();
                        }
                    });
                });
                
                // Save to sync storage (small data)
                await new Promise((resolve, reject) => {
                    chrome.storage.sync.set({
                        globalConfig: config.globalConfig
                    }, () => {
                        if (chrome.runtime.lastError) {
                            console.warn('[API Mirror] Sync storage failed:', chrome.runtime.lastError.message);
                            // Don't reject - sync is optional
                        }
                        resolve();
                    });
                });
                
                // Re-register content scripts for all enabled sites
                await registerAllContentScripts();
                
                // Check which sites don't have permissions
                const sitesNeedingPermission = [];
                for (const site of config.sites) {
                    if (site && site.enabled && site.domain) {
                        const domain = normalizeHost(site.domain);
                        if (!domain) continue;
                        const hasPermission = await hasHostPermissions(domain);
                        if (!hasPermission) {
                            sitesNeedingPermission.push(domain);
                        }
                    }
                }

                // Same check for webhook hosts (saved library + inline targets):
                // without host permission the delivery POST is subject to CORS.
                const webhooksNeedingPermission = [];
                const checkedWebhookHosts = new Set();
                const checkWebhookHost = async (url) => {
                    if (!url) return;
                    let host = '';
                    try { host = new URL(url).hostname.toLowerCase(); } catch (_) { return; }
                    if (!host || checkedWebhookHosts.has(host)) return;
                    checkedWebhookHosts.add(host);
                    try {
                        const ok = await chrome.permissions.contains({ origins: [`*://${host}/*`] });
                        if (!ok) webhooksNeedingPermission.push(host);
                    } catch (_) {}
                };
                for (const webhook of (config.savedWebhooks || config.webhooks || [])) {
                    if (webhook && webhook.url) await checkWebhookHost(webhook.url);
                }
                for (const site of config.sites || []) {
                    for (const api of (site && site.apis) || []) {
                        for (const target of (api && api.webhooks) || []) {
                            if (target && target.type === 'inline' && target.url) {
                                await checkWebhookHost(target.url);
                            }
                        }
                    }
                }
                
                // CRITICAL: Reload tabs in parallel instead of serial for better performance
                // Use Promise.allSettled to not fail entire operation if one reload fails
                const reloadPromises = config.sites
                    .filter(site => site && site.enabled && site.domain)
                    .map(site => reloadTabsForDomain(site.domain));
                
                if (reloadPromises.length > 0) {
                    const results = await Promise.allSettled(reloadPromises);
                    const failedCount = results.filter(r => r.status === 'rejected').length;
                    if (failedCount > 0) {
                        console.warn(`[API Mirror] Failed to reload ${failedCount} domain(s)`);
                    }
                }
                
                // Invalidate config cache after update
                invalidateConfigCache();
                
                sendResponse({ 
                    success: true,
                    sitesNeedingPermission: sitesNeedingPermission,
                    webhooksNeedingPermission: webhooksNeedingPermission
                });
            } catch (error) {
                console.error('[API Mirror] UPDATE_CONFIG error:', error);
                sendResponse({ success: false, error: error.message });
            }
        })();
        
        return true; // Keep message channel open for async response
    }
    
    // Get site configuration for current domain (used by content script)
    if (message.type === 'GET_SITE_CONFIG') {
        const domain = message.domain;
        (async () => {
            try {
                const config = await getCachedConfig();
                const sites = config.sites || [];
                const siteConfig = sites.find(s => matchDomain(s.domain, domain) && s.enabled);
                sendResponse({ 
                    siteConfig: siteConfig || null,
                    globalConfig: config.globalConfig || DEFAULT_CONFIG.globalConfig
                });
            } catch (err) {
                console.error('[API Mirror] GET_SITE_CONFIG error:', err.message);
                sendResponse({ siteConfig: null, globalConfig: DEFAULT_CONFIG.globalConfig });
            }
        })();
        return true;
    }
    
    // Get delivery logs
    if (message.type === 'GET_LOGS') {
        if (_pendingLogs !== null) {
            sendResponse({ logs: _pendingLogs });
            return;
        }
        chrome.storage.local.get(['deliveryLogs'], (result) => {
            if (chrome.runtime.lastError) {
                console.error('[API Mirror] GET_LOGS error:', chrome.runtime.lastError.message);
                sendResponse({ logs: [] });
                return;
            }
            sendResponse({ logs: result.deliveryLogs || [] });
        });
        return true;
    }

    // Clear delivery logs
    if (message.type === 'CLEAR_LOGS') {
        // Reset in-memory accumulator and persist immediately
        _pendingLogs = [];
        _statsDirty = true;
        flushStatsNow();
        sendResponse({ success: true });
        return true;
    }

    // Drop in-memory stats/log accumulators after an import replaced storage.
    if (message.type === 'RELOAD_STATS') {
        if (_statsFlushTimer) {
            clearTimeout(_statsFlushTimer);
            _statsFlushTimer = null;
        }
        _pendingStats = null;
        _pendingLogs = null;
        _statsSeedPromise = null;
        _logsSeedPromise = null;
        _statsDirty = false;
        sendResponse({ success: true });
        return true;
    }

    // Handle captured API data
});

// Handle captured API data
async function handleCapturedAPI(capturedData, sendResponse) {
    try {
        // CRITICAL: Validate input data
        if (!capturedData || typeof capturedData !== 'object') {
            sendResponse({ success: false, message: 'Invalid captured data' });
            return;
        }
        
        if (!capturedData.domain || !capturedData.url || !capturedData.method) {
            sendResponse({ success: false, message: 'Missing required fields in captured data' });
            return;
        }
        
        // Get configuration from cache (avoids repeated storage I/O)
        const config = await getCachedConfig();
        
        if (!config.globalConfig || !config.globalConfig.enableMonitoring) {
            sendResponse({ success: false, message: 'Monitoring disabled' });
            return;
        }
        
        // Validate sites array
        if (!config.sites || !Array.isArray(config.sites)) {
            sendResponse({ success: false, message: 'Invalid configuration' });
            return;
        }
        
        // Find site and API configuration for this domain
        const site = config.sites.find(s => 
            s && s.domain && matchDomain(s.domain, capturedData.domain) && s.enabled
        );
        
        if (!site) {
            sendResponse({ success: false, message: 'Site not configured' });
            return;
        }
        
        const api = site.apis.find(a => {
            if (!a.enabled) return false;
            if (!matchURL(capturedData.url, a.pattern, a.matchType)) return false;
            // CRITICAL: Must also check httpMethods — mirrors content-main.js getMatchingAPIConfig
            // Without this, overlapping URL patterns with different method filters pick wrong webhook
            if (a.httpMethods && a.httpMethods.length > 0) {
                const methodUpper = (capturedData.method || 'GET').toUpperCase();
                if (!a.httpMethods.includes(methodUpper)) return false;
            }
            return true;
        });
        
        if (!api) {
            sendResponse({ success: false, message: 'API not configured' });
            return;
        }
        
        // Compatible with old and new formats: webhooks or forwardTo
        const webhooksConfig = api.webhooks || api.forwardTo;
        
        if (!webhooksConfig || webhooksConfig.length === 0) {
            sendResponse({ success: false, message: 'API not configured for forwarding' });
            return;
        }
        
        // Update statistics and persist before any network wait
        await updateStats(capturedData);
        flushStatsNow();
        
        // Forward to multiple webhooks in parallel
        // NOTE: `api.extraParams` (API-rule level user-defined static params) is
        // threaded down here so downstream forwarders can merge it into the
        // final webhook URL query string.
        const allWebhooks = config.savedWebhooks || config.webhooks || [];
        const apiExtraParams = (api && api.extraParams && typeof api.extraParams === 'object')
            ? api.extraParams
            : null;
        const result = await forwardToMultipleWebhooks(capturedData, webhooksConfig, allWebhooks, apiExtraParams);
        
        sendResponse({ 
            success: result.successCount > 0 || result.failCount === 0,
            forwarded: result.successCount,
            failed: result.failCount
        });
    } catch (error) {
        console.error('[API Mirror] Error handling captured API:', error);
        sendResponse({ success: false, error: error.message });
    } finally {
        // Persist stats/logs at the event boundary instead of waiting for the
        // debounce timer, shrinking the data-loss window if the worker is killed.
        flushStatsNow();
    }
}

// Domain matching function - supports both with and without protocol
// Examples: "example.com" or "https://example.com" both match "example.com"
//
// Host permissions and content-script match patterns cannot express a port, so
// ports are stripped here as well: "localhost:3000" matches "localhost".
function matchDomain(configuredDomain, currentDomain) {
    const configured = normalizeHost(configuredDomain);
    const current = normalizeHost(currentDomain);
    if (!configured || !current || configured.length > 255) {
        return false;
    }

    // Compare: exact match OR subdomain match for root domains
    // e.g. configured "example.com" matches current "api.example.com"
    if (configured === current) return true;

    // Subdomain match: currentDomain must end with ".configured"
    // Only allow when configured domain is a root domain (e.g. example.com,
    // example.co.uk). Mirrors registerContentScriptsForSite's match patterns.
    if (isRootDomain(configured) && current.endsWith('.' + configured)) {
        return true;
    }

    return false;
}

/**
 * Normalise a configured or reported hostname so comparisons are stable:
 * lower-case, no scheme, no userinfo, no path/query/hash, no port.
 * @param {string} input
 * @returns {string}
 */
function normalizeHost(input) {
    if (!input || typeof input !== 'string') return '';
    let host = input.trim().toLowerCase();

    // Strip scheme
    host = host.replace(/^[a-z][a-z0-9+.-]*:\/\//, '');
    // Strip userinfo
    const at = host.lastIndexOf('@');
    if (at !== -1) host = host.slice(at + 1);
    // Strip path / query / hash
    host = host.split('/')[0].split('?')[0].split('#')[0];

    // Strip port — IPv6 literals keep their brackets ("[::1]:8080" -> "[::1]")
    if (host.startsWith('[')) {
        const end = host.indexOf(']');
        if (end !== -1) host = host.slice(0, end + 1);
    } else {
        const colon = host.indexOf(':');
        if (colon !== -1) host = host.slice(0, colon);
    }

    // Trailing dot ("example.com." is the same host as "example.com")
    return host.replace(/\.$/, '');
}

// True for registrable root domains where a subdomain wildcard is appropriate.
// Covers plain two-part domains and common multi-part public suffixes; IP
// literals, localhost and deeper subdomains stay exact-match only.
function isRootDomain(domain) {
    if (!domain || typeof domain !== 'string') return false;
    if (domain.startsWith('[')) return false; // IPv6 literal
    if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(domain)) return false; // IPv4
    const parts = domain.split('.');
    if (parts.length === 2) return true;
    if (parts.length === 3) {
        const suffix = parts.slice(1).join('.');
        const multiPartSuffixes = new Set([
            'co.uk', 'org.uk', 'ac.uk', 'gov.uk',
            'co.jp', 'ne.jp', 'or.jp',
            'com.cn', 'net.cn', 'org.cn', 'gov.cn',
            'com.hk', 'com.tw', 'com.au', 'net.au', 'org.au',
            'co.nz', 'co.kr', 'com.sg', 'com.my', 'com.vn',
            'co.in', 'com.br', 'com.mx', 'co.za', 'com.tr',
            'com.ar', 'com.co', 'com.pe', 'com.ph', 'com.id',
            'co.id', 'com.pk', 'com.eg', 'com.sa', 'com.ua',
            'com.pl', 'co.il', 'co.th'
        ]);
        return multiPartSuffixes.has(suffix);
    }
    return false;
}

// URL matching function with support for multiple match types
// Supports: exact, contains, startsWith, regex patterns
// CRITICAL: Includes ReDoS protection for regex patterns
function matchURL(url, pattern, matchType) {
    if (!url || !pattern || typeof url !== 'string' || typeof pattern !== 'string') return false;

    // Patterns may be paths ("/api/users") or absolute URLs. Compare against both,
    // otherwise a path pattern never matches an absolute capture URL.
    let pathname = '';
    try { pathname = new URL(url).pathname; } catch (_) {}

    switch (matchType) {
        case 'exact':
            // Strip query string to match content-main.js behavior
            return url.split('?')[0] === pattern || (!!pathname && pathname === pattern);
        case 'contains':
            return url.includes(pattern);
        case 'regex':
            try {
                // CRITICAL: ReDoS protection - limit input lengths
                if (!pattern || !url || pattern.length > 500 || url.length > 10000) {
                    return false;
                }
                
                // CRITICAL: Detect dangerous patterns
                if (pattern.includes('(.*)*') || pattern.includes('(.+)+') || 
                    pattern.includes('(.*)+') || pattern.includes('(.+)*')) {
                    console.warn('[API Mirror] Dangerous regex pattern detected, rejecting:', pattern);
                    return false;
                }
                
                const regex = new RegExp(pattern);
                return regex.test(url);
            } catch (e) {
                // Invalid regex pattern, return false to avoid breaking
                debugLog('Invalid regex pattern:', pattern, e.message);
                return false;
            }
        case 'startsWith':
            return url.startsWith(pattern) || (!!pathname && pathname.startsWith(pattern));
        default:
            // Default to contains for backward compatibility
            return url.includes(pattern);
    }
}

// Update statistics — uses in-memory accumulator to prevent storage I/O race conditions
async function updateStats(capturedData) {
    // CRITICAL: Validate input
    if (!capturedData || !capturedData.domain || !capturedData.url) {
        return;
    }

    // If in-memory accumulator is empty, seed it from storage once.
    // Uses promise lock to prevent thundering-herd: concurrent calls share one read.
    if (_pendingStats === null) {
        if (!_statsSeedPromise) {
            _statsSeedPromise = new Promise((resolve) => {
                chrome.storage.local.get(['captureStats'], (result) => {
                    if (_pendingStats === null) {
                        _pendingStats = result.captureStats || { totalCount: 0, siteStats: {}, dailyStats: {} };
                        // Backfill dailyStats for older installs that don't have it
                        if (!_pendingStats.dailyStats) _pendingStats.dailyStats = {};
                        // Restore badge from today's bucket on service worker wake-up
                        const todayBucket = _pendingStats.dailyStats[getDayKey()];
                        updateBadge(todayBucket ? todayBucket.total : 0);
                    }
                    _statsSeedPromise = null;
                    resolve();
                });
            });
        }
        await _statsSeedPromise;
    }

    const stats = _pendingStats;

    // Limit: Maximum 20 sites, 100 APIs per site to prevent unbounded growth
    const MAX_SITES = 20;
    const MAX_APIS_PER_SITE = 100;

    // Update total count
    stats.totalCount = (stats.totalCount || 0) + 1;
    stats.lastCaptureTime = capturedData.timestamp || new Date().toISOString();

    // Update per-site statistics
    const domain = capturedData.domain;
    if (!stats.siteStats[domain]) {
        const siteCount = Object.keys(stats.siteStats).length;
        if (siteCount >= MAX_SITES) {
            let oldestDomain = null;
            let oldestTime = Date.now();
            for (const [d, siteData] of Object.entries(stats.siteStats)) {
                const siteTime = new Date(siteData.lastTime).getTime();
                if (siteTime < oldestTime) { oldestTime = siteTime; oldestDomain = d; }
            }
            if (oldestDomain) delete stats.siteStats[oldestDomain];
        }
        stats.siteStats[domain] = { count: 0, lastTime: null, apis: {} };
    }
    stats.siteStats[domain].count++;
    stats.siteStats[domain].lastTime = capturedData.timestamp || new Date().toISOString();

    // Update per-API statistics — normalize path to strip dynamic IDs (digits-only segments)
    // e.g. /api/user/12345 → /api/user/{id}  prevents unbounded key growth
    const rawPath = (capturedData.url || '').split('?')[0] || capturedData.url;
    const apiUrl = rawPath.replace(/\/\d+(?=\/|$)/g, '/{id}');

    if (!stats.siteStats[domain].apis[apiUrl]) {
        const apiCount = Object.keys(stats.siteStats[domain].apis).length;
        if (apiCount >= MAX_APIS_PER_SITE) {
            let leastUsedApi = null;
            let minCount = Infinity;
            for (const [url, apiData] of Object.entries(stats.siteStats[domain].apis)) {
                if (apiData.count < minCount) { minCount = apiData.count; leastUsedApi = url; }
            }
            if (leastUsedApi) delete stats.siteStats[domain].apis[leastUsedApi];
        }
        stats.siteStats[domain].apis[apiUrl] = { count: 0, lastTime: null, method: capturedData.method };
    }
    stats.siteStats[domain].apis[apiUrl].count++;
    stats.siteStats[domain].apis[apiUrl].lastTime = capturedData.timestamp;

    // ━━━━━━━━━━ Daily bucket: rolling 31-day counter window ━━━━━━━━━━
    // Stores per-day aggregates (total + per-site count) so the UI can compute
    // "today / last 7 days / last 30 days" without storing per-event details.
    // Storage cost: a few bytes per day regardless of traffic volume.
    if (!stats.dailyStats) stats.dailyStats = {};
    const today = getDayKey(); // local YYYY-MM-DD
    let bucket = stats.dailyStats[today];
    if (!bucket) {
        bucket = { total: 0, sites: {} };
        stats.dailyStats[today] = bucket;
        // Lazy prune: drop buckets older than 31 days when a new bucket is created
        pruneDailyBuckets(stats.dailyStats, MAX_DAILY_BUCKETS);
    }
    bucket.total++;
    bucket.sites[domain] = (bucket.sites[domain] || 0) + 1;

    // Update extension icon badge with today's capture count
    updateBadge(bucket.total);

    // Mark dirty and schedule a deferred flush — no immediate storage write
    _statsDirty = true;
    _scheduleStatsFlush();
}

// Rolling window for daily statistics: 31 days covers "last 30 days" with 1 day buffer
const MAX_DAILY_BUCKETS = 31;

// Update extension icon badge with today's capture count.
// Shows compact text: numbers < 10000 as-is, 10k+ as "10k+", etc. Empty string hides badge.
function updateBadge(count) {
    const text = count > 0
        ? (count >= 10000 ? Math.floor(count / 1000) + 'k+' : String(count))
        : '';
    chrome.action.setBadgeText({ text });
    chrome.action.setBadgeBackgroundColor({ color: '#2563eb' });
}

// Generate a local-date key in YYYY-MM-DD format for the given timestamp (default: now).
// Uses 'sv-SE' locale which produces ISO-8601 date strings; sortable lexicographically.
function getDayKey(timestamp) {
    const d = timestamp ? new Date(timestamp) : new Date();
    return d.toLocaleDateString('sv-SE');
}

// Drop oldest buckets (FIFO) when count exceeds limit. Keys are sortable strings.
function pruneDailyBuckets(dailyStats, maxBuckets) {
    const keys = Object.keys(dailyStats);
    if (keys.length <= maxBuckets) return;
    keys.sort(); // ascending: oldest first
    while (keys.length > maxBuckets) {
        delete dailyStats[keys.shift()];
    }
}

// Compute aggregated stats for a time period.
// period: 'today' | '7d' | '30d' | 'all'
// Returns { total, sites: { domain: count } } — sites includes top counts for the window.
function computePeriodStats(stats, period) {
    if (!stats) return { total: 0, sites: {} };

    if (period === 'all') {
        const sites = {};
        for (const [domain, data] of Object.entries(stats.siteStats || {})) {
            sites[domain] = data.count || 0;
        }
        return { total: stats.totalCount || 0, sites };
    }

    const days = period === 'today' ? 1 : period === '7d' ? 7 : 30;
    // Cutoff key: any bucket with key >= cutoff is in window
    const cutoffMs = Date.now() - (days - 1) * 86400000;
    const cutoffKey = getDayKey(cutoffMs);

    let total = 0;
    const sites = {};
    const dailyStats = stats.dailyStats || {};
    for (const [day, bucket] of Object.entries(dailyStats)) {
        if (day < cutoffKey) continue;
        total += bucket.total || 0;
        for (const [d, c] of Object.entries(bucket.sites || {})) {
            sites[d] = (sites[d] || 0) + c;
        }
    }
    return { total, sites };
}

// Forward captured data to multiple webhooks in parallel
// Supports both inline (temporary) and reference (saved) webhook types
// Returns { successCount, failCount } for accurate status reporting
//
// @param apiExtraParams  Optional key/value object from the matching API rule's
//                        `extraParams` field. Will be merged into every outgoing
//                        webhook URL's query string.
async function forwardToMultipleWebhooks(capturedData, webhooksConfig, allWebhooks, apiExtraParams = null) {
    // Filter out disabled forwarding targets (enabled by default)
    const enabledTargets = webhooksConfig.filter(wc => 
        wc.enabled !== false
    );
    
    // Sort by order field if present (for backward compatibility with V1)
    if (enabledTargets.length > 0 && enabledTargets[0] && typeof enabledTargets[0].order === 'number') {
        enabledTargets.sort((a, b) => (a.order || 0) - (b.order || 0));
    }
    
    // Resolve webhook data for all targets first
    const tasks = [];
    for (let i = 0; i < enabledTargets.length; i++) {
        const webhookConfig = enabledTargets[i];
        let webhookData = null;
        
        // Determine type: inline or reference
        if (webhookConfig.type === 'inline') {
            webhookData = {
                id: `inline-${i}`,
                name: `Inline Config-${i+1}`,
                url: webhookConfig.url,
                headers: webhookConfig.headers || {},
                enabled: true,
                rateLimit: webhookConfig.rateLimit || null,
                batchMode: webhookConfig.batchMode || null
            };
        } else if (webhookConfig.type === 'reference' || webhookConfig.webhookId) {
            const webhookId = webhookConfig.webhookId;
            webhookData = allWebhooks.find(w => w.id === webhookId && w.enabled !== false);
            if (!webhookData) {
                console.warn(`[API Mirror] Webhook ${webhookId} not found or disabled`);
                continue;
            }
        } else {
            console.warn('[API Mirror] Unknown webhook config format:', webhookConfig);
            continue;
        }
        
        if (webhookData && webhookData.url) {
            // Check rate limit synchronously
            if (webhookData.rateLimit && isRateLimited(webhookData.id, webhookData.rateLimit)) {
                debugLog(`Rate limit exceeded for ${webhookData.name}, skipping`);
                continue;
            }
            tasks.push(webhookData);
        }
    }
    
    // Forward in parallel — prevents one slow webhook from blocking others
    let successCount = 0;
    let failCount = 0;
    
    if (tasks.length > 0) {
        const results = await Promise.allSettled(tasks.map(async (webhookData) => {
            if (webhookData.batchMode && webhookData.batchMode.enabled) {
                await processBatchOrSend(capturedData, webhookData, webhookData.batchMode, apiExtraParams);
            } else {
                await forwardToWebhook(capturedData, webhookData, 0, apiExtraParams);
            }
            debugLog(`Successfully forwarded to ${webhookData.name}`);
        }));
        
        for (const result of results) {
            if (result.status === 'fulfilled') {
                successCount++;
            } else {
                failCount++;
                console.error(`[API Mirror] Forward failed:`, result.reason?.message);
            }
        }
    }
    
    return { successCount, failCount };
}

// Forward to single webhook with automatic retry on network errors
// Retries up to 2 times with 1 second delay between attempts
//
// @param extraParams  Optional flat key/value object from the API rule's
//                     `extraParams` field. Merged into the final POST URL's
//                     query string via appendExtraParams().
async function forwardToWebhook(capturedData, webhook, retryCount = 0, extraParams = null) {
    if (!webhook.url || webhook.url.trim() === '') {
        return;
    }
    
    const MAX_RETRIES = 2;
    const RETRY_DELAY = 1000; // 1 second delay between retries
    const startTime = Date.now();
    
    try {
        // Construct webhook payload with all captured API data
        const payload = {
            source: 'API Mirror Extension',
            capturedAt: capturedData.timestamp,
            domain: capturedData.domain,
            url: capturedData.url,
            method: capturedData.method,
            status: capturedData.status,
            statusText: capturedData.statusText,
            requestHeaders: filterSensitiveHeaders(capturedData.requestHeaders || {}),
            responseHeaders: filterSensitiveHeaders(capturedData.responseHeaders || {}),
            requestBody: capturedData.requestBody || null,
            responseBody: capturedData.responseBody || null
        };

        // NOTE: Transform scripts were removed. MV3 forbids eval/new Function in
        // extension pages, so the previous implementation could never execute and
        // silently fell back to the original payload. A stored `transformScript`
        // field is now simply ignored — see README "Known limitations".
        
        // Parse custom headers from webhook config (handle both string and object)
        let customHeaders = {};
        if (webhook.headers) {
            if (typeof webhook.headers === 'string') {
                try {
                    customHeaders = JSON.parse(webhook.headers);
                } catch (e) {
                    console.warn('[API Mirror] Failed to parse webhook headers:', e);
                }
            } else if (typeof webhook.headers === 'object') {
                customHeaders = webhook.headers;
            }
        }
        
        const headers = {
            'Content-Type': 'application/json',
            'Accept': 'application/json',
            ...customHeaders  // Merge custom headers
        };
        
        // CRITICAL: Use safe JSON stringify to prevent blocking
        const bodyString = safeJSONStringify(payload);
        
        // Merge API-rule level `extraParams` into the webhook URL query string.
        // Delivery log still records the original webhook.url so users can
        // recognize their configured endpoint.
        const finalUrl = appendExtraParams(webhook.url, extraParams);
        
        const response = await fetchWithTimeout(finalUrl, {
            method: 'POST',
            headers: headers,
            body: bodyString,
            mode: 'cors'
        }, 30000); // 30 second timeout
        
        const duration = Date.now() - startTime;
        
        if (!response.ok) {
            // Do NOT log here — the catch block below logs exactly once, using the
            // real HTTP status attached to the error. Logging in both places produces
            // two entries per failed delivery (one with the status, one with 0).
            const httpError = new Error(`Server responded with status: ${response.status}`);
            httpError.httpStatus = response.status;
            throw httpError;
        }
        
        logDelivery(webhook.name || webhook.url, webhook.url, capturedData.url, response.status, duration, true);
        debugLog(`Successfully forwarded to ${webhook.name || webhook.url}`);
        
    } catch (error) {
        const duration = Date.now() - startTime;
        
        // Automatic retry for network errors and timeouts only
        // Server errors (4xx, 5xx) are not retried to avoid unnecessary traffic
        const isRetryable = error instanceof TypeError || error.message.includes('timeout');
        if (retryCount < MAX_RETRIES && isRetryable) {
            console.warn(`[API Mirror] Retry ${retryCount + 1}/${MAX_RETRIES} for ${webhook.name || webhook.url}`);
            await new Promise(resolve => setTimeout(resolve, RETRY_DELAY));
            return forwardToWebhook(capturedData, webhook, retryCount + 1, extraParams);
        }
        
        logDelivery(webhook.name || webhook.url, webhook.url, capturedData.url, error.httpStatus || 0, duration, false, error.message);
        throw error;
    }
}

// Log delivery result — uses in-memory accumulator to prevent storage I/O race conditions
// Uses promise lock pattern (same as updateStats) to prevent thundering-herd on seeding.
async function logDelivery(webhookName, webhookUrl, sourceUrl, status, duration, success, errorMsg = null) {
    const MAX_URL_LENGTH = 200;
    const truncateUrl = (url) => {
        if (!url || url.length <= MAX_URL_LENGTH) return url;
        return url.substring(0, MAX_URL_LENGTH) + '...[truncated]';
    };

    const newLog = {
        id: Date.now().toString() + Math.random().toString(36).substr(2, 5),
        timestamp: new Date().toISOString(),
        webhookName: webhookName,
        webhookUrl: truncateUrl(webhookUrl),
        sourceUrl: truncateUrl(sourceUrl),
        status: status,
        duration: duration,
        success: success,
        error: errorMsg ? String(errorMsg).substring(0, 500) : null
    };

    // If in-memory accumulator is empty, seed it from storage once.
    // Uses promise lock to prevent thundering-herd: concurrent calls share one read.
    if (_pendingLogs === null) {
        if (!_logsSeedPromise) {
            _logsSeedPromise = new Promise((resolve) => {
                chrome.storage.local.get(['deliveryLogs'], (result) => {
                    if (_pendingLogs === null) {
                        _pendingLogs = chrome.runtime.lastError ? [] : (result.deliveryLogs || []);
                    }
                    _logsSeedPromise = null;
                    resolve();
                });
            });
        }
        await _logsSeedPromise;
    }

    _pendingLogs.unshift(newLog);
    if (_pendingLogs.length > 50) _pendingLogs.length = 50;
    _statsDirty = true;
    flushStatsNow();
}

// Wake up suspended workers so queued batches are flushed on time instead of
// waiting for an unrelated event to restart the service worker.
chrome.alarms.onAlarm.addListener((alarm) => {
    if (!alarm || alarm.name !== BATCH_ALARM_NAME) return;
    (async () => {
        if (_batchRestorePromise) {
            try {
                await _batchRestorePromise;
            } catch (_) {}
        }
        const now = Date.now();
        for (const [key, queue] of Array.from(batchQueues.entries())) {
            if (!queue || !Array.isArray(queue.items) || queue.items.length === 0) continue;
            const dueAt = typeof queue._dueAt === 'number' ? queue._dueAt : 0;
            if (dueAt > now + 1000) continue;
            if (queue.timer) {
                clearTimeout(queue.timer);
                queue.timer = null;
            }
            flushBatch(key, queue.webhook).catch(err => {
                console.error('[API Mirror] Alarm batch flush error:', err.message);
            });
        }
        if (batchQueues.size > 0 || inFlightBatches.size > 0) scheduleBatchAlarmForQueues();
    })();
});

// Rebuild any batch queues a previous worker instance left behind
_batchRestorePromise = restoreBatchQueues();

debugLog("Service worker ready");


