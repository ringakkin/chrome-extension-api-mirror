// Behaviour tests for URL / host matching.
//
// Both sides are tested separately because the same rules are implemented twice:
// - service-worker.js : matchDomain / matchURL / normalizeHost  (webhook side)
// - content-main.js   : getMatchingAPIConfig / _pathnameOf      (page side)
// They must agree, otherwise a request is captured on the page but dropped by the
// worker (or the reverse).
const { readSource, extractFunction } = require('./lib/extract');

function loadWorkerMatchers() {
    const src = readSource('service-worker.js');
    const code = ['normalizeHost', 'isRootDomain', 'matchDomain', 'matchURL']
        .map((name) => extractFunction(src, name))
        .join('\n');
    const factory = new Function('debugLog', 'console', code + '\nreturn { normalizeHost, isRootDomain, matchDomain, matchURL };');
    return factory(() => {}, console);
}

function loadPageMatcher() {
    const src = readSource('content-main.js');
    const code = [
        extractFunction(src, '_pathnameOf'),
        extractFunction(src, 'getMatchingAPIConfig')
    ].join('\n');

    const factory = new Function(`
        const _NativeURL = URL;
        const window = { location: { href: 'https://site.test/current/page' } };
        function safeRegexTest(pattern, text) {
            try { return new RegExp(pattern).test(text); } catch (e) { return false; }
        }
        let isConfigured = false;
        let siteConfig = null;
        ${code}
        return {
            set(site) { isConfigured = true; siteConfig = site; },
            match(url, method) {
                const hit = getMatchingAPIConfig(url, method);
                return hit ? hit.pattern : null;
            }
        };
    `);
    return factory();
}

module.exports = async ({ check }) => {
    const { normalizeHost, isRootDomain, matchDomain, matchURL } = loadWorkerMatchers();
    const page = loadPageMatcher();

    // --- normalizeHost -------------------------------------------------------
    check('normalize: strips scheme/user/path/query/port and lowercases',
        normalizeHost('HTTPS://user:pw@Example.COM:8443/a/b?q=1#x'), 'example.com');
    check('normalize: keeps IPv6 brackets, drops port',
        normalizeHost('[::1]:8080'), '[::1]');
    check('normalize: trims trailing dot', normalizeHost('example.com.'), 'example.com');
    check('normalize: rejects non-strings', normalizeHost(null), '');

    // --- matchDomain ---------------------------------------------------------
    check('domain: configured port matches bare hostname',
        matchDomain('localhost:3000', 'localhost'), true);
    check('domain: case-insensitive', matchDomain('Example.COM', 'example.com'), true);
    check('domain: root domain matches subdomain',
        matchDomain('example.com', 'api.example.com'), true);
    check('domain: subdomain does not match root',
        matchDomain('api.example.com', 'example.com'), false);
    check('domain: IP with port matches bare IP',
        matchDomain('192.168.1.5:8080', '192.168.1.5'), true);
    check('domain: unrelated host rejected',
        matchDomain('example.com', 'example.org'), false);
    check('domain: third-level host is not treated as root',
        matchDomain('a.example.co.uk', 'example.co.uk'), false);
    check('domain: multi-part suffix root matches its subdomain',
        matchDomain('example.co.uk', 'api.example.co.uk'), true);
    check('domain: multi-part suffix unrelated host rejected',
        matchDomain('example.co.uk', 'api.example.com'), false);
    check('domain: localhost is not a root domain wildcard',
        matchDomain('localhost', 'sub.localhost'), false);

    // --- isRootDomain --------------------------------------------------------
    check('root: plain two-part domain', isRootDomain('example.com'), true);
    check('root: multi-part public suffix', isRootDomain('example.co.uk'), true);
    check('root: multi-part suffix for CN', isRootDomain('example.com.cn'), true);
    check('root: deeper subdomain not root', isRootDomain('a.example.co.uk'), false);
    check('root: IPv4 literal not root', isRootDomain('192.168.1.1'), false);
    check('root: IPv6 literal not root', isRootDomain('[::1]'), false);
    check('root: unknown three-part suffix not root', isRootDomain('a.b.example'), false);

    // --- matchURL (worker side) ---------------------------------------------
    check('url exact: path pattern matches absolute URL',
        matchURL('https://site.test/api/users/12?x=1', '/api/users/12', 'exact'), true);
    check('url exact: query string ignored',
        matchURL('https://site.test/x?a=/api/users', '/api/users', 'exact'), false);
    check('url exact: full URL pattern still works',
        matchURL('https://site.test/api/users', 'https://site.test/api/users', 'exact'), true);
    check('url startsWith: path pattern',
        matchURL('https://site.test/api/orders/9', '/api/', 'startsWith'), true);
    check('url startsWith: full URL pattern',
        matchURL('https://site.test/api/orders/9', 'https://site.test/api', 'startsWith'), true);
    check('url contains: path substring',
        matchURL('https://site.test/api/users', '/api/', 'contains'), true);
    check('url regex: matches query parameters',
        matchURL('https://site.test/data.json', '\\.json$', 'regex'), true);
    check('url regex: catastrophic pattern rejected',
        matchURL('https://site.test/aaaa', '(.*)*', 'regex'), false);

    // --- getMatchingAPIConfig (page side) -----------------------------------
    page.set({
        enabled: true,
        apis: [
            { enabled: true, pattern: '/api/users/12', matchType: 'exact' },
            { enabled: true, pattern: '/api/orders/', matchType: 'startsWith' },
            { enabled: true, pattern: '/v1/pay', matchType: 'contains', httpMethods: ['POST'] },
            { enabled: false, pattern: '/api/disabled', matchType: 'exact' }
        ]
    });

    check('page exact: path pattern matches', page.match('https://site.test/api/users/12?x=1', 'GET'), '/api/users/12');
    check('page exact: other id not matched', page.match('https://site.test/api/users/99', 'GET'), null);
    check('page startsWith: path pattern matches', page.match('https://site.test/api/orders/7', 'GET'), '/api/orders/');
    check('page contains + method filter: allowed method', page.match('https://site.test/v1/pay', 'POST'), '/v1/pay');
    check('page contains + method filter: rejected method', page.match('https://site.test/v1/pay', 'GET'), null);
    check('page: disabled rule never matches', page.match('https://site.test/api/disabled', 'GET'), null);
    // Callers resolve relative URLs before matching; the matcher tolerates them too
    check('page: relative URL matches via pathname', page.match('/api/users/12', 'GET'), '/api/users/12');
};
