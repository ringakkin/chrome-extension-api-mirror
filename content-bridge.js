(function() {
    'use strict';

    // Protocol: { t: 9=handshake_ack, 0=config_request, 1=config_response, 2=captured_data }
    const MAX_HANDSHAKE_ATTEMPTS = 15;
    const MAX_RETRY_DELAY_MS = 1000;
    let _attempt = 0;
    let _connected = false;
    let _retryTimer = null;

    // STEALTH: the handshake carries NO identifiable data — only a transferred port.
    // Page scripts can see { data: null, ports: [MessagePort] } and nothing else.
    //
    // A port can only be transferred once, and the MAIN-world script may not have
    // installed its listener yet when this file runs (separate content-script
    // registrations, 45KB of parser work). So each attempt creates a fresh channel
    // and waits for an ACK; until then the handshake is retried with backoff.
    function handshake() {
        if (_connected) return;
        _attempt++;

        const channel = new MessageChannel();
        const port = channel.port1;
        let acked = false;

        port.onmessage = function(event) {
            try {
                const msg = event.data;
                if (!msg || typeof msg.t !== 'number') return;

                // t=9: MAIN world confirmed it consumed the port — stop retrying
                if (msg.t === 9) {
                    acked = true;
                    _connected = true;
                    if (_retryTimer) {
                        clearTimeout(_retryTimer);
                        _retryTimer = null;
                    }
                    return;
                }

                // t=0: config request from MAIN world
                if (msg.t === 0) {
                    fetchAndSendConfig(port, msg.d || window.location.hostname);
                    return;
                }

                // t=2: captured API data from MAIN world → forward to service worker
                if (msg.t === 2) {
                    if (!msg.p) return;
                    try {
                        chrome.runtime.sendMessage({
                            type: 'API_CAPTURED',
                            data: msg.p
                        }, () => { void chrome.runtime.lastError; });
                    } catch (_) {}
                }
            } catch (_) {}
        };

        try {
            const origin = window.location.origin !== 'null' ? window.location.origin : '*';
            window.postMessage(null, origin, [channel.port2]);
        } catch (_) {
            return;
        }

        if (_attempt < MAX_HANDSHAKE_ATTEMPTS) {
            _retryTimer = setTimeout(() => {
                _retryTimer = null;
                if (acked || _connected) return;
                try { port.close(); } catch (_) {}
                handshake();
            }, Math.min(MAX_RETRY_DELAY_MS, 120 * _attempt));
        }
    }

    // If the page was busy or restored from the back-forward cache, give the
    // handshake another chance once the retry budget has been exhausted.
    function retryHandshakeIfNeeded() {
        if (_connected || _retryTimer) return;
        _attempt = 0;
        handshake();
    }

    if (typeof window.addEventListener === 'function') {
        window.addEventListener('pageshow', retryHandshakeIfNeeded);
    }
    if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
        document.addEventListener('visibilitychange', () => {
            if (document.visibilityState === 'visible') retryHandshakeIfNeeded();
        });
    }

    // Fetch site config from service worker and send back via port
    function fetchAndSendConfig(port, domain) {
        try {
            chrome.runtime.sendMessage({
                type: 'GET_SITE_CONFIG',
                domain: domain
            }, (response) => {
                try {
                    if (chrome.runtime.lastError) {
                        port.postMessage({ t: 1, c: null });
                        return;
                    }
                    port.postMessage({ t: 1, c: (response && response.siteConfig) || null });
                } catch (_) {
                    try { port.postMessage({ t: 1, c: null }); } catch (_) {}
                }
            });
        } catch (_) {
            try { port.postMessage({ t: 1, c: null }); } catch (_) {}
        }
    }

    handshake();
})();
