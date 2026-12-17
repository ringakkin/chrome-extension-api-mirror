// API Mirror - Configuration page helper utilities
// Pure validation, escaping and import-normalisation helpers shared by the
// options page scripts. Kept free of DOM access so they can be unit tested.

function escapeHtml(text) {
    if (text === null || text === undefined) return '';
    return String(text)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#039;');
}

// Normalise a configured hostname: lower-case, no scheme, no path, no port.
// Must stay in sync with normalizeHost() in service-worker.js.
function normalizeDomain(input) {
    if (!input || typeof input !== 'string') return '';
    let host = input.trim().toLowerCase();
    host = host.replace(/^[a-z][a-z0-9+.-]*:\/\//, '');
    const at = host.lastIndexOf('@');
    if (at !== -1) host = host.slice(at + 1);
    host = host.split('/')[0].split('?')[0].split('#')[0];
    if (host.startsWith('[')) {
        const end = host.indexOf(']');
        if (end !== -1) host = host.slice(0, end + 1);
    } else {
        const colon = host.indexOf(':');
        if (colon !== -1) host = host.slice(0, colon);
    }
    return host.replace(/\.$/, '');
}

// True for registrable root domains where a subdomain wildcard is appropriate.
// Must stay in sync with isRootDomain() in service-worker.js.
function isRootDomain(domain) {
    if (!domain || typeof domain !== 'string') return false;
    if (domain.startsWith('[')) return false;
    if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(domain)) return false;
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

// Hostname of a webhook URL, '' when the URL is malformed.
function hostOfUrl(url) {
    try {
        return new URL(url).hostname.toLowerCase();
    } catch (_) {
        return '';
    }
}

function validateDomain(domain) {
    if (!domain) return false;
    if (/^https?:\/\//i.test(domain)) return false;
    if (domain.includes('/')) return false;
    if (/^(http:|https:|ftp:|ftps:)/i.test(domain)) return false;

    const domainWithoutPort = domain.split(':')[0];
    const domainRegex = /^(?:[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.)*[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$/;
    const ipRegex = /^(?:(?:25[0-5]|2[0-4][0-9]|[01]?[0-9][0-9]?)\.){3}(?:25[0-5]|2[0-4][0-9]|[01]?[0-9][0-9]?)$/;
    const localhostRegex = /^localhost$/i;

    const isValidDomain = domainRegex.test(domainWithoutPort) ||
        ipRegex.test(domainWithoutPort) ||
        localhostRegex.test(domainWithoutPort);
    if (!isValidDomain) return false;

    if (domain.includes(':')) {
        const port = domain.split(':')[1];
        const portNum = parseInt(port, 10);
        if (!port || isNaN(portNum) || portNum < 1 || portNum > 65535) return false;
    }
    return true;
}

// Validate webhook URL to prevent SSRF attacks
function validateWebhookURL(url) {
    if (!url || typeof url !== 'string') {
        return { valid: false, error: i18n.t('msgInvalidURL') || 'Invalid URL' };
    }

    url = url.trim();
    if (url === '') {
        return { valid: false, error: i18n.t('msgURLRequired') || 'URL is required' };
    }

    try {
        const urlObj = new URL(url);
        if (!['http:', 'https:'].includes(urlObj.protocol)) {
            return {
                valid: false,
                error: i18n.t('msgInvalidProtocol') || 'Only HTTP and HTTPS protocols are allowed'
            };
        }

        const hostname = urlObj.hostname.toLowerCase();
        // RFC1918 IPv4 ranges: 10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16.
        const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(hostname);
        const isPrivateIPv4 = Boolean(ipv4) && (
            ipv4[1] === '10' ||
            (ipv4[1] === '192' && ipv4[2] === '168') ||
            (ipv4[1] === '172' && Number(ipv4[2]) >= 16 && Number(ipv4[2]) <= 31)
        );
        const isLocalhost = hostname === 'localhost' ||
            hostname === '127.0.0.1' ||
            hostname === '[::1]' ||
            isPrivateIPv4;

        if (isLocalhost) {
            return {
                valid: true,
                warning: i18n.t('msgLocalhostWarning') || 'Warning: Using localhost URL (only for development)'
            };
        }
        return { valid: true };
    } catch (error) {
        return {
            valid: false,
            error: i18n.t('msgMalformedURL') || `Malformed URL: ${error.message}`
        };
    }
}

// Validate webhook headers to prevent injection attacks
function validateWebhookHeaders(headersText) {
    if (!headersText || headersText.trim() === '') {
        return { valid: true, headers: {} };
    }

    try {
        const headers = JSON.parse(headersText);
        if (typeof headers !== 'object' || Array.isArray(headers) || headers === null) {
            return {
                valid: false,
                error: i18n.t('msgHeadersNotObject') || 'Headers must be a JSON object'
            };
        }

        for (const [key, value] of Object.entries(headers)) {
            if (typeof key !== 'string' || key.trim() === '') {
                return {
                    valid: false,
                    error: i18n.t('msgInvalidHeaderName') || 'Invalid header name'
                };
            }
            if (typeof value !== 'string') {
                return {
                    valid: false,
                    error: i18n.t('msgInvalidHeaderValue') || `Invalid header value for "${key}"`
                };
            }
            const dangerousHeaders = ['host', 'connection', 'upgrade', 'keep-alive'];
            if (dangerousHeaders.includes(key.toLowerCase())) {
                return {
                    valid: false,
                    error: i18n.t('msgDangerousHeader') || `Header "${key}" is not allowed for security reasons`
                };
            }
        }
        return { valid: true, headers };
    } catch (error) {
        return {
            valid: false,
            error: i18n.t('msgInvalidJSON') || `Invalid JSON format: ${error.message}`
        };
    }
}

function generateId() {
    return Date.now().toString(36) + Math.random().toString(36).substr(2);
}

function getMatchTypeLabel(matchType) {
    const labels = {
        'exact': i18n.t('matchTypeExact'),
        'contains': i18n.t('matchTypeContains'),
        'startsWith': i18n.t('matchTypeStartsWith'),
        'regex': i18n.t('matchTypeRegex')
    };
    return labels[matchType] || matchType;
}

const ALL_URLS_PERMISSION_KEY = '__all_urls__';

// Group chrome.permissions.getAll() origins into the rows shown on the
// Permissions tab. Broad patterns (<all_urls>, *://*/*, http(s)://*/*) are
// collected separately so they are not mistaken for a domain literally named "*".
function summarizePermissionOrigins(origins) {
    const allUrls = [];
    const byDomain = new Map();
    const add = (key, origin) => {
        if (!byDomain.has(key)) byDomain.set(key, []);
        byDomain.get(key).push(origin);
    };
    for (const origin of origins || []) {
        if (typeof origin !== 'string' || !origin) continue;
        if (origin === '<all_urls>' ||
            origin === '*://*/*' ||
            /^https?:\/\/\*\/\*$/.test(origin)) {
            if (!allUrls.includes(origin)) allUrls.push(origin);
            continue;
        }
        const match = origin.match(/\*:\/\/(\*\.)?([^\/]+)\/\*/);
        if (match) {
            add(match[2], origin);
        } else {
            add(origin, origin);
        }
    }
    return {
        allUrls: allUrls,
        domains: Array.from(byDomain.entries()).map(([domain, grantedOrigins]) => ({
            domain: domain,
            origins: grantedOrigins
        }))
    };
}

// Validate and clean an exported configuration before it is written to storage.
// Unknown or malformed entries are dropped; invalid site domains fail fast.
function normalizeImportedConfig(raw) {
    const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
    const str = (value) => typeof value === 'string' ? value.trim() : '';
    const isSafeId = (value) => typeof value === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(value);
    const toNumber = (value) => (typeof value === 'number' && Number.isFinite(value) && value >= 0) ? Math.floor(value) : 0;

    if (!isObject(raw)) {
        throw new Error('Invalid configuration file format');
    }
    const cfg = raw.config;
    if (!isObject(cfg)) {
        throw new Error('Invalid configuration file format: missing config object');
    }
    if (!Array.isArray(cfg.sites)) {
        throw new Error('Invalid configuration file format: sites must be an array');
    }

    const sanitizeHeaders = (headers) => {
        let parsed = headers;
        if (typeof headers === 'string') {
            try { parsed = JSON.parse(headers); } catch (_) { parsed = null; }
        }
        const clean = {};
        if (isObject(parsed)) {
            for (const [key, value] of Object.entries(parsed)) {
                if (typeof key === 'string' && key.trim() && typeof value === 'string') {
                    clean[key.trim()] = value;
                }
            }
        }
        return clean;
    };

    const sanitizeWebhookUrl = (value) => {
        const url = str(value);
        if (!url) return '';
        try {
            const parsed = new URL(url);
            return (parsed.protocol === 'http:' || parsed.protocol === 'https:') ? url : '';
        } catch (_) {
            return '';
        }
    };

    const sanitizeRateLimit = (value) => {
        if (!isObject(value) || !value.enabled) return null;
        const maxRequests = Number(value.maxRequests);
        const windowMs = Number(value.windowMs);
        if (!Number.isFinite(maxRequests) || maxRequests <= 0) return null;
        if (!Number.isFinite(windowMs) || windowMs <= 0) return null;
        return { enabled: true, maxRequests: Math.floor(maxRequests), windowMs: Math.floor(windowMs) };
    };

    const sanitizeBatchMode = (value) => {
        if (!isObject(value) || !value.enabled) return null;
        const maxSize = Number(value.maxSize);
        const maxWaitMs = Number(value.maxWaitMs);
        if (!Number.isFinite(maxSize) || maxSize < 2) return null;
        if (!Number.isFinite(maxWaitMs) || maxWaitMs < 1000) return null;
        return { enabled: true, maxSize: Math.floor(maxSize), maxWaitMs: Math.floor(maxWaitMs) };
    };

    const rawWebhooks = Array.isArray(cfg.savedWebhooks)
        ? cfg.savedWebhooks
        : (Array.isArray(cfg.webhooks) ? cfg.webhooks : []);
    const savedWebhooks = [];
    const seenWebhookIds = new Set();
    for (const rawHook of rawWebhooks.slice(0, 500)) {
        if (!isObject(rawHook)) continue;
        const url = sanitizeWebhookUrl(rawHook.url);
        if (!url) continue;
        let id = isSafeId(rawHook.id) ? rawHook.id : generateId();
        if (seenWebhookIds.has(id)) id = generateId();
        seenWebhookIds.add(id);
        const hook = {
            id,
            name: str(rawHook.name) || url,
            url,
            headers: sanitizeHeaders(rawHook.headers),
            enabled: rawHook.enabled !== false,
            createdAt: (typeof rawHook.createdAt === 'string' && rawHook.createdAt) ? rawHook.createdAt : new Date().toISOString()
        };
        const rateLimit = sanitizeRateLimit(rawHook.rateLimit);
        if (rateLimit) hook.rateLimit = rateLimit;
        const batchMode = sanitizeBatchMode(rawHook.batchMode);
        if (batchMode) hook.batchMode = batchMode;
        savedWebhooks.push(hook);
    }

    const MATCH_TYPES = new Set(['contains', 'exact', 'startsWith', 'regex']);
    const HTTP_METHODS = new Set(['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'HEAD', 'OPTIONS']);
    const STATUS_RANGES = new Set(['all', '2xx', '3xx', '4xx', '5xx']);
    const sites = [];
    const seenSiteIds = new Set();
    for (const rawSite of cfg.sites.slice(0, 200)) {
        if (!isObject(rawSite)) continue;
        const domainRaw = str(rawSite.domain).toLowerCase();
        if (!domainRaw || !validateDomain(domainRaw)) {
            throw new Error(`Invalid configuration file format: invalid site domain "${domainRaw}"`);
        }
        let siteId = isSafeId(rawSite.id) ? rawSite.id : generateId();
        if (seenSiteIds.has(siteId)) siteId = generateId();
        seenSiteIds.add(siteId);
        const site = {
            id: siteId,
            name: str(rawSite.name) || domainRaw,
            domain: domainRaw,
            enabled: rawSite.enabled !== false,
            apis: []
        };
        const rawApis = Array.isArray(rawSite.apis) ? rawSite.apis.slice(0, 200) : [];
        for (const rawApi of rawApis) {
            if (!isObject(rawApi)) continue;
            const pattern = str(rawApi.pattern);
            if (!pattern) continue;
            const api = {
                id: isSafeId(rawApi.id) ? rawApi.id : generateId(),
                name: str(rawApi.name) || pattern,
                pattern,
                matchType: MATCH_TYPES.has(rawApi.matchType) ? rawApi.matchType : 'contains',
                enabled: rawApi.enabled !== false,
                webhooks: []
            };
            if (Array.isArray(rawApi.httpMethods)) {
                const methods = rawApi.httpMethods
                    .map(m => typeof m === 'string' ? m.toUpperCase() : '')
                    .filter(m => HTTP_METHODS.has(m));
                if (methods.length > 0) api.httpMethods = methods;
            }
            if (isObject(rawApi.statusCodes) && rawApi.statusCodes.enabled === true && Array.isArray(rawApi.statusCodes.ranges)) {
                const ranges = rawApi.statusCodes.ranges.filter(r =>
                    (typeof r === 'string' && STATUS_RANGES.has(r)) ||
                    (typeof r === 'number' && Number.isFinite(r))
                );
                if (ranges.length > 0) api.statusCodes = { enabled: true, ranges };
            }
            if (isObject(rawApi.extraParams)) {
                const cleanParams = {};
                for (const [key, value] of Object.entries(rawApi.extraParams)) {
                    const name = str(key);
                    if (!name) continue;
                    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
                        cleanParams[name] = value;
                    }
                }
                if (Object.keys(cleanParams).length > 0) api.extraParams = cleanParams;
            }
            const rawTargets = Array.isArray(rawApi.webhooks)
                ? rawApi.webhooks
                : (Array.isArray(rawApi.forwardTo) ? rawApi.forwardTo : []);
            for (const rawTarget of rawTargets.slice(0, 100)) {
                if (!isObject(rawTarget)) continue;
                const isInline = rawTarget.type === 'inline' ||
                    (!rawTarget.type && !rawTarget.webhookId && rawTarget.url);
                if (isInline) {
                    const url = sanitizeWebhookUrl(rawTarget.url);
                    if (!url) continue;
                    api.webhooks.push({
                        type: 'inline',
                        url,
                        headers: sanitizeHeaders(rawTarget.headers),
                        enabled: rawTarget.enabled !== false
                    });
                } else if (rawTarget.type === 'reference' || rawTarget.webhookId) {
                    const webhookId = str(rawTarget.webhookId);
                    if (!webhookId) continue;
                    api.webhooks.push({
                        type: 'reference',
                        webhookId,
                        enabled: rawTarget.enabled !== false
                    });
                }
            }
            site.apis.push(api);
        }
        sites.push(site);
    }

    const rawGlobal = isObject(cfg.globalConfig) ? cfg.globalConfig : {};
    const globalConfig = { enableMonitoring: rawGlobal.enableMonitoring !== false };

    // Optional statistics import: only accept the expected shape, otherwise ignore.
    let captureStats = null;
    if (isObject(raw.stats) && isObject(raw.stats.captureStats)) {
        const s = raw.stats.captureStats;
        const normalized = {
            totalCount: toNumber(s.totalCount),
            lastCaptureTime: typeof s.lastCaptureTime === 'string' ? s.lastCaptureTime : null,
            siteStats: {},
            dailyStats: {}
        };
        let siteCount = 0;
        if (isObject(s.siteStats)) {
            for (const [domain, siteData] of Object.entries(s.siteStats)) {
                if (siteCount >= 20) break;
                if (typeof domain !== 'string' || !isObject(siteData)) continue;
                const cleanSite = {
                    count: toNumber(siteData.count),
                    lastTime: typeof siteData.lastTime === 'string' ? siteData.lastTime : null,
                    apis: {}
                };
                let apiCount = 0;
                if (isObject(siteData.apis)) {
                    for (const [apiUrl, apiData] of Object.entries(siteData.apis)) {
                        if (apiCount >= 100) break;
                        if (typeof apiUrl !== 'string' || !isObject(apiData)) continue;
                        cleanSite.apis[apiUrl] = {
                            count: toNumber(apiData.count),
                            lastTime: typeof apiData.lastTime === 'string' ? apiData.lastTime : null,
                            method: typeof apiData.method === 'string' ? apiData.method : 'GET'
                        };
                        apiCount++;
                    }
                }
                normalized.siteStats[domain] = cleanSite;
                siteCount++;
            }
        }
        let dayCount = 0;
        if (isObject(s.dailyStats)) {
            for (const [day, bucket] of Object.entries(s.dailyStats)) {
                if (dayCount >= 31) break;
                if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !isObject(bucket)) continue;
                const cleanBucket = { total: toNumber(bucket.total), sites: {} };
                if (isObject(bucket.sites)) {
                    for (const [domain, count] of Object.entries(bucket.sites)) {
                        if (typeof domain === 'string') cleanBucket.sites[domain] = toNumber(count);
                    }
                }
                normalized.dailyStats[day] = cleanBucket;
                dayCount++;
            }
        }
        captureStats = normalized;
    }

    return {
        config: { savedWebhooks, sites, globalConfig, configVersion: 2 },
        stats: captureStats
    };
}
