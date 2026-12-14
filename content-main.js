(function () {
    'use strict';

    // Prevent duplicate injection using a Symbol property on window.
    // Symbol keys are invisible to Object.getOwnPropertyNames() and Object.keys(),
    // only discoverable via Object.getOwnPropertySymbols() which almost no site checks.
    // Symbol.for() ensures the same symbol is shared across injections.
    const _MK = Symbol.for('__' + (0x1a2b3c).toString(36));
    if (window[_MK]) return;
    Object.defineProperty(window, _MK, { value: 1, enumerable: false, configurable: false, writable: false });

    // STEALTH: Private communication channel (set by bridge handshake)
    let _port = null;

    // STEALTH: Override Function.prototype.toString BEFORE hooking any native functions.
    // This ensures window.fetch.toString() returns "function fetch() { [native code] }"
    // instead of exposing the hook body to anti-detection scripts.
    const _nativeFunctionToString = Function.prototype.toString;
    const _hookedFunctionMap = new WeakMap(); // hooked fn -> original fn
    try {
        const _toStringOverride = function toString() {
            if (_hookedFunctionMap.has(this)) {
                return _nativeFunctionToString.call(_hookedFunctionMap.get(this));
            }
            return _nativeFunctionToString.call(this);
        };
        Object.defineProperty(Function.prototype, 'toString', {
            value: _toStringOverride,
            configurable: true,
            writable: true
        });
        // STEALTH: Register toString override itself so toString.toString() returns native code
        _hookedFunctionMap.set(_toStringOverride, _nativeFunctionToString);
    } catch (e) {
        // If override fails, continue anyway — partial stealth is better than none
    }
    
    // STEALTH: Save native API references BEFORE page scripts can wrap them.
    // Used via .call() later to bypass any page-level monkey-patches.
    const _nativeAEL = EventTarget.prototype.addEventListener;
    const _nativeREL = EventTarget.prototype.removeEventListener;
    let _nativeClone = null;
    try { _nativeClone = Response.prototype.clone; } catch (_) {}
    const _NativeRegExp = RegExp;
    const _nativeRegExpTest = RegExp.prototype.test;
    const _NativeURL = typeof URL !== 'undefined' ? URL : null;
    const _nativeThen = Promise.prototype.then;

    // Extract the pathname of a URL (absolute or relative) for path-style patterns.
    // Patterns are written as paths in the options UI ("/api/orders/*") but the
    // captured URL is absolute, so "exact"/"startsWith" must compare both forms.
    function _pathnameOf(url) {
        try {
            if (!_NativeURL) return '';
            return new _NativeURL(url, window.location.href).pathname;
        } catch (_) {
            return '';
        }
    }

    // Configuration constants
    const MAX_RESPONSE_SIZE = 1 * 1024 * 1024; // 1MB limit for full response body capture
    const PREVIEW_LENGTH = 1000; // Preview length for truncated responses
    const MAX_JSON_PARSE_SIZE = 5 * 1024 * 1024; // 5MB limit for JSON parsing
    
    // Concurrency control to prevent memory overflow on pages with many API calls
    const MAX_CONCURRENT_CAPTURES = 10; // Maximum parallel captures
    const MAX_QUEUE_SIZE = 50; // Maximum queued captures to prevent OOM
    let activeCaptureCount = 0;
    const captureQueue = [];
    
    // Local flag to disable monitoring (not exposed to window for stealth)
    let monitoringDisabled = false;
    
    // Cache for compiled regex patterns (prevents ReDoS)
    const regexCache = new Map();
    const MAX_REGEX_CACHE_SIZE = 50;
    
    // Security: Sensitive headers to filter out (lowercase)
    const SENSITIVE_HEADERS = [
        'authorization',
        'cookie',
        'set-cookie',
        'x-api-key',
        'x-auth-token',
        'x-csrf-token',
        'proxy-authorization'
    ];
    
    // Helper function to filter sensitive headers
    function filterSensitiveHeaders(headers) {
        if (!headers) return {};
        
        const filtered = {};
        
        try {
            // Handle Headers object (from fetch API)
            if (headers instanceof Headers) {
                for (const [key, value] of headers.entries()) {
                    const lowerKey = key.toLowerCase();
                    if (!SENSITIVE_HEADERS.includes(lowerKey)) {
                        filtered[key] = value;
                    }
                }
            }
            // Handle plain object
            else if (typeof headers === 'object') {
                for (const [key, value] of Object.entries(headers)) {
                    const lowerKey = key.toLowerCase();
                    if (!SENSITIVE_HEADERS.includes(lowerKey)) {
                        filtered[key] = value;
                    }
                }
            }
        } catch (e) {
            // silent
        }
        
        return filtered;
    }
    
    // Safe regex test with timeout protection (prevents ReDoS attacks)
    function safeRegexTest(pattern, text) {
        try {
            // Check if text is too long (basic protection)
            if (!text || text.length > 10000) {
                return false;
            }
            
            // Get or create cached regex
            let regex = regexCache.get(pattern);
            if (!regex) {
                // Limit pattern length to prevent malicious patterns
                if (pattern.length > 500) {
                    return false;
                }
                
                regex = new _NativeRegExp(pattern);
                
                // Manage cache size
                if (regexCache.size >= MAX_REGEX_CACHE_SIZE) {
                    const firstKey = regexCache.keys().next().value;
                    regexCache.delete(firstKey);
                }
                regexCache.set(pattern, regex);
            }
            
            // CRITICAL: Use simple timeout mechanism
            // Note: Cannot truly timeout regex in JavaScript, but we can limit complexity
            // Check for potentially dangerous patterns (basic heuristics)
            if (pattern.includes('(.*)*') || pattern.includes('(.+)+') || 
                pattern.includes('(.*)+') || pattern.includes('(.+)*')) {
                return false;
            }
            
            return _nativeRegExpTest.call(regex, text);
        } catch (e) {
            return false;
        }
    }
    
    // Streaming text reader with size limit — prevents OOM for chunked/gzip responses
    // that lack Content-Length header. Reads in chunks and aborts early if too large.
    async function readTextWithLimit(response, maxBytes) {
        // Fallback if ReadableStream not supported (rare)
        if (!response.body || !response.body.getReader) {
            const text = await response.text();
            if (text.length > maxBytes) return null;
            return text;
        }
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let text = '';
        let totalBytes = 0;
        try {
            while (true) {
                const { done, value } = await reader.read();
                if (done) break;
                totalBytes += value.byteLength;
                if (totalBytes > maxBytes) {
                    reader.cancel();
                    return null; // Too large
                }
                text += decoder.decode(value, { stream: true });
            }
            text += decoder.decode(); // flush
            return text;
        } catch (e) {
            try { reader.cancel(); } catch (_) {}
            return null;
        }
    }

    // Safe JSON parse with size limit
    function safeJSONParse(text) {
        try {
            if (!text || typeof text !== 'string') {
                return null;
            }
            // Prevent parsing of extremely large JSON that could block thread
            if (text.length > MAX_JSON_PARSE_SIZE) {
                return { _error: 'JSON too large', _size: text.length };
            }
            return JSON.parse(text);
        } catch (e) {
            return null;
        }
    }

    // Serialize fetch/XHR request body to a postMessage-safe plain object.
    // FormData  → { _type: 'FormData', entries: [[key, value], ...] }
    // Blob      → { _type: 'Blob', size, mimeType }  (no binary content to avoid OOM)
    // ArrayBuffer/TypedArray → { _type: 'Binary', size, byteLength }
    // URLSearchParams → decoded query string
    // string    → attempt JSON.parse, else raw string
    // null/undefined → null
    function serializeRequestBody(body) {
        if (body === null || body === undefined) return null;
        try {
            if (typeof body === 'string') {
                if (body.length > MAX_RESPONSE_SIZE) {
                    return { _type: 'LargeRequestBody', _size: body.length, _preview: body.substring(0, PREVIEW_LENGTH) };
                }
                return safeJSONParse(body) || body;
            }
            if (body instanceof URLSearchParams) {
                // Decode to plain object
                const obj = {};
                for (const [k, v] of body.entries()) obj[k] = v;
                return obj;
            }
            if (body instanceof FormData) {
                const entries = [];
                for (const [k, v] of body.entries()) {
                    if (v instanceof File) {
                        entries.push([k, { _type: 'File', name: v.name, size: v.size, mimeType: v.type }]);
                    } else {
                        entries.push([k, v]);
                    }
                }
                return { _type: 'FormData', entries };
            }
            if (body instanceof Blob) {
                return { _type: 'Blob', size: body.size, mimeType: body.type };
            }
            if (body instanceof ArrayBuffer) {
                return { _type: 'Binary', byteLength: body.byteLength };
            }
            if (ArrayBuffer.isView(body)) {
                return { _type: 'Binary', byteLength: body.byteLength };
            }
            // ReadableStream or unknown — can't serialize safely
            return { _type: 'Unserializable', constructorName: body?.constructor?.name || 'unknown' };
        } catch (e) {
            return null;
        }
    }

    // Current domain
    const currentDomain = window.location.hostname;

    // Configuration (received from bridge via MessageChannel)
    let siteConfig = null;
    let isConfigured = false;

    // STEALTH: Receive private MessageChannel port from bridge (ISOLATED world).
    // The handshake is a single postMessage with NO identifiable type — only a transferred port.
    // After receiving, ALL communication uses the private channel (invisible to page scripts).
    function _onPortMessage(ev) {
        try {
            const msg = ev.data;
            if (!msg) return;
            // Config response from bridge
            if (msg.t === 1) {
                siteConfig = msg.c;
                isConfigured = true;
                if (siteConfig) {
                    if (!siteConfig.apis || siteConfig.apis.length === 0) return;
                    const enabledAPIs = siteConfig.apis.filter(api => api && api.enabled);
                    if (enabledAPIs.length === 0) return;
                } else {
                    monitoringDisabled = true;
                }
            }
        } catch (e) {
            // Silent failure
        }
    }

    // One-time listener: receive port from bridge's handshake message
    _nativeAEL.call(window, 'message', function _h(event) {
        if (event.source !== window || !event.ports || event.ports.length === 0) return;
        // Already connected — ignore later handshake retries from the bridge
        if (_port) return;
        _port = event.ports[0];
        _port.onmessage = _onPortMessage;
        _nativeREL.call(window, 'message', _h);
        // ACK so the bridge stops retrying (t=9 is defined in content-bridge.js)
        try { _port.postMessage({ t: 9 }); } catch (_) {}
        _port.postMessage({ t: 0, d: currentDomain });
    });

    // CRITICAL: Cleanup on page unload
    _nativeAEL.call(window, 'beforeunload', () => {
        try { if (_port) { _port.close(); _port = null; } } catch (e) {}
    }, { once: true });

    // Check if the given URL and method should be monitored based on site configuration
    // Returns the matching API config if matched, null otherwise
    function getMatchingAPIConfig(url, method = 'GET') {
        if (!isConfigured || !siteConfig || !siteConfig.enabled) {
            return null;
        }
        
        // CRITICAL: Check if APIs array exists and has items
        if (!siteConfig.apis || siteConfig.apis.length === 0) {
            return null;
        }
        
        // CRITICAL: Validate URL input
        if (!url || typeof url !== 'string' || url.length > 10000) {
            return null;
        }

        // Find the first enabled API rule that matches
        for (const api of siteConfig.apis) {
            if (!api.enabled) continue;
            
            // CRITICAL: Validate pattern exists
            if (!api.pattern) continue;

            // Check URL pattern match
            try {
                // Patterns can be written as a path ("/api/users") — what the options
                // UI suggests — or as a full absolute URL. Compare against both so a
                // path-style pattern does not silently never match.
                const cleanUrl = url.split('?')[0];
                const path = _pathnameOf(url);
                let urlMatches = false;

                switch (api.matchType) {
                    case 'exact':
                        // Query string is ignored for exact comparison
                        urlMatches = cleanUrl === api.pattern || (!!path && path === api.pattern);
                        break;
                    case 'contains':
                        // Contains should use full URL to support query param matching
                        urlMatches = url.includes(api.pattern);
                        break;
                    case 'regex':
                        // CRITICAL: Use safe regex test to prevent ReDoS
                        // Regex should match against full URL
                        urlMatches = safeRegexTest(api.pattern, url);
                        break;
                    case 'startsWith':
                        urlMatches = url.startsWith(api.pattern) || (!!path && path.startsWith(api.pattern));
                        break;
                    default:
                        // Default fallback to contains
                        urlMatches = url.includes(api.pattern);
                }

                if (!urlMatches) continue;

                // Check HTTP method filter (if configured)
                if (api.httpMethods && api.httpMethods.length > 0) {
                    const methodUpper = method.toUpperCase();
                    if (!api.httpMethods.includes(methodUpper)) {
                        continue; // Method not in allowed list
                    }
                }

                // URL and method match
                return api;
            } catch (e) {
                continue;
            }
        }

        return null;
    }

    // Check if status code should be monitored
    function shouldMonitorStatus(apiConfig, statusCode) {
        if (!apiConfig || !apiConfig.statusCodes) {
            return true; // No filter, capture all status codes
        }

        const codes = apiConfig.statusCodes;
        if (!codes.enabled || !codes.ranges || codes.ranges.length === 0) {
            return true; // Filter disabled or empty
        }

        // Check if status code is in any of the configured ranges
        for (const range of codes.ranges) {
            if (range === 'all') return true;
            if (range === '2xx' && statusCode >= 200 && statusCode < 300) return true;
            if (range === '3xx' && statusCode >= 300 && statusCode < 400) return true;
            if (range === '4xx' && statusCode >= 400 && statusCode < 500) return true;
            if (range === '5xx' && statusCode >= 500 && statusCode < 600) return true;
            // Exact status code match
            if (typeof range === 'number' && range === statusCode) return true;
            if (typeof range === 'string' && parseInt(range, 10) === statusCode) return true;
        }

        return false;
    }

    // Send data to bridge script with size check

    // Circular-reference-safe JSON stringify for size measurement and safe serialisation.
    // Handles: circular refs → '[Circular]', BigInt → string, Function/Symbol → omitted.
    // CRITICAL: prevents DataCloneError if xhr.response (json responseType) contains
    // non-serialisable values (functions, Symbols, BigInt) from the page's data model.
    function _safeJSONStringify(value) {
        // Ancestor stack: a value is only circular when it appears on the current
        // path. A plain WeakSet would also flag *repeated* (but non-circular)
        // references and replace them with "[Circular]".
        const stack = [];
        return JSON.stringify(value, function (key, val) {
            if (typeof val === 'object' && val !== null) {
                while (stack.length > 0 && stack[stack.length - 1] !== this) stack.pop();
                if (stack.indexOf(val) !== -1) return '[Circular]';
                stack.push(val);
            }
            if (typeof val === 'bigint') return String(val);
            if (typeof val === 'function' || typeof val === 'symbol') return undefined;
            return val;
        });
    }

    // Parse getAllResponseHeaders() output into a plain object.
    // Header names are lower-cased to match Fetch's Headers normalisation.
    function parseXHRResponseHeaders(xhr) {
        const headers = {};
        try {
            const raw = xhr.getAllResponseHeaders();
            if (!raw) return headers;
            for (const line of raw.trim().split(/[\r\n]+/)) {
                const idx = line.indexOf(':');
                if (idx > 0) {
                    headers[line.slice(0, idx).trim().toLowerCase()] = line.slice(idx + 1).trim();
                }
            }
        } catch (_) {}
        return headers;
    }

    function sendToBackground(capturedData) {
        if (!_port) return;
        try {
            _port.postMessage({ t: 2, p: capturedData });
        } catch (e) {
            // DataCloneError — retry without responseBody
            try {
                _port.postMessage({ t: 2, p: {
                    ...capturedData,
                    responseBody: { _removed: true }
                }});
            } catch (fallbackError) {
                // Last resort: minimal metadata
                try {
                    _port.postMessage({ t: 2, p: {
                        domain: capturedData.domain,
                        url: capturedData.url,
                        method: capturedData.method,
                        timestamp: capturedData.timestamp,
                        status: capturedData.status
                    }});
                } catch (_) {
                }
            }
        }
    }

    // Concurrency control: Process next item in queue
    function processNextInQueue() {
        if (captureQueue.length > 0 && activeCaptureCount < MAX_CONCURRENT_CAPTURES) {
            const nextCapture = captureQueue.shift();
            if (nextCapture) {
                nextCapture();
            }
        }
    }

    // Concurrency control: Execute capture with queue management
    async function executeWithConcurrencyControl(captureFunction) {
        // If at capacity, queue this capture
        if (activeCaptureCount >= MAX_CONCURRENT_CAPTURES) {
            // CRITICAL: Check queue size to prevent OOM
            if (captureQueue.length >= MAX_QUEUE_SIZE) {
                return Promise.resolve();
            }
            
            return new Promise((resolve) => {
                captureQueue.push(async () => {
                    await executeWithConcurrencyControl(captureFunction);
                    resolve();
                });
            });
        }

        // Execute capture
        activeCaptureCount++;
        try {
            await captureFunction();
        } catch (err) {
            // silent
        } finally {
            activeCaptureCount--;
            // Process next queued capture
            processNextInQueue();
        }
    }

    // Helper to capture metadata for very large responses (>1MB known Content-Length)
    // Does NOT clone or read the body to avoid OOM — metadata only.
    async function captureLargeResponseMetadata(params) {
        try {
            // CRITICAL: Honor user's statusCodes filter — same as processFetchCapture.
            // Without this, large 500-error responses would slip through a 200-only filter.
            if (params.apiConfig && !shouldMonitorStatus(params.apiConfig, params.status)) return;

            const capturedData = {
                domain: currentDomain,
                url: params.url,
                method: params.method,
                timestamp: new Date().toISOString(),
                status: params.status,
                statusText: params.statusText,
                requestHeaders: filterSensitiveHeaders(params.requestHeaders || {}),
                requestBody: params.requestBody, // already serialized at capture time
                responseBody: {
                    _large_response: true,
                    _not_captured: true,
                    _originalSize: params.responseSize,
                    _sizeMB: (params.responseSize / 1024 / 1024).toFixed(2),
                    _contentType: params.contentType,
                    _message: 'Response too large (>1MB), body not captured to prevent memory issues',
                    _recommendation: 'Consider reducing response size or implementing pagination'
                },
                responseHeaders: params.responseHeaders
            };

            sendToBackground(capturedData);
        } catch (err) {
            // silent
        }
    }

    // Helper to process and capture fetch response.
    // Accepts a plain snapshot object (no Response reference) and pre-read body text.
    // This design ensures no live Response objects are held inside the captureQueue.
    async function processFetchCapture(snapshot, preReadText) {
        try {
            if (!snapshot || !snapshot.url) return;

            // apiConfig was matched at fast-path time and passed via snapshot — no
            // need to re-match. siteConfig is immutable for the page's lifetime.
            const apiConfig = snapshot.apiConfig;
            if (!apiConfig) return;

            if (!shouldMonitorStatus(apiConfig, snapshot.status)) return;

            const requestBody = snapshot.requestBody; // already serialized at capture time

            let responseBody = null;
            try {
                if (preReadText) {
                    const parsed = safeJSONParse(preReadText);
                    responseBody = parsed !== null
                        ? parsed
                        : (preReadText.length > 10000 ? preReadText.substring(0, 10000) + '...' : preReadText);
                } else if (preReadText === null) {
                    // Body read returned null — stream exceeded 1MB limit or read error
                    responseBody = {
                        _not_captured: true,
                        _reason: 'Response exceeded 1MB capture limit or read failed'
                    };
                }
            } catch (e) {
                responseBody = null;
            }

            const capturedData = {
                domain: currentDomain,
                url: snapshot.url,
                method: snapshot.method,
                timestamp: new Date().toISOString(),
                status: snapshot.status || 0,
                statusText: snapshot.statusText || '',
                requestHeaders: filterSensitiveHeaders(snapshot.requestHeaders || {}),
                responseHeaders: snapshot.responseHeaders || {},
                requestBody: requestBody,
                responseBody: responseBody
            };

            sendToBackground(capturedData);
        } catch (err) {
            // silent
        }
    }

    // Hook native Fetch API to intercept all fetch requests
    // STEALTH: Override on Window.prototype (not window instance) so that
    // window.hasOwnProperty('fetch') stays false — matching native behavior.
    const _fetchTarget = (typeof Window !== 'undefined' && typeof Window.prototype.fetch === 'function')
        ? Window.prototype : window;
    const originalFetch = _fetchTarget.fetch;
    _fetchTarget.fetch = (...args) => {
        if (monitoringDisabled) {
            return originalFetch.apply(window, args);
        }
        
        // Parse URL quickly with error protection
        let url, urlString, method;
        try {
            url = args[0];
            urlString = typeof url === 'string' ? url : (url?.url || '');
            method = args[1]?.method || (typeof url !== 'string' ? url?.method : null) || 'GET';
            // Resolve relative URLs to absolute for consistent pattern matching (same as XHR hook)
            try {
                if (_NativeURL && urlString && !urlString.startsWith('http'))
                    urlString = new _NativeURL(urlString, window.location.href).href;
            } catch (_) {}
        } catch (e) {
            // Failed to parse, skip monitoring - don't affect original request
            return originalFetch.apply(window, args);
        }

        // FAST PATH: If config not loaded yet OR URL doesn't match, return original Promise
        // untouched — zero overhead, zero Promise identity change, zero stealth risk.
        // OPTIMIZATION: Capture the matched apiConfig here so downstream paths
        // (processFetchCapture / captureLargeResponseMetadata) skip re-matching.
        if (!isConfigured) {
            return originalFetch.apply(window, args);
        }
        const matchedApiConfig = getMatchingAPIConfig(urlString, method);
        if (!matchedApiConfig) {
            return originalFetch.apply(window, args);
        }

        // CRITICAL: Call original fetch IMMEDIATELY, never delay or block it
        const originalPromise = originalFetch.apply(window, args);
        
        // CRITICAL: All monitoring logic is in .then() - completely async
        // STEALTH: Use saved native .then() to prevent page-overridden Promise.prototype.then
        // from intercepting our callback and reading its toString().
        return _nativeThen.call(originalPromise, response => {
            // Wrap entire capture logic in try-catch to ensure page never breaks
            try {
                // Skip if response is not valid or already consumed
                if (!response || !response.clone) {
                    return response;
                }

                // URL match was already verified at the fast-path check above (line ~593),
                // and content-main's siteConfig is immutable for the page's lifetime
                // (config changes trigger tab reload). No need to re-check here.
                {
                    // CRITICAL: Check Content-Length BEFORE cloning to prevent OOM
                    const contentLength = response.headers.get('content-length');
                    const responseSize = contentLength ? parseInt(contentLength, 10) : 0;
                    
                    // CRITICAL: Check Content-Type to skip binary files
                    const contentType = response.headers.get('content-type') || '';
                    const isBinary = contentType.includes('image/') || 
                                   contentType.includes('video/') || 
                                   contentType.includes('audio/') ||
                                   contentType.includes('application/octet-stream') ||
                                   contentType.includes('application/pdf') ||
                                   contentType.includes('application/zip') ||
                                   contentType.includes('application/x-') ||
                                   contentType.includes('font/') ||
                                   contentType.includes('model/');
                    
                    if (isBinary) return response;
                    
                    // Strategy for handling large responses:
                    // 1. Response > 1MB (known Content-Length): metadata only (no clone)
                    // 2. Response <= 1MB or unknown: clone + stream read inside concurrency control
                    // 3. Stream read aborts at 1MB for responses without Content-Length
                    
                    if (responseSize > MAX_RESPONSE_SIZE) {
                        
                        const responseHeaders = {};
                        try {
                            response.headers.forEach((value, key) => {
                                responseHeaders[key] = value;
                            });
                        } catch (e) {
                            // Skip header capture if fails
                        }
                        
                        const captureParams = {
                            url: urlString,
                            method: method,
                            // CRITICAL: Serialize synchronously here — before entering the async queue —
                            // so a live FormData/Blob is never held across an await boundary.
                            requestBody: serializeRequestBody(args[1]?.body ?? null),
                            requestHeaders: args[1]?.headers || {},
                            status: response.status,
                            statusText: response.statusText,
                            responseHeaders: responseHeaders,
                            responseSize: responseSize,
                            contentType: contentType,
                            apiConfig: matchedApiConfig // for status filter
                        };
                        
                        // Use concurrency control for large response metadata
                        executeWithConcurrencyControl(async () => {
                            await captureLargeResponseMetadata(captureParams);
                        }).catch(() => {});
                        
                        return response; // Return original without cloning
                    }
                    
                    // Attempt to clone - if it fails, silently skip
                    try {
                        const clonedResponse = _nativeClone ? _nativeClone.call(response) : response.clone();
                        // Snapshot response headers synchronously (cheap) so the webhook
                        // payload can include them for every capture, not only oversized ones.
                        const responseHeaders = {};
                        try {
                            response.headers.forEach((value, key) => { responseHeaders[key] = value; });
                        } catch (_) {}
                        // Build a plain snapshot — all metadata extracted synchronously now,
                        // no Response reference escapes into the queue closure.
                        const captureSnapshot = {
                            url: urlString,
                            method: method,
                            status: response.status,
                            statusText: response.statusText,
                            requestHeaders: args[1]?.headers || {},
                            responseHeaders: responseHeaders,
                            // CRITICAL: Serialize synchronously here — before entering the async queue —
                            // so a live FormData/Blob is never held across an await boundary.
                            requestBody: serializeRequestBody(args[1]?.body ?? null),
                            responseSize: responseSize,
                            apiConfig: matchedApiConfig // skip re-matching in processFetchCapture
                        };

                        // CRITICAL: Body read INSIDE concurrency control — limits parallel
                        // stream reads to MAX_CONCURRENT_CAPTURES (10).  Queued items only
                        // hold a lightweight clonedResponse reference (browser-managed C++
                        // buffer) instead of decoded JS strings.  This caps JS heap usage
                        // at 10 × 1 MB = 10 MB instead of potentially 50 × 3 MB = 150 MB
                        // during burst traffic (e.g. dashboard loading 50 APIs at once).
                        executeWithConcurrencyControl(async () => {
                            const bodyText = await readTextWithLimit(clonedResponse, MAX_RESPONSE_SIZE).catch(() => null);
                            await processFetchCapture(captureSnapshot, bodyText);
                        }).catch(() => {});
                    } catch (cloneError) {
                        // silent
                    }
                }
            } catch (captureError) {
                // silent
            }
            
            // CRITICAL: Always return original response to page, no matter what
            return response;
        }, originalError => {
            // CRITICAL: Network error or fetch failure - pass through to page unchanged
            throw originalError;
        });
    };
    _hookedFunctionMap.set(_fetchTarget.fetch, originalFetch);
    try { Object.defineProperty(_fetchTarget.fetch, 'length', { value: 1 }); } catch (_) {}

    // Hook XMLHttpRequest to intercept all XHR requests
    // Uses WeakMap to store request metadata without memory leaks
    const originalOpen = XMLHttpRequest.prototype.open;
    const originalSend = XMLHttpRequest.prototype.send;
    const xhrDataMap = new WeakMap();

    XMLHttpRequest.prototype.open = function (method, url, ...rest) {
        // CRITICAL: Wrap in try-catch and always call original
        try {
            // Only store data if monitoring might be active
            if (!monitoringDisabled) {
                // rest[0] is the 'async' boolean (3rd argument to open); default is true
                // Synchronous XHR (async=false) cannot use event listeners — flag it to skip capture
                const isAsync = rest[0] !== false;
                // Resolve relative URLs to absolute for consistent matching
                let resolvedUrl = url;
                try {
                    resolvedUrl = _NativeURL ? new _NativeURL(url, window.location.href).href : url;
                } catch (_) {
                    // Keep original if resolution fails
                }
                xhrDataMap.set(this, { method, url: resolvedUrl, requestHeaders: {}, isAsync });
            }
        } catch (err) {
            // silent
        }

        // CRITICAL: Always call original, never block
        return originalOpen.call(this, method, url, ...rest);
    };

    // Hook setRequestHeader to capture custom request headers
    const originalSetRequestHeader = XMLHttpRequest.prototype.setRequestHeader;
    XMLHttpRequest.prototype.setRequestHeader = function (header, value) {
        // CRITICAL: Wrap in try-catch and always call original
        try {
            if (!monitoringDisabled) {
                const data = xhrDataMap.get(this);
                if (data) {
                    data.requestHeaders[header] = value;
                }
            }
        } catch (err) {
            // silent
        }
        
        // CRITICAL: Always call original, never block
        return originalSetRequestHeader.call(this, header, value);
    };

    XMLHttpRequest.prototype.send = function (...args) {
        // Quick check: if monitoring is disabled, use original send
        if (monitoringDisabled) {
            return originalSend.apply(this, args);
        }
        
        const xhr = this;

        let requestInfo = null;
        let requestBody = null;

        try {
            requestInfo = xhrDataMap.get(xhr);
            // FAST PATH: If config loaded and URL doesn't match, skip entirely.
            // Avoids serializing body and attaching listeners for non-monitored XHRs.
            // OPTIMIZATION: Cache the matched apiConfig so handleLoad doesn't have to
            // re-run pattern matching at response time.
            if (isConfigured && requestInfo && requestInfo.url) {
                const apiConfig = getMatchingAPIConfig(requestInfo.url, requestInfo.method || 'GET');
                if (!apiConfig) {
                    requestInfo = null; // Not monitored; skip listener attachment
                } else {
                    requestInfo.apiConfig = apiConfig; // Reused at response time
                }
            }
            if (requestInfo) {
                // Only serialize body for monitored URLs
                requestBody = serializeRequestBody(args[0] ?? null);
            }
        } catch (err) {
            // silent
        }

        // CRITICAL: Always call original send, wrap in try-catch for safety
        let result;
        try {
            result = originalSend.apply(xhr, args);
        } catch (sendError) {
            // If original send fails, don't attach listeners
            throw sendError;
        }

        // Only attach listener if we have valid request info AND request is async
        // Synchronous XHR (isAsync=false): response is already available after send() returns,
        // addEventListener('load') never fires — attaching it causes a dangling closure and
        // the WeakMap entry is never cleaned up.
        if (requestInfo && requestInfo.url && requestInfo.isAsync !== false) {
            // Wrap listener attachment in try-catch to prevent any errors
            try {
                const handleLoad = function () {
                    // Use concurrency control to prevent memory overflow
                    executeWithConcurrencyControl(async () => {
                        try {
                            // apiConfig was cached at send time; if the site config had not
                            // arrived yet, re-match now — the response data is still available.
                            const apiConfig = requestInfo.apiConfig ||
                                getMatchingAPIConfig(requestInfo.url, requestInfo.method || 'GET');
                            if (!apiConfig) return;
                            if (!shouldMonitorStatus(apiConfig, xhr.status)) return;

                            // Now read response body — only for matching URLs
                            let responseBody = null;
                            try {
                                if (!xhr.responseType || xhr.responseType === '' || xhr.responseType === 'text') {
                                    if (xhr.responseText) {
                                        const text = xhr.responseText;
                                        if (text.length > MAX_RESPONSE_SIZE) {
                                            // >1MB: metadata only — skip expensive parse
                                            responseBody = {
                                                _not_captured: true,
                                                _reason: 'Response exceeded 1MB capture limit',
                                                _originalSize: text.length,
                                                _sizeMB: (text.length / 1024 / 1024).toFixed(2)
                                            };
                                        } else {
                                            const parsed = safeJSONParse(text);
                                            responseBody = parsed !== null ? parsed : text;
                                        }
                                    }
                                } else if (xhr.responseType === 'json') {
                                    // Deep copy via _safeJSONStringify — handles circular refs,
                                    // BigInt, functions, Symbols — prevents DataCloneError
                                    if (xhr.response != null) {
                                        try {
                                            const jsonStr = _safeJSONStringify(xhr.response);
                                            if (jsonStr && jsonStr.length > MAX_RESPONSE_SIZE) {
                                                responseBody = {
                                                    _not_captured: true,
                                                    _reason: 'JSON response exceeded 1MB capture limit',
                                                    _sizeMB: (jsonStr.length / 1024 / 1024).toFixed(2)
                                                };
                                            } else {
                                                responseBody = JSON.parse(jsonStr);
                                            }
                                        } catch (_) {
                                            responseBody = null;
                                        }
                                    }
                                } else {
                                    responseBody = `[Binary data: ${xhr.responseType}]`;
                                }
                            } catch (responseError) {
                                responseBody = null;
                            }

                            const capturedData = {
                                domain: currentDomain,
                                url: requestInfo.url,
                                method: requestInfo.method || 'GET',
                                timestamp: new Date().toISOString(),
                                status: xhr.status,
                                statusText: xhr.statusText,
                                requestHeaders: filterSensitiveHeaders(requestInfo.requestHeaders || {}),
                                responseHeaders: parseXHRResponseHeaders(xhr),
                                requestBody: requestBody,
                                responseBody: responseBody
                            };

                            sendToBackground(capturedData);
                        } catch (err) {
                            // silent
                        }
                    }).catch(() => {});
                };

                _nativeAEL.call(xhr, 'load', handleLoad, { once: true });
            } catch (err) {
                // Silent failure
            }
        }

        return result;
    };

    // STEALTH: Register all XHR hook overrides in the WeakMap for toString() spoofing
    _hookedFunctionMap.set(XMLHttpRequest.prototype.open, originalOpen);
    _hookedFunctionMap.set(XMLHttpRequest.prototype.send, originalSend);
    _hookedFunctionMap.set(XMLHttpRequest.prototype.setRequestHeader, originalSetRequestHeader);

    // Hook navigator.sendBeacon — commonly missed intercept vector
    // sendBeacon sends a POST but bypasses fetch/XHR hooks entirely
    // STEALTH: Override on Navigator.prototype (not navigator instance) so that
    // navigator.hasOwnProperty('sendBeacon') stays false — matching native behavior.
    if (typeof Navigator.prototype.sendBeacon === 'function') {
        const _nativeSendBeacon = Navigator.prototype.sendBeacon; // unbound native — for toString() spoofing
        Navigator.prototype.sendBeacon = function (url, data) {
            if (new.target) throw new TypeError('sendBeacon is not a constructor');
            if (!monitoringDisabled && isConfigured) {
                try {
                    // Resolve to absolute URL for consistent pattern matching (same as XHR hook)
                    let urlString = String(url);
                    try {
                        if (_NativeURL) urlString = new _NativeURL(urlString, window.location.href).href;
                    } catch (_) {}
                    const apiConfig = getMatchingAPIConfig(urlString, 'POST');
                    // sendBeacon is fire-and-forget; treat as status 200.
                    // Honor statusCodes filter for consistency with fetch/XHR.
                    if (apiConfig && shouldMonitorStatus(apiConfig, 200)) {
                        const capturedData = {
                            domain: currentDomain,
                            url: urlString,
                            method: 'POST',
                            timestamp: new Date().toISOString(),
                            status: 200, // sendBeacon does not expose response status
                            statusText: 'OK (sendBeacon)',
                            requestHeaders: {},
                            requestBody: serializeRequestBody(data ?? null),
                            responseBody: null
                        };
                        sendToBackground(capturedData);
                    }
                } catch (e) {
                    // silent
                }
            }
            return _nativeSendBeacon.call(this, url, data);
        };
        _hookedFunctionMap.set(Navigator.prototype.sendBeacon, _nativeSendBeacon);
        // STEALTH: Restore .length to match native sendBeacon(url) = 1 required param
        try { Object.defineProperty(Navigator.prototype.sendBeacon, 'length', { value: 1 }); } catch (_) {}
    }

})();

