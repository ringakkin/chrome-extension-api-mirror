// Behaviour tests for options-page helpers in config/config-utils.js:
// import schema validation, permission-origin grouping, domain roots and
// validation helpers.
const { readSource } = require('./lib/extract');

function loadUtils() {
    const src = readSource('config/config-utils.js');
    const i18n = { t: (key) => key };
    const factory = new Function('i18n', `${src}
        return {
            ALL_URLS_PERMISSION_KEY,
            escapeHtml,
            normalizeDomain,
            isRootDomain,
            hostOfUrl,
            validateDomain,
            validateWebhookURL,
            validateWebhookHeaders,
            normalizeImportedConfig,
            summarizePermissionOrigins
        };`);
    return factory(i18n);
}

function expectThrow(fn) {
    try {
        fn();
        return false;
    } catch (_) {
        return true;
    }
}

module.exports = async ({ check }) => {
    const utils = loadUtils();

    // ---- normalizeDomain / isRootDomain --------------------------------------
    check('utils: normalizeDomain strips scheme, path and port',
        utils.normalizeDomain('HTTPS://user@Example.COM:8443/path?x=1'),
        'example.com');
    check('utils: isRootDomain accepts two-part domain',
        utils.isRootDomain('example.com'), true);
    check('utils: isRootDomain accepts multi-part suffix',
        utils.isRootDomain('example.co.uk'), true);
    check('utils: isRootDomain rejects deep subdomain',
        utils.isRootDomain('api.example.com'), false);
    check('utils: hostOfUrl returns lowercase hostname',
        utils.hostOfUrl('https://Hooks.Example.com:8443/in'), 'hooks.example.com');
    check('utils: hostOfUrl returns empty for malformed URL',
        utils.hostOfUrl('not a url'), '');

    // ---- validateDomain / validateWebhookURL / headers ----------------------
    check('utils: validateDomain rejects scheme prefix',
        utils.validateDomain('https://example.com'), false);
    check('utils: validateDomain accepts host with port',
        utils.validateDomain('example.com:8080'), true);
    check('utils: validateWebhookURL rejects file protocol',
        utils.validateWebhookURL('file:///etc/passwd').valid, false);
    check('utils: validateWebhookURL accepts https',
        utils.validateWebhookURL('https://hooks.example.com/in').valid, true);
    check('utils: validateWebhookHeaders rejects dangerous header',
        utils.validateWebhookHeaders('{"Host":"evil"}').valid, false);
    check('utils: validateWebhookHeaders accepts normal header',
        utils.validateWebhookHeaders('{"Authorization":"Bearer x"}').valid, true);

    // ---- summarizePermissionOrigins -----------------------------------------
    const summary = utils.summarizePermissionOrigins([
        '*://*/*',
        '<all_urls>',
        'https://*/*',
        '*://example.com/*',
        '*://*.example.com/*',
        '*://api.example.co.uk/*'
    ]);
    check('utils: broad origins grouped separately', summary.allUrls,
        ['*://*/*', '<all_urls>', 'https://*/*']);
    check('utils: wildcard origin not treated as domain', summary.domains.some((d) => d.domain === '*'), false);
    check('utils: same-domain patterns grouped', summary.domains.length, 2);
    const exampleEntry = summary.domains.find((d) => d.domain === 'example.com');
    check('utils: grouped origins preserved', exampleEntry.origins,
        ['*://example.com/*', '*://*.example.com/*']);
    check('utils: subdomain patterns use registrable host',
        summary.domains.some((d) => d.domain === 'api.example.co.uk'), true);

    // ---- normalizeImportedConfig: rejects malformed -------------------------
    check('import: non-object rejected',
        expectThrow(() => utils.normalizeImportedConfig(null)), true);
    check('import: missing config rejected',
        expectThrow(() => utils.normalizeImportedConfig({})), true);
    check('import: non-array sites rejected',
        expectThrow(() => utils.normalizeImportedConfig({ config: { sites: {} } })), true);
    check('import: invalid site domain rejected',
        expectThrow(() => utils.normalizeImportedConfig({
            config: { sites: [{ domain: 'https://bad.example.com', apis: [] }] }
        })), true);

    // ---- normalizeImportedConfig: sanitises valid input ---------------------
    const normalized = utils.normalizeImportedConfig({
        config: {
            savedWebhooks: [
                { id: 'wh1', name: ' Hook ', url: 'https://hooks.example.com/in', headers: '{"X-A":"1"}', enabled: true },
                { id: 'bad', url: 'file:///etc/passwd' }
            ],
            sites: [{
                id: 'site 1',
                name: '',
                domain: 'Example.COM',
                apis: [{
                    name: '',
                    pattern: '/api/orders',
                    matchType: 'bogus',
                    httpMethods: ['post', 'NOPE'],
                    statusCodes: { enabled: true, ranges: ['2xx', 'bad'] },
                    extraParams: { org: 'X1', nested: { no: true } },
                    webhooks: [
                        { type: 'inline', url: 'https://hooks.example.com/a', headers: { A: '1' } },
                        { type: 'reference', webhookId: 'wh1' },
                        { type: 'inline', url: 'ftp://nope' }
                    ]
                }]
            }],
            globalConfig: { enableMonitoring: false }
        },
        stats: {
            captureStats: {
                totalCount: 5,
                siteStats: { 'example.com': { count: 5, apis: { '/x': { count: 5 } } } },
                dailyStats: { '2026-01-01': { total: 5, sites: { 'example.com': 5 } } }
            }
        }
    });

    check('import: invalid webhook URL dropped', normalized.config.savedWebhooks.length, 1);
    check('import: webhook headers string parsed',
        normalized.config.savedWebhooks[0].headers, { 'X-A': '1' });
    check('import: site id regenerated when unsafe', normalized.config.sites[0].id !== 'site 1', true);
    check('import: site name falls back to domain',
        normalized.config.sites[0].name, 'example.com');
    check('import: domain lowercased', normalized.config.sites[0].domain, 'example.com');
    const api = normalized.config.sites[0].apis[0];
    check('import: invalid match type falls back to contains', api.matchType, 'contains');
    check('import: http methods uppercased and filtered', api.httpMethods, ['POST']);
    check('import: invalid status range filtered', api.statusCodes.ranges, ['2xx']);
    check('import: non-primitive extraParams dropped', api.extraParams, { org: 'X1' });
    check('import: invalid inline target dropped', api.webhooks.length, 2);
    check('import: inline target preserved', api.webhooks[0], {
        type: 'inline',
        url: 'https://hooks.example.com/a',
        headers: { A: '1' },
        enabled: true
    });
    check('import: reference target preserved', api.webhooks[1], {
        type: 'reference',
        webhookId: 'wh1',
        enabled: true
    });
    check('import: global config normalised',
        normalized.config.globalConfig, { enableMonitoring: false });
    check('import: stats normalised', normalized.stats, {
        totalCount: 5,
        lastCaptureTime: null,
        siteStats: {
            'example.com': {
                count: 5,
                lastTime: null,
                apis: { '/x': { count: 5, lastTime: null, method: 'GET' } }
            }
        },
        dailyStats: { '2026-01-01': { total: 5, sites: { 'example.com': 5 } } }
    });

    const withoutStats = utils.normalizeImportedConfig({ config: { sites: [] } });
    check('import: missing stats returns null', withoutStats.stats, null);
    check('import: empty config normalises defaults', withoutStats.config.globalConfig,
        { enableMonitoring: true });
    check('import: configVersion forced to 2', withoutStats.config.configVersion, 2);
};
