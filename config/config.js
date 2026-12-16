// API Mirror - Configuration Management Page Script V2
// Supports inline + reference hybrid mode

// Debug logging. Flip to true to trace configuration changes in the page console.
// The service worker keeps its own DEBUG_MODE flag (service-worker.js).
const DEBUG_MODE = false;

function debugLog(...args) {
    if (DEBUG_MODE) {
        console.log('[Config]', ...args);
    }
}

let config = null;
let currentEditingWebhook = null;
let currentEditingSite = null;
let currentEditingAPI = null;
let currentAPIWebhooks = []; // Current API's webhook configuration list
let temporaryAPIs = []; // Temporary APIs for new site before saving

// Custom confirm dialog function
function showConfirmDialog(options) {
    return new Promise((resolve) => {
        const dialog = document.getElementById('confirmDialog');
        const title = document.getElementById('confirmDialogTitle');
        const message = document.getElementById('confirmDialogMessage');
        const confirmBtn = document.getElementById('confirmDialogConfirm');
        const cancelBtn = document.getElementById('confirmDialogCancel');
        
        // Set content
        title.textContent = options.title || i18n.t('msgConfirmOperation');
        message.textContent = options.message || '';
        
        // Set button style and text
        confirmBtn.className = options.confirmType === 'danger' ? 'btn-danger' : 'btn-primary';
        if (options.confirmText) {
            confirmBtn.querySelector('span').textContent = options.confirmText;
        } else {
            confirmBtn.querySelector('span').setAttribute('data-i18n', 'btnConfirm');
            confirmBtn.querySelector('span').textContent = i18n.t('btnConfirm');
        }
        
        if (options.cancelText) {
            cancelBtn.querySelector('span').textContent = options.cancelText;
        } else {
            cancelBtn.querySelector('span').setAttribute('data-i18n', 'btnCancel');
            cancelBtn.querySelector('span').textContent = i18n.t('btnCancel');
        }
        
        // Show dialog
        dialog.classList.remove('hidden');
        
        // Handle confirm
        const handleConfirm = () => {
            dialog.classList.add('hidden');
            cleanup();
            resolve(true);
        };
        
        // Handle cancel
        const handleCancel = () => {
            dialog.classList.add('hidden');
            cleanup();
            resolve(false);
        };
        
        // Cleanup function
        const cleanup = () => {
            confirmBtn.removeEventListener('click', handleConfirm);
            cancelBtn.removeEventListener('click', handleCancel);
            dialog.removeEventListener('click', handleBackdropClick);
        };
        
        // Handle backdrop click
        const handleBackdropClick = (e) => {
            if (e.target === dialog) {
                handleCancel();
            }
        };
        
        // Add event listeners
        confirmBtn.addEventListener('click', handleConfirm);
        cancelBtn.addEventListener('click', handleCancel);
        dialog.addEventListener('click', handleBackdropClick);
    });
}

// Initialize after page load
document.addEventListener('DOMContentLoaded', async () => {
    await loadConfig();
    initializeTabs();
    initializeEventListeners();
    renderAll();
});

// Load configuration (compatible with V1 and V2 formats)
async function loadConfig() {
    debugLog('Loading configuration...');
    // Load from local storage for webhooks and sites (large data)
    const localResult = await chrome.storage.local.get(['webhooks', 'savedWebhooks', 'sites', 'configVersion']);
    // Load from sync storage for global config (small data, synced across devices)
    const syncResult = await chrome.storage.sync.get(['globalConfig']);
    
    config = {
        savedWebhooks: localResult.savedWebhooks || localResult.webhooks || [],
        sites: localResult.sites || [],
        globalConfig: syncResult.globalConfig || {
            // Only enableMonitoring is honoured; bodies are always captured.
            enableMonitoring: true
        },
        configVersion: localResult.configVersion || 1
    };
    
    // Update usage count
    updateWebhookUsageCount();
    
    debugLog('Configuration loaded:', config);
}

// Save configuration
async function saveConfig(showToast = true) {
    debugLog('Saving configuration:', config);
    
    // Update usage count
    updateWebhookUsageCount();
    
    // Notify service worker to update configuration and re-register content scripts
    chrome.runtime.sendMessage({
        type: 'UPDATE_CONFIG',
        config: {
            savedWebhooks: config.savedWebhooks,
            webhooks: config.savedWebhooks,
            sites: config.sites,
            globalConfig: config.globalConfig,
            configVersion: 2
        }
    }, (response) => {
        // CRITICAL: Check for runtime errors
        if (chrome.runtime.lastError) {
            console.error('[Config] Failed to update service worker:', chrome.runtime.lastError.message);
            if (showToast) {
                showMessage('Failed to save configuration', 'error');
            }
            return;
        }
        
        debugLog('Response from service worker:', response);
        
        if (showToast) {
            showMessage(i18n.t('msgConfigSaved'), 'success');
        }

        // The service worker silently skips sites without host permission, which
        // looks like "saved but nothing is captured". Tell the user explicitly.
        const missing = response && response.sitesNeedingPermission;
        if (Array.isArray(missing) && missing.length > 0) {
            setTimeout(() => {
                showMessage(`${i18n.t('permSaveNeedsPermission')}: ${missing.join(', ')}`, 'warning');
            }, 1200);
        }
    });
}

// Load and display all permissions
async function loadPermissionsList() {
    const container = document.getElementById('permissionsList');
    if (!container) return;
    
    try {
        // Get all permissions
        const allPermissions = await chrome.permissions.getAll();
        const origins = allPermissions.origins || [];
        
        // Extract unique domains from origins
        const domains = new Set();
        origins.forEach(origin => {
            // Extract domain from origin pattern like *://example.com/*
            const match = origin.match(/\*:\/\/(\*\.)?([^\/]+)\/\*/);
            if (match) {
                domains.add(match[2]);
            }
        });
        
        if (domains.size === 0) {
            container.innerHTML = `
                <div style="padding: 40px; text-align: center; color: #94a3b8;">
                    <svg xmlns="http://www.w3.org/2000/svg" width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="margin: 0 auto 16px; opacity: 0.5;">
                        <circle cx="12" cy="12" r="10"></circle>
                        <path d="M16 16s-1.5-2-4-2-4 2-4 2"></path>
                        <line x1="9" y1="9" x2="9.01" y2="9"></line>
                        <line x1="15" y1="9" x2="15.01" y2="9"></line>
                    </svg>
                    <div>${i18n.t('permEmptyState')}</div>
                </div>
            `;
            return;
        }
        
        // Get configured site domains for comparison
        const configuredDomains = new Set();
        config.sites.forEach(site => {
            if (site && site.domain) {
                const domain = normalizeDomain(site.domain);
                if (domain) configuredDomains.add(domain);
            }
        });
        
        // Build permission items
        let html = '';
        const sortedDomains = Array.from(domains).sort();
        
        sortedDomains.forEach(domain => {
            const isConfigured = configuredDomains.has(domain);
            const statusBadge = isConfigured 
                ? `<span style="background: #10b981; color: white; padding: 2px 8px; border-radius: 4px; font-size: 12px; margin-left: 10px;">${i18n.t('permConfiguredBadge')}</span>`
                : `<span style="background: #f59e0b; color: white; padding: 2px 8px; border-radius: 4px; font-size: 12px; margin-left: 10px;">${i18n.t('permUnconfiguredBadge')}</span>`;
            
            html += `
                <div class="site-item" style="display: flex; align-items: center; justify-content: space-between; padding: 16px; border: 1px solid #e2e8f0; border-radius: 8px; margin-bottom: 12px;">
                    <div style="flex: 1;">
                        <div style="display: flex; align-items: center;">
                            <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#10b981" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="margin-right: 8px;">
                                <rect x="3" y="11" width="18" height="11" rx="2" ry="2"></rect>
                                <path d="M7 11V7a5 5 0 0 1 9.9-1"></path>
                            </svg>
                            <strong style="font-size: 14px;">${escapeHtml(domain)}</strong>
                            ${statusBadge}
                        </div>
                        <div style="color: #64748b; font-size: 12px; margin-top: 4px; margin-left: 24px;">
                            ${i18n.t('permGrantedPatterns')}: *://${escapeHtml(domain)}/*, *://*.${escapeHtml(domain)}/*
                        </div>
                    </div>
                    <button class="btn-danger revoke-permission-btn" data-domain="${escapeHtml(domain)}" style="padding: 6px 12px; font-size: 13px;">
                        ${i18n.t('permRevokeButton')}
                    </button>
                </div>
            `;
        });
        
        container.innerHTML = html;
        
        // Add event listeners for revoke buttons
        container.querySelectorAll('.revoke-permission-btn').forEach(btn => {
            btn.addEventListener('click', () => {
                const domain = btn.getAttribute('data-domain');
                revokePermissionByDomain(domain);
            });
        });
        
    } catch (error) {
        console.error('Failed to load permissions:', error);
        container.innerHTML = `
            <div style="padding: 40px; text-align: center; color: #ef4444;">
                <div>${i18n.t('permLoadFailed')}: ${escapeHtml(error.message)}</div>
            </div>
        `;
    }
}

// Collect every origin the extension needs:
//  - monitored sites  → required to register content scripts at all
//  - webhook endpoints → required because the service worker's POST is subject to
//                        CORS unless the extension holds host permission for it
async function collectNeededPermissions() {
    const needed = [];
    const seen = new Set();

    const add = (kind, host) => {
        if (!host || seen.has(host)) return;
        seen.add(host);
        needed.push({ kind, host });
    };

    for (const site of config.sites || []) {
        if (site && site.enabled && site.domain) {
            add('site', normalizeDomain(site.domain));
        }
    }

    for (const webhook of config.savedWebhooks || []) {
        if (webhook && webhook.url) add('webhook', hostOfUrl(webhook.url));
    }

    // Inline webhook targets live on the API rules themselves
    for (const site of config.sites || []) {
        for (const api of (site && site.apis) || []) {
            for (const target of (api && api.webhooks) || []) {
                if (target && target.type === 'inline' && target.url) {
                    add('webhook', hostOfUrl(target.url));
                }
            }
        }
    }

    const missing = [];
    for (const entry of needed) {
        try {
            const ok = await chrome.permissions.contains({ origins: [`*://${entry.host}/*`] });
            if (!ok) missing.push(entry);
        } catch (e) {
            console.error('Permission check failed:', e);
        }
    }
    return missing;
}

// Grant permission for every domain that still needs one
async function grantNewPermission() {
    const missing = await collectNeededPermissions();

    if (missing.length === 0) {
        showMessage(i18n.t('permAllAuthorized'), 'success');
        return;
    }

    const lines = missing.map((entry, i) => {
        const kind = i18n.t(entry.kind === 'webhook' ? 'permKindWebhook' : 'permKindSite');
        return `${i + 1}. ${entry.host} (${kind})`;
    }).join('\n');

    const confirmed = await showConfirmDialog({
        title: i18n.t('permDialogTitle'),
        message: `${i18n.t('permDialogMessage')}\n\n${lines}`,
        confirmText: i18n.t('permConfirm'),
        cancelText: i18n.t('btnCancel')
    });

    if (!confirmed) return;

    // chrome.permissions.request() requires a user gesture, and Chrome consumes
    // that gesture when the prompt appears. A per-host loop therefore throws
    // "This function must be called during a user gesture" from the second host
    // onward. Ask once for every origin instead — Chrome lists them in one prompt.
    const origins = [];
    for (const entry of missing) {
        // Only root domains get the subdomain wildcard — matches the pattern
        // registration in the service worker. Webhooks need their exact origin.
        const needsWildcard = entry.kind !== 'webhook'
            && entry.host.includes('.')
            && entry.host.split('.').length === 2
            && !/^\d{1,3}(\.\d{1,3}){3}$/.test(entry.host);
        origins.push(`*://${entry.host}/*`);
        if (needsWildcard) {
            origins.push(`*://*.${entry.host}/*`);
        }
    }

    try {
        const granted = await chrome.permissions.request({ origins });

        if (!granted) {
            showMessage(i18n.t('permDenied'), 'error');
            return;
        }
    } catch (error) {
        console.error('Permission request failed:', error);
        showMessage(`${i18n.t('permFailed')}: ${error.message}`, 'error');
        return;
    }

    showMessage(i18n.t('permGranted'), 'success');
    
    // Reload config to trigger script registration
    setTimeout(() => {
        chrome.runtime.sendMessage({
            type: 'UPDATE_CONFIG',
            config: {
                savedWebhooks: config.savedWebhooks,
                webhooks: config.savedWebhooks,
                sites: config.sites,
                globalConfig: config.globalConfig,
                configVersion: 2
            }
        });
        
        // Refresh permissions list
        loadPermissionsList();
    }, 500);
}

// Revoke permission for a specific domain
async function revokePermissionByDomain(domain) {
    const confirmed = await showConfirmDialog({
        title: i18n.t('permRevokeTitle'),
        message: i18n.t('permRevokeMessage', [domain]),
        confirmText: i18n.t('permRevokeConfirm'),
        cancelText: i18n.t('btnCancel'),
        confirmType: 'danger'
    });
    
    if (!confirmed) return;
    
    const origins = [`*://${domain}/*`, `*://*.${domain}/*`];
    
    try {
        const removed = await chrome.permissions.remove({ origins });
        
        if (removed) {
            showMessage(`${i18n.t('permRevoked')}: ${domain}`, 'success');
            // Reload permissions list
            setTimeout(() => {
                loadPermissionsList();
            }, 500);
        } else {
            showMessage(`${i18n.t('permRevokeFailed')}: ${domain}`, 'error');
        }
    } catch (error) {
        console.error('Failed to revoke permission:', error);
        showMessage(`${i18n.t('permRevokeError')}: ${error.message}`, 'error');
    }
}

// Update Webhook usage count
function updateWebhookUsageCount() {
    // Reset all counts
    config.savedWebhooks.forEach(w => {
        w.usageCount = 0;
        w.usedBy = [];
    });
    
    // Traverse all APIs for statistics
    config.sites.forEach(site => {
        site.apis.forEach(api => {
            const webhooks = api.webhooks || api.forwardTo || [];
            webhooks.forEach(wc => {
                if (wc.type === 'reference' || wc.webhookId) {
                    const webhookId = wc.webhookId;
                    const saved = config.savedWebhooks.find(w => w.id === webhookId);
                    if (saved) {
                        saved.usageCount++;
                        saved.usedBy.push({
                            siteName: site.name,
                            apiName: api.name
                        });
                    }
                }
            });
        });
    });
}

// Check for duplicate Webhook configuration
function checkDuplicateWebhook(url, headers) {
    // Normalize headers object for comparison (sort keys)
    const normalizeHeaders = (h) => {
        if (!h || typeof h !== 'object') return {};
        const sorted = {};
        Object.keys(h).sort().forEach(key => {
            sorted[key] = h[key];
        });
        return sorted;
    };
    
    const headersStr = JSON.stringify(normalizeHeaders(headers));
    
    const existing = config.savedWebhooks.find(w => 
        w.url === url && 
        JSON.stringify(normalizeHeaders(w.headers)) === headersStr
    );
    
    if (existing) {
        return {
            isDuplicate: true,
            webhook: existing
        };
    }
    
    return { isDuplicate: false };
}

// Security validation functions
// Validate webhook URL to prevent SSRF attacks
function validateWebhookURL(url) {
    if (!url || typeof url !== 'string') {
        return { valid: false, error: i18n.t('msgInvalidURL') || 'Invalid URL' };
    }
    
    url = url.trim();
    
    if (url === '') {
        return { valid: false, error: i18n.t('msgURLRequired') || 'URL is required' };
    }
    
    // Check URL format
    try {
        const urlObj = new URL(url);
        
        // Only allow http and https protocols
        if (!['http:', 'https:'].includes(urlObj.protocol)) {
            return { 
                valid: false, 
                error: i18n.t('msgInvalidProtocol') || 'Only HTTP and HTTPS protocols are allowed' 
            };
        }
        
        // Prevent localhost and private IP addresses in production
        const hostname = urlObj.hostname.toLowerCase();
        
        // Allow localhost only for development
        // RFC1918 IPv4 ranges: 10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16.
        // Matched on four octets so hostnames like "10.example.com" are not flagged.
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
        
        // Warn about localhost (but don't block for development)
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
        return { valid: true, headers: {} }; // Empty headers are valid
    }
    
    try {
        const headers = JSON.parse(headersText);
        
        // Must be an object
        if (typeof headers !== 'object' || Array.isArray(headers) || headers === null) {
            return { 
                valid: false, 
                error: i18n.t('msgHeadersNotObject') || 'Headers must be a JSON object' 
            };
        }
        
        // Check each header
        for (const [key, value] of Object.entries(headers)) {
            // Header names should be strings
            if (typeof key !== 'string' || key.trim() === '') {
                return { 
                    valid: false, 
                    error: i18n.t('msgInvalidHeaderName') || 'Invalid header name' 
                };
            }
            
            // Header values should be strings
            if (typeof value !== 'string') {
                return { 
                    valid: false, 
                    error: i18n.t('msgInvalidHeaderValue') || `Invalid header value for "${key}"` 
                };
            }
            
            // Prevent dangerous headers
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

// Show message
function showMessage(text, type = 'info') {
    const messageDiv = document.getElementById('message');
    messageDiv.textContent = text;
    messageDiv.className = `message message-${type}`;
    messageDiv.classList.remove('hidden');
    messageDiv.classList.remove('fade-out');
    
    // Display for 2.5 seconds, then start fade-out animation (0.5s)
    setTimeout(() => {
        messageDiv.classList.add('fade-out');
    }, 2500);
    
    // Hide after animation completes
    setTimeout(() => {
        messageDiv.classList.add('hidden');
    }, 3000);
}

// Initialize tab switching
function initializeTabs() {
    const tabButtons = document.querySelectorAll('.tab-btn');
    tabButtons.forEach(btn => {
        btn.addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            
            const tabId = btn.getAttribute('data-tab');
            debugLog(`Switching to tab: ${tabId}`);
            
            // Remove all active states from buttons
            document.querySelectorAll('.tab-btn').forEach(b => b.classList.remove('active'));
            
            // Remove active from all tab contents (let CSS handle display)
            document.querySelectorAll('.tab-content').forEach(c => {
                c.classList.remove('active');
            });
            
            // Activate current tab button
            btn.classList.add('active');
            
            // Activate current tab content
            const targetTab = document.getElementById(tabId);
            if (targetTab) {
                targetTab.classList.add('active');
            }
            
            // Scroll to top
            window.scrollTo({ top: 0, behavior: 'smooth' });
            
            // Load data when switching tabs
            if (tabId === 'stats-tab') {
                loadStats();
                loadLogs();
            } else if (tabId === 'permissions-tab') {
                loadPermissionsList();
            }
        });
    });
}

// Initialize event listeners
function initializeEventListeners() {
    // Webhook management
    document.getElementById('addWebhookBtn').addEventListener('click', () => openWebhookModal());
    document.getElementById('saveWebhookBtn').addEventListener('click', saveWebhook);
    document.getElementById('testWebhookBtn').addEventListener('click', () => {
        const url = document.getElementById('webhookUrl').value.trim();
        const headersText = document.getElementById('webhookHeaders').value.trim();
        testWebhookConnection(url, headersText);
    });
    document.getElementById('cancelWebhookBtn').addEventListener('click', () => closeModal('webhookModal'));
    
    // Site management
    document.getElementById('addSiteBtn').addEventListener('click', () => openSiteModal());
    document.getElementById('saveSiteBtn').addEventListener('click', saveSite);
    document.getElementById('cancelSiteBtn').addEventListener('click', () => closeSiteModal());
    document.getElementById('addApiBtn').addEventListener('click', () => openAPIModal());
    
    // API management
    document.getElementById('saveApiBtn').addEventListener('click', saveAPI);
    document.getElementById('cancelApiBtn').addEventListener('click', () => closeModal('apiModal'));
    document.getElementById('addWebhookTargetBtn').addEventListener('click', () => openWebhookTargetModal());
    
    // Webhook target management
    document.getElementById('saveWebhookTargetBtn').addEventListener('click', saveWebhookTarget);
    document.getElementById('testWebhookTargetBtn').addEventListener('click', () => {
        const mode = document.querySelector('input[name="webhookMode"]:checked').value;
        let url, headersText;
        
        if (mode === 'inline') {
            url = document.getElementById('inlineWebhookUrl').value.trim();
            headersText = document.getElementById('inlineWebhookHeaders').value.trim();
        } else {
            const webhookId = document.getElementById('savedWebhookSelect').value;
            const webhook = config.savedWebhooks.find(w => w.id === webhookId);
            if (webhook) {
                url = webhook.url;
                headersText = typeof webhook.headers === 'object' ? JSON.stringify(webhook.headers) : webhook.headers;
            }
        }
        testWebhookConnection(url, headersText);
    });
    document.getElementById('cancelWebhookTargetBtn').addEventListener('click', () => closeModal('webhookTargetModal'));
    
    // Permissions management
    document.getElementById('refreshPermissionsBtn').addEventListener('click', loadPermissionsList);
    document.getElementById('grantNewPermissionBtn').addEventListener('click', grantNewPermission);
    
    // Mode switching
    document.querySelectorAll('input[name="webhookMode"]').forEach(radio => {
        radio.addEventListener('change', (e) => {
            const mode = e.target.value;
            document.getElementById('inlineConfigSection').style.display = mode === 'inline' ? 'block' : 'none';
            document.getElementById('referenceConfigSection').style.display = mode === 'reference' ? 'block' : 'none';
        });
    });
    
    // Save to library option
    document.getElementById('saveToLibrary').addEventListener('change', (e) => {
        document.getElementById('libraryNameGroup').style.display = e.target.checked ? 'block' : 'none';
    });
    
    // Manage library link
    document.getElementById('manageWebhooksLink').addEventListener('click', (e) => {
        e.preventDefault();
        closeModal('webhookTargetModal');
        closeModal('apiModal');
        closeModal('siteModal');
        // Switch to Webhook tab
        document.querySelector('[data-tab="webhooks-tab"]').click();
    });
    
    // Statistics management
    document.getElementById('clearStatsBtn').addEventListener('click', clearStats);
    document.getElementById('clearLogsBtn').addEventListener('click', clearLogs);

    // Stats period tab switching
    const statsPeriodTabs = document.getElementById('statsPeriodTabs');
    if (statsPeriodTabs) {
        statsPeriodTabs.addEventListener('click', (e) => {
            const btn = e.target.closest('.period-tab');
            if (!btn) return;
            const period = btn.dataset.period;
            if (!period || period === currentStatsPeriod) return;
            currentStatsPeriod = period;
            statsPeriodTabs.querySelectorAll('.period-tab').forEach(b => {
                b.classList.toggle('active', b === btn);
            });
            loadStats();
        });
    }
    
    // Domain validation on input
    document.getElementById('siteDomain').addEventListener('input', (e) => {
        const input = e.target;
        const value = input.value.trim();
        const errorMsg = document.getElementById('domainError');
        
        if (value === '') {
            // Empty input, clear error
            input.classList.remove('error');
            errorMsg.classList.remove('visible');
        } else if (!validateDomain(value)) {
            // Invalid domain
            input.classList.add('error');
            errorMsg.classList.add('visible');
        } else {
            // Valid domain
            input.classList.remove('error');
            errorMsg.classList.remove('visible');
        }
    });
    
    // Advanced features toggles - Status code filter
    document.getElementById('enableStatusCodeFilter').addEventListener('change', (e) => {
        document.getElementById('statusCodeFilterOptions').style.display = e.target.checked ? 'block' : 'none';
    });
    
    // Advanced features toggles - Rate limit
    document.getElementById('enableRateLimit').addEventListener('change', (e) => {
        document.getElementById('rateLimitOptions').style.display = e.target.checked ? 'block' : 'none';
    });
    
    // Advanced features toggles - Batch mode
    document.getElementById('enableBatchMode').addEventListener('change', (e) => {
        document.getElementById('batchModeOptions').style.display = e.target.checked ? 'block' : 'none';
    });
    
    // Site modal backdrop click handler
    document.getElementById('siteModal').addEventListener('click', (e) => {
        if (e.target === document.getElementById('siteModal')) {
            closeSiteModal();
        }
    });
}

// Render all content
function renderAll() {
    renderWebhooks();
    renderSites();
}

// ========== Webhook Management ==========

function renderWebhooks() {
    const container = document.getElementById('webhooksList');
    if (!config.savedWebhooks || config.savedWebhooks.length === 0) {
        container.innerHTML = `<div class="empty-message">${i18n.t('noWebhooksConfigured')}</div>`;
        return;
    }
    
    container.innerHTML = config.savedWebhooks.map(webhook => {
        const usageCount = webhook.usageCount || 0;
        const usageText = usageCount > 0 ? i18n.t('msgUsedByApis', [usageCount]) : i18n.t('msgNotUsed');
        const isEnabled = webhook.enabled !== false;
        
        return `
            <div class="webhook-item">
                <div class="item-info">
                    <div class="item-title" style="opacity: ${isEnabled ? 1 : 0.5}">${escapeHtml(webhook.name)}</div>
                    <div class="item-subtitle">${escapeHtml(webhook.url)}</div>
                    <div class="item-meta">
                        <span style="color: ${isEnabled ? '#16a34a' : '#dc2626'}">● ${isEnabled ? i18n.t('msgEnabled') : i18n.t('msgDisabled')}</span>
                        <span>•</span>
                        <span>${usageText}</span>
                    </div>
                </div>
                <div class="item-actions">
                    <button class="btn-icon btn-edit" data-webhook-id="${escapeHtml(webhook.id)}" title="${i18n.t('btnEdit')}">
                        <svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                            <path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/>
                            <path d="m15 5 4 4"/>
                        </svg>
                    </button>
                    <button class="btn-icon btn-delete" data-webhook-id="${escapeHtml(webhook.id)}" title="${i18n.t('btnDelete')}">
                        <svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                            <path d="M3 6h18"/>
                            <path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/>
                            <path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/>
                        </svg>
                    </button>
                </div>
            </div>
        `;
    }).join('');
    
    // Add event listeners (event delegation)
    container.querySelectorAll('.btn-edit').forEach(btn => {
        btn.addEventListener('click', () => {
            const webhookId = btn.getAttribute('data-webhook-id');
            editWebhook(webhookId);
        });
    });
    
    container.querySelectorAll('.btn-delete').forEach(btn => {
        btn.addEventListener('click', () => {
            const webhookId = btn.getAttribute('data-webhook-id');
            deleteWebhook(webhookId);
        });
    });
}

function openWebhookModal(webhookId = null) {
    currentEditingWebhook = webhookId;
    const modal = document.getElementById('webhookModal');
    const title = document.getElementById('webhookModalTitle');
    
    if (webhookId) {
        const webhook = config.savedWebhooks.find(w => w.id === webhookId);
        title.textContent = i18n.t('msgEditConfig');
        document.getElementById('webhookName').value = webhook.name;
        document.getElementById('webhookUrl').value = webhook.url;
        document.getElementById('webhookHeaders').value = typeof webhook.headers === 'object' ? 
            JSON.stringify(webhook.headers, null, 2) : (webhook.headers || '');
        document.getElementById('webhookEnabled').checked = webhook.enabled !== false;
        
        // Load advanced features
        if (webhook.rateLimit && webhook.rateLimit.enabled) {
            document.getElementById('enableRateLimit').checked = true;
            document.getElementById('rateLimitOptions').style.display = 'block';
            document.getElementById('rateLimitMaxRequests').value = webhook.rateLimit.maxRequests || 100;
            document.getElementById('rateLimitWindow').value = webhook.rateLimit.windowMs || 60000;
        } else {
            document.getElementById('enableRateLimit').checked = false;
            document.getElementById('rateLimitOptions').style.display = 'none';
        }
        
        if (webhook.batchMode && webhook.batchMode.enabled) {
            document.getElementById('enableBatchMode').checked = true;
            document.getElementById('batchModeOptions').style.display = 'block';
            document.getElementById('batchMaxSize').value = webhook.batchMode.maxSize || 10;
            document.getElementById('batchMaxWait').value = webhook.batchMode.maxWaitMs || 5000;
        } else {
            document.getElementById('enableBatchMode').checked = false;
            document.getElementById('batchModeOptions').style.display = 'none';
        }
    } else {
        title.textContent = i18n.t('msgAddConfig');
        document.getElementById('webhookName').value = '';
        document.getElementById('webhookUrl').value = '';
        document.getElementById('webhookHeaders').value = '';
        document.getElementById('webhookEnabled').checked = true;
        
        // Reset advanced features
        document.getElementById('enableRateLimit').checked = false;
        document.getElementById('rateLimitOptions').style.display = 'none';
        document.getElementById('rateLimitMaxRequests').value = 100;
        document.getElementById('rateLimitWindow').value = 60000;
        document.getElementById('enableBatchMode').checked = false;
        document.getElementById('batchModeOptions').style.display = 'none';
        document.getElementById('batchMaxSize').value = 10;
        document.getElementById('batchMaxWait').value = 5000;
    }
    
    modal.classList.remove('hidden');
}

async function saveWebhook() {
    const name = document.getElementById('webhookName').value.trim();
    const url = document.getElementById('webhookUrl').value.trim();
    const headersText = document.getElementById('webhookHeaders').value.trim();
    const enabled = document.getElementById('webhookEnabled').checked;
    
    // Advanced features
    const enableRateLimit = document.getElementById('enableRateLimit').checked;
    const rateLimitMaxRequests = parseInt(document.getElementById('rateLimitMaxRequests').value, 10) || 100;
    const rateLimitWindow = parseInt(document.getElementById('rateLimitWindow').value, 10) || 60000;
    const enableBatchMode = document.getElementById('enableBatchMode').checked;
    const batchMaxSize = parseInt(document.getElementById('batchMaxSize').value, 10) || 10;
    const batchMaxWait = parseInt(document.getElementById('batchMaxWait').value, 10) || 5000;
    
    if (!name || !url) {
        showMessage(i18n.t('msgPleaseEnterNameAndUrl'), 'error');
        return;
    }
    
    // Validate webhook URL
    const urlValidation = validateWebhookURL(url);
    if (!urlValidation.valid) {
        showMessage(urlValidation.error, 'error');
        return;
    }
    
    // Show warning for localhost URLs
    if (urlValidation.warning) {
        showMessage(urlValidation.warning, 'warning');
    }
    
    // Validate and parse headers
    const headersValidation = validateWebhookHeaders(headersText);
    if (!headersValidation.valid) {
        showMessage(headersValidation.error, 'error');
        return;
    }
    const headers = headersValidation.headers;
    
    const webhook = {
        id: currentEditingWebhook || generateId(),
        name,
        url,
        headers,
        enabled,
        createdAt: currentEditingWebhook ? 
            config.savedWebhooks.find(w => w.id === currentEditingWebhook).createdAt : 
            new Date().toISOString()
    };
    
    // Add advanced features if configured
    if (enableRateLimit) {
        webhook.rateLimit = {
            enabled: true,
            maxRequests: rateLimitMaxRequests,
            windowMs: rateLimitWindow
        };
    }
    
    if (enableBatchMode) {
        webhook.batchMode = {
            enabled: true,
            maxSize: batchMaxSize,
            maxWaitMs: batchMaxWait
        };
    }
    
    if (currentEditingWebhook) {
        const index = config.savedWebhooks.findIndex(w => w.id === currentEditingWebhook);
        
        // Check if used by multiple APIs
        const oldWebhook = config.savedWebhooks[index];
        if (oldWebhook.usageCount > 0 && oldWebhook.usedBy && oldWebhook.usedBy.length > 0) {
            const usageList = oldWebhook.usedBy.map(u => `• ${u.siteName} / ${u.apiName}`).join('\n');
            const confirmMsg = `${i18n.t('msgUsageWarning', [oldWebhook.usageCount])}\n\n` +
                `${i18n.t('msgUsageDetails')}\n${usageList}\n\n` +
                i18n.t('msgConfirmModify');
            
            const confirmed = await showConfirmDialog({
                title: i18n.t('msgEditConfig'),
                message: confirmMsg,
                confirmText: i18n.t('btnSave'),
                confirmType: 'danger'
            });
            
            if (!confirmed) {
                return;
            }
        }
        
        config.savedWebhooks[index] = webhook;
    } else {
        config.savedWebhooks.push(webhook);
    }
    
    saveConfig();
    renderWebhooks();
    closeModal('webhookModal');
}

function editWebhook(webhookId) {
    openWebhookModal(webhookId);
}

async function deleteWebhook(webhookId) {
    const webhook = config.savedWebhooks.find(w => w.id === webhookId);
    
    let confirmed = false;
    if (webhook.usageCount > 0 && webhook.usedBy && webhook.usedBy.length > 0) {
        const usageList = webhook.usedBy.map(u => `• ${u.siteName} / ${u.apiName}`).join('\n');
        const confirmMsg = `${i18n.t('msgUsageWarning', [webhook.usageCount])}\n\n` +
            `${i18n.t('msgUsageDetails')}\n${usageList}\n\n` +
            i18n.t('msgConfirmDelete');
        
        confirmed = await showConfirmDialog({
            title: i18n.t('msgDeleteConfig'),
            message: confirmMsg,
            confirmText: i18n.t('btnDelete'),
            confirmType: 'danger'
        });
    } else {
        confirmed = await showConfirmDialog({
            title: i18n.t('msgDeleteConfig'),
            message: i18n.t('msgConfirmDeleteConfig'),
            confirmText: i18n.t('btnDelete'),
            confirmType: 'danger'
        });
    }
    
    if (!confirmed) {
        return;
    }
    
    config.savedWebhooks = config.savedWebhooks.filter(w => w.id !== webhookId);
    
    // Also remove references from all APIs' webhooks
    config.sites.forEach(site => {
        site.apis.forEach(api => {
            // Handle new format (webhooks array)
            if (api.webhooks) {
                api.webhooks = api.webhooks.filter(wc => wc.webhookId !== webhookId);
            }
            // Handle old format (forwardTo array) - for backward compatibility
            if (api.forwardTo) {
                api.forwardTo = api.forwardTo.filter(wc => wc.webhookId !== webhookId);
            }
        });
    });
    
    await saveConfig(false);
    renderWebhooks();
    renderSites();
    showMessage(i18n.t('msgDeleteSuccess'), 'success');
}

// ========== Site Management ==========

function renderSites() {
    const container = document.getElementById('sitesList');
    if (!config.sites || config.sites.length === 0) {
        container.innerHTML = `<div class="empty-message">${i18n.t('msgNoSites')}</div>`;
        return;
    }
    
    container.innerHTML = config.sites.map(site => {
        const isEnabled = site.enabled;
        return `
        <div class="site-item">
            <div class="item-info">
                <div class="item-title" style="opacity: ${isEnabled ? 1 : 0.5}">${escapeHtml(site.name)}</div>
                <div class="item-subtitle">${escapeHtml(site.domain)}</div>
                <div class="item-meta">
                    <span style="color: ${isEnabled ? '#16a34a' : '#dc2626'}">● ${isEnabled ? i18n.t('msgEnabled') : i18n.t('msgDisabled')}</span>
                    <span>•</span>
                    <span>${site.apis.length} ${i18n.t('msgApiCount')}</span>
                </div>
            </div>
            <div class="item-actions">
                <button class="btn-icon btn-edit" data-site-id="${escapeHtml(site.id)}" title="${i18n.t('btnEdit')}">
                    <svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                        <path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/>
                        <path d="m15 5 4 4"/>
                    </svg>
                </button>
                <button class="btn-icon btn-delete" data-site-id="${escapeHtml(site.id)}" title="${i18n.t('btnDelete')}">
                    <svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                        <path d="M3 6h18"/>
                        <path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/>
                        <path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/>
                    </svg>
                </button>
            </div>
        </div>
    `}).join('');
    
    // Add event listeners
    container.querySelectorAll('.btn-edit').forEach(btn => {
        btn.addEventListener('click', () => {
            const siteId = btn.getAttribute('data-site-id');
            editSite(siteId);
        });
    });
    
    container.querySelectorAll('.btn-delete').forEach(btn => {
        btn.addEventListener('click', () => {
            const siteId = btn.getAttribute('data-site-id');
            deleteSite(siteId);
        });
    });
}

function openSiteModal(siteId = null) {
    currentEditingSite = siteId;
    const modal = document.getElementById('siteModal');
    const title = document.getElementById('siteModalTitle');
    
    // Enable all input fields
    document.getElementById('siteName').disabled = false;
    document.getElementById('siteDomain').disabled = false;
    document.getElementById('siteEnabled').disabled = false;
    
    // Clear any previous error state
    const domainInput = document.getElementById('siteDomain');
    const errorMsg = document.getElementById('domainError');
    domainInput.classList.remove('error');
    errorMsg.classList.remove('visible');
    
    if (siteId) {
        const site = config.sites.find(s => s.id === siteId);
        title.textContent = i18n.t('msgEditSite');
        document.getElementById('siteName').value = site.name;
        document.getElementById('siteDomain').value = site.domain;
        document.getElementById('siteEnabled').checked = site.enabled;
        temporaryAPIs = []; // Clear temporary APIs for existing site
        renderSiteAPIs(site.apis);
    } else {
        title.textContent = i18n.t('msgAddSite');
        document.getElementById('siteName').value = '';
        document.getElementById('siteDomain').value = '';
        document.getElementById('siteEnabled').checked = true;
        temporaryAPIs = []; // Initialize empty temporary APIs for new site
        renderSiteAPIs(temporaryAPIs);
    }
    
    modal.classList.remove('hidden');
}

function renderSiteAPIs(apis) {
    const container = document.getElementById('apisList');
    if (!apis || apis.length === 0) {
        container.innerHTML = `<div class="empty-message">${i18n.t('msgNoApis')}</div>`;
        return;
    }
    
    container.innerHTML = apis.map(api => {
        const webhooks = api.webhooks || api.forwardTo || [];
        const enabledCount = webhooks.filter(wc => wc.enabled !== false).length;
        const isEnabled = api.enabled;
        
        // Build webhook details display
        let webhookDetails = '';
        if (webhooks.length > 0) {
            const webhookInfos = webhooks.map(wc => {
                if (wc.type === 'inline') {
                    return `<div style="font-size: 12px; color: #525252; margin-top: 2px;">• ${escapeHtml(wc.url || '')}</div>`;
                } else if (wc.type === 'reference' || wc.webhookId) {
                    // Handle both new format (type='reference') and old format (webhookId only)
                    const savedWebhook = config.savedWebhooks && config.savedWebhooks.find(w => w.id === wc.webhookId);
                    if (savedWebhook) {
                        return `<div style="font-size: 12px; color: #525252; margin-top: 2px;">• ${escapeHtml(savedWebhook.name || '')}: ${escapeHtml(savedWebhook.url || '')}</div>`;
                    } else {
                        return `<div style="font-size: 12px; color: #dc2626; margin-top: 2px;">• ${i18n.t('msgConfigDeleted')}</div>`;
                    }
                } else {
                    // Fallback for unknown format
                    return `<div style="font-size: 12px; color: #737373; margin-top: 2px;">• ${i18n.t('msgInvalidConfig')}</div>`;
                }
            }).join('');
            webhookDetails = webhookInfos;
        }
        
        return `
            <div class="api-item">
                <div class="api-info">
                    <div class="api-name" style="opacity: ${isEnabled ? 1 : 0.5}">${escapeHtml(api.name)}</div>
                    <div class="api-pattern">${escapeHtml(api.pattern)}</div>
                    <div class="api-meta">
                        <span style="color: ${isEnabled ? '#16a34a' : '#dc2626'}">● ${isEnabled ? i18n.t('msgEnabled') : i18n.t('msgDisabled')}</span>
                        <span>•</span>
                        <span>${i18n.t('msgMatchTypeLabel', [getMatchTypeLabel(api.matchType)])}</span>
                        <span>•</span>
                        <span>${i18n.t('msgForwardToTargets', [enabledCount])}</span>
                    </div>
                    ${webhookDetails}
                </div>
                <div class="item-actions">
                    <button class="btn-icon btn-edit btn-small" data-api-id="${escapeHtml(api.id)}" title="${i18n.t('btnEdit')}">
                        <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                            <path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/>
                            <path d="m15 5 4 4"/>
                        </svg>
                    </button>
                    <button class="btn-icon btn-delete btn-small" data-api-id="${escapeHtml(api.id)}" title="${i18n.t('btnDelete')}">
                        <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                            <path d="M3 6h18"/>
                            <path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/>
                            <path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/>
                        </svg>
                    </button>
                </div>
            </div>
        `;
    }).join('');
    
    // Add event listeners
    container.querySelectorAll('.btn-edit').forEach(btn => {
        btn.addEventListener('click', () => {
            const apiId = btn.getAttribute('data-api-id');
            editAPI(apiId);
        });
    });
    
    container.querySelectorAll('.btn-delete').forEach(btn => {
        btn.addEventListener('click', () => {
            const apiId = btn.getAttribute('data-api-id');
            deleteAPI(apiId);
        });
    });
}

async function saveSite() {
    const name = document.getElementById('siteName').value.trim();
    // Hostnames are lower-case by definition; storing "Example.COM" would never
    // match location.hostname and the site would silently stop working.
    const domain = document.getElementById('siteDomain').value.trim().toLowerCase();
    const enabled = document.getElementById('siteEnabled').checked;
    
    if (!name || !domain) {
        showMessage(i18n.t('msgPleaseEnterNameAndDomain'), 'error');
        return;
    }
    
    // Validate domain format
    if (!validateDomain(domain)) {
        const domainInput = document.getElementById('siteDomain');
        const errorMsg = document.getElementById('domainError');
        domainInput.classList.add('error');
        errorMsg.classList.add('visible');
        showMessage(i18n.t('domainValidationError'), 'error');
        return;
    }
    
    if (currentEditingSite) {
        const site = config.sites.find(s => s.id === currentEditingSite);
        site.name = name;
        site.domain = domain;
        site.enabled = enabled;
        
        saveConfig();
        renderSites();
        closeModal('siteModal');
    } else {
        // When adding new site, include temporary APIs
        const site = {
            id: generateId(),
            name,
            domain,
            enabled,
            apis: [...temporaryAPIs] // Include any APIs added during creation
        };
        config.sites.push(site);
        
        // Clear temporary APIs after saving
        temporaryAPIs = [];
        
        await saveConfig();
        renderSites();
        closeModal('siteModal');
        showMessage(i18n.t('msgSaveSuccess'), 'success');
    }
}

function editSite(siteId) {
    openSiteModal(siteId);
}

async function deleteSite(siteId) {
    const confirmed = await showConfirmDialog({
        title: i18n.t('msgDeleteSite'),
        message: i18n.t('msgConfirmDeleteSite'),
        confirmText: i18n.t('btnDelete'),
        confirmType: 'danger'
    });
    
    if (!confirmed) return;
    
    config.sites = config.sites.filter(s => s.id !== siteId);
    await saveConfig(false);
    renderSites();
    showMessage(i18n.t('msgDeleteSuccess'), 'success');
}

// ========== API Management ==========

function openAPIModal(apiId = null) {
    // Declare site variable at function scope
    let site = null;
    
    // For new sites being added, we work with temporary data
    // For existing sites, we need currentEditingSite to be set
    if (!currentEditingSite) {
        // Check if we're in "add site" mode with unsaved data
        const siteName = document.getElementById('siteName').value.trim();
        const siteDomain = document.getElementById('siteDomain').value.trim();
        
        if (!siteName || !siteDomain) {
            showMessage(i18n.t('msgPleaseEnterNameAndDomain'), 'error');
            return;
        }
        
        // Validate domain format
        if (!validateDomain(siteDomain)) {
            const domainInput = document.getElementById('siteDomain');
            const errorMsg = document.getElementById('domainError');
            domainInput.classList.add('error');
            errorMsg.classList.add('visible');
            showMessage(i18n.t('domainValidationError'), 'error');
            return;
        }
        
        // We're in "add site" mode, allow adding APIs to unsaved site
        // currentAPIWebhooks will hold the temporary API data
    } else {
        // For existing sites, validate the site exists
        site = config.sites.find(s => s.id === currentEditingSite);
        if (!site) {
            showMessage(i18n.t('msgPleaseSelectSite'), 'error');
            return;
        }
    }
    
    currentEditingAPI = apiId;
    const modal = document.getElementById('apiModal');
    const title = document.getElementById('apiModalTitle');
    
    if (apiId) {
        // Find API in either saved site or temporary APIs
        let api;
        if (currentEditingSite && site) {
            api = site.apis.find(a => a.id === apiId);
        } else {
            api = temporaryAPIs.find(a => a.id === apiId);
        }
        
        if (!api) {
            showMessage(i18n.t('msgApiNotFound') || 'API not found', 'error');
            return;
        }
        
        title.textContent = i18n.t('msgEditApi');
        document.getElementById('apiName').value = api.name;
        document.getElementById('apiPattern').value = api.pattern;
        document.getElementById('apiMatchType').value = api.matchType;
        document.getElementById('apiEnabled').checked = api.enabled;
        
        // Load HTTP method filter
        document.querySelectorAll('input[name="httpMethod"]').forEach(cb => {
            cb.checked = api.httpMethods && api.httpMethods.includes(cb.value);
        });
        
        // Load status code filter
        if (api.statusCodes && api.statusCodes.enabled) {
            document.getElementById('enableStatusCodeFilter').checked = true;
            document.getElementById('statusCodeFilterOptions').style.display = 'block';
            document.querySelectorAll('input[name="statusCode"]').forEach(cb => {
                cb.checked = api.statusCodes.ranges && api.statusCodes.ranges.includes(cb.value);
            });
        } else {
            document.getElementById('enableStatusCodeFilter').checked = false;
            document.getElementById('statusCodeFilterOptions').style.display = 'none';
            document.querySelectorAll('input[name="statusCode"]').forEach(cb => {
                cb.checked = false;
            });
        }
        
        // Load extra parameters (API-rule level static key/value pairs merged into webhook URL query)
        const extraParamsEl = document.getElementById('apiExtraParams');
        if (extraParamsEl) {
            if (api.extraParams && typeof api.extraParams === 'object' && Object.keys(api.extraParams).length > 0) {
                extraParamsEl.value = JSON.stringify(api.extraParams, null, 2);
            } else {
                extraParamsEl.value = '';
            }
        }
        
        // Load webhook configuration
        currentAPIWebhooks = api.webhooks || api.forwardTo || [];
        // Convert old format
        currentAPIWebhooks = currentAPIWebhooks.map(wc => {
            if (wc.webhookId && !wc.type) {
                return {
                    type: 'reference',
                    webhookId: wc.webhookId,
                    enabled: wc.enabled !== false
                };
            }
            return wc;
        });
    } else {
        title.textContent = i18n.t('msgAddApi');
        document.getElementById('apiName').value = '';
        document.getElementById('apiPattern').value = '';
        document.getElementById('apiMatchType').value = 'contains';
        document.getElementById('apiEnabled').checked = true;
        
        // Reset filters
        document.querySelectorAll('input[name="httpMethod"]').forEach(cb => {
            cb.checked = false;
        });
        document.getElementById('enableStatusCodeFilter').checked = false;
        document.getElementById('statusCodeFilterOptions').style.display = 'none';
        document.querySelectorAll('input[name="statusCode"]').forEach(cb => {
            cb.checked = false;
        });
        // Reset extra parameters
        const extraParamsEl = document.getElementById('apiExtraParams');
        if (extraParamsEl) extraParamsEl.value = '';
        
        currentAPIWebhooks = [];
    }
    
    renderAPIWebhooks();
    modal.classList.remove('hidden');
}

function renderAPIWebhooks() {
    const container = document.getElementById('apiWebhooksList');
    
    if (currentAPIWebhooks.length === 0) {
        container.innerHTML = `<div class="empty-message">${i18n.t('msgNoTargets')}</div>`;
        return;
    }
    
    container.innerHTML = currentAPIWebhooks.map((wc, index) => {
        let name, url, typeLabel, typeClass;
        
        if (wc.type === 'inline') {
            name = `${i18n.t('msgTempConfig')}-${index + 1}`;
            url = wc.url || '';
            typeLabel = i18n.t('msgTempConfig');
            typeClass = 'type-inline';
        } else {
            const savedWebhook = config.savedWebhooks && config.savedWebhooks.find(w => w.id === wc.webhookId);
            if (savedWebhook) {
                name = savedWebhook.name || 'Unnamed';
                url = savedWebhook.url || '';
                typeLabel = i18n.t('msgSaved');
                typeClass = 'type-reference';
            } else {
                name = i18n.t('msgConfigDeleted');
                url = i18n.t('msgInvalidConfig');
                typeLabel = i18n.t('msgSaved');
                typeClass = 'type-reference';
            }
        }
        
        return `
            <div class="webhook-target-item">
                <div class="webhook-target-info">
                    <div style="display: flex; align-items: center; gap: 8px; margin-bottom: 4px;">
                        <span class="webhook-target-type ${typeClass}">${typeLabel}</span>
                        <div class="webhook-target-name">${escapeHtml(name)}</div>
                    </div>
                    <div class="webhook-target-url">${escapeHtml(url)}</div>
                </div>
                <div class="webhook-target-actions">
                    ${index > 0 ? `<button class="btn-icon btn-small btn-move-up" data-index="${index}" title="Move Up">
                        <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                            <line x1="12" y1="19" x2="12" y2="5"></line>
                            <polyline points="5 12 12 5 19 12"></polyline>
                        </svg>
                    </button>` : ''}
                    ${index < currentAPIWebhooks.length - 1 ? `<button class="btn-icon btn-small btn-move-down" data-index="${index}" title="Move Down">
                        <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                            <line x1="12" y1="5" x2="12" y2="19"></line>
                            <polyline points="19 12 12 19 5 12"></polyline>
                        </svg>
                    </button>` : ''}
                    <button class="btn-icon btn-small btn-remove" data-index="${index}" title="${i18n.t('btnRemove')}">
                        <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                            <path d="M3 6h18"/>
                            <path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/>
                            <path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/>
                        </svg>
                    </button>
                </div>
            </div>
        `;
    }).join('');
    
    // Add event listeners
    container.querySelectorAll('.btn-move-up').forEach(btn => {
        btn.addEventListener('click', () => {
            const index = parseInt(btn.getAttribute('data-index'), 10);
            if (isNaN(index) || index <= 0 || index >= currentAPIWebhooks.length) return;
            const temp = currentAPIWebhooks[index];
            currentAPIWebhooks[index] = currentAPIWebhooks[index - 1];
            currentAPIWebhooks[index - 1] = temp;
            renderAPIWebhooks();
        });
    });
    
    container.querySelectorAll('.btn-move-down').forEach(btn => {
        btn.addEventListener('click', () => {
            const index = parseInt(btn.getAttribute('data-index'), 10);
            if (isNaN(index) || index < 0 || index >= currentAPIWebhooks.length - 1) return;
            const temp = currentAPIWebhooks[index];
            currentAPIWebhooks[index] = currentAPIWebhooks[index + 1];
            currentAPIWebhooks[index + 1] = temp;
            renderAPIWebhooks();
        });
    });
    
    container.querySelectorAll('.btn-remove').forEach(btn => {
        btn.addEventListener('click', () => {
            const index = parseInt(btn.getAttribute('data-index'), 10);
            if (isNaN(index) || index < 0 || index >= currentAPIWebhooks.length) return;
            currentAPIWebhooks.splice(index, 1);
            renderAPIWebhooks();
        });
    });
}

function saveAPI() {
    const name = document.getElementById('apiName').value.trim();
    const pattern = document.getElementById('apiPattern').value.trim();
    const matchType = document.getElementById('apiMatchType').value;
    const enabled = document.getElementById('apiEnabled').checked;
    
    // Get HTTP method filter
    const httpMethodCheckboxes = document.querySelectorAll('input[name="httpMethod"]:checked');
    const httpMethods = Array.from(httpMethodCheckboxes).map(cb => cb.value);
    
    // Get status code filter
    const enableStatusFilter = document.getElementById('enableStatusCodeFilter').checked;
    const statusCodeCheckboxes = document.querySelectorAll('input[name="statusCode"]:checked');
    const statusCodeRanges = Array.from(statusCodeCheckboxes).map(cb => cb.value);
    
    if (!name || !pattern) {
        showMessage(i18n.t('msgPleaseEnterNameAndRule'), 'error');
        return;
    }
    
    // Parse extra parameters (optional). Must be a JSON object with primitive values.
    // Invalid JSON aborts the save so the user notices the problem.
    let extraParams = null;
    const extraParamsEl = document.getElementById('apiExtraParams');
    const extraParamsRaw = extraParamsEl ? extraParamsEl.value.trim() : '';
    if (extraParamsRaw) {
        try {
            const parsed = JSON.parse(extraParamsRaw);
            if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
                showMessage(i18n.t('extraParamsInvalidJson'), 'error');
                return;
            }
            // Keep only meaningful entries (skip empty values, unsupported types)
            const cleaned = {};
            for (const [k, v] of Object.entries(parsed)) {
                if (!k || typeof k !== 'string') continue;
                if (v === undefined || v === null || v === '') continue;
                if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') {
                    cleaned[k.trim()] = v;
                }
            }
            if (Object.keys(cleaned).length > 0) {
                extraParams = cleaned;
            }
        } catch (e) {
            showMessage(i18n.t('extraParamsInvalidJson'), 'error');
            return;
        }
    }
    
    const api = {
        id: currentEditingAPI || generateId(),
        name,
        pattern,
        matchType,
        enabled,
        webhooks: currentAPIWebhooks
    };
    
    // Add filters if configured
    if (httpMethods.length > 0) {
        api.httpMethods = httpMethods;
    }
    
    if (enableStatusFilter && statusCodeRanges.length > 0) {
        api.statusCodes = {
            enabled: true,
            ranges: statusCodeRanges
        };
    }
    
    // Add extra parameters if provided
    if (extraParams) {
        api.extraParams = extraParams;
    }
    
    if (!currentEditingSite) {
        // For new site, add to temporary APIs
        if (currentEditingAPI) {
            const index = temporaryAPIs.findIndex(a => a.id === currentEditingAPI);
            temporaryAPIs[index] = api;
        } else {
            temporaryAPIs.push(api);
        }
        renderSiteAPIs(temporaryAPIs);
    } else {
        // For existing site, save to config
        const site = config.sites.find(s => s.id === currentEditingSite);
        
        if (currentEditingAPI) {
            const index = site.apis.findIndex(a => a.id === currentEditingAPI);
            site.apis[index] = api;
        } else {
            site.apis.push(api);
        }
        
        saveConfig();
        renderSiteAPIs(site.apis);
    }
    
    closeModal('apiModal');
}

function editAPI(apiId) {
    currentEditingAPI = apiId;
    openAPIModal(apiId);
}

async function deleteAPI(apiId) {
    const confirmed = await showConfirmDialog({
        title: i18n.t('msgDeleteApi'),
        message: i18n.t('msgConfirmDeleteApi'),
        confirmText: i18n.t('btnDelete'),
        confirmType: 'danger'
    });
    
    if (!confirmed) return;
    
    if (!currentEditingSite) {
        // Delete from temporary APIs
        temporaryAPIs = temporaryAPIs.filter(a => a.id !== apiId);
        renderSiteAPIs(temporaryAPIs);
    } else {
        // Delete from saved site
        const site = config.sites.find(s => s.id === currentEditingSite);
        site.apis = site.apis.filter(a => a.id !== apiId);
        
        await saveConfig(false);
        renderSiteAPIs(site.apis);
    }
    
    showMessage(i18n.t('msgDeleteSuccess'), 'success');
}

// ========== Webhook Target Management ==========

function openWebhookTargetModal() {
    const modal = document.getElementById('webhookTargetModal');
    
    // Smart default selection
    const hasExisting = config.savedWebhooks && config.savedWebhooks.length > 0;
    const defaultMode = hasExisting ? 'reference' : 'inline';
    
    document.querySelector(`input[name="webhookMode"][value="${defaultMode}"]`).checked = true;
    document.getElementById('inlineConfigSection').style.display = defaultMode === 'inline' ? 'block' : 'none';
    document.getElementById('referenceConfigSection').style.display = defaultMode === 'reference' ? 'block' : 'none';
    
    // Clear inputs
    document.getElementById('inlineWebhookUrl').value = '';
    document.getElementById('inlineWebhookHeaders').value = '';
    document.getElementById('saveToLibrary').checked = false;
    document.getElementById('libraryConfigName').value = '';
    document.getElementById('libraryNameGroup').style.display = 'none';
    
    // Populate saved webhook dropdown
    renderSavedWebhooksSelect();
    
    modal.classList.remove('hidden');
}

function renderSavedWebhooksSelect() {
    const select = document.getElementById('savedWebhookSelect');
    const infoBox = document.getElementById('selectedWebhookInfo');
    
    if (!config.savedWebhooks || config.savedWebhooks.length === 0) {
        select.innerHTML = `<option value="">${i18n.t('msgNoSavedWebhooks')}</option>`;
        infoBox.innerHTML = `<p style="color: #999;">${i18n.t('msgNoSavedConfigs')}</p>`;
        return;
    }
    
    select.innerHTML = config.savedWebhooks.map(w => 
        `<option value="${escapeHtml(w.id)}">${escapeHtml(w.name)} - ${escapeHtml(w.url.substring(0, 40))}...</option>`
    ).join('');
    
    // Show details of first config
    const firstWebhook = config.savedWebhooks[0];
    updateSelectedWebhookInfo(firstWebhook.id);
    
    // Remove old listener, add new one (avoid duplicate binding)
    const newSelect = select.cloneNode(true);
    select.parentNode.replaceChild(newSelect, select);
    
    // Listen to selection changes
    newSelect.addEventListener('change', (e) => {
        updateSelectedWebhookInfo(e.target.value);
    });
}

function updateSelectedWebhookInfo(webhookId) {
    const webhook = config.savedWebhooks.find(w => w.id === webhookId);
    const infoBox = document.getElementById('selectedWebhookInfo');
    
    if (!webhook) {
        infoBox.innerHTML = '';
        return;
    }
    
    const headersStr = webhook.headers ? Object.keys(webhook.headers).join(', ') : i18n.t('msgNoHeaders');
    const usageCount = webhook.usageCount || 0;
    
    infoBox.innerHTML = `
        <p><strong>URL:</strong> ${escapeHtml(webhook.url)}</p>
        <p><strong>${i18n.t('headersLabel')}:</strong> ${escapeHtml(headersStr)}</p>
        <p><strong>${i18n.t('msgUsageInfo')}</strong> ${usageCount > 0 ? i18n.t('msgUsedByApis', [usageCount]) : i18n.t('msgNotUsed')}</p>
    `;
}

async function saveWebhookTarget() {
    const mode = document.querySelector('input[name="webhookMode"]:checked').value;
    
    if (mode === 'inline') {
        // Quick config mode
        const url = document.getElementById('inlineWebhookUrl').value.trim();
        const headersText = document.getElementById('inlineWebhookHeaders').value.trim();
        const saveToLib = document.getElementById('saveToLibrary').checked;
        const libName = document.getElementById('libraryConfigName').value.trim();
        
        if (!url) {
            showMessage(i18n.t('msgPleaseEnterWebhookUrl'), 'error');
            return;
        }
        
        // Validate webhook URL
        const urlValidation = validateWebhookURL(url);
        if (!urlValidation.valid) {
            showMessage(urlValidation.error, 'error');
            return;
        }
        
        // Show warning for localhost URLs
        if (urlValidation.warning) {
            showMessage(urlValidation.warning, 'warning');
        }
        
        // Validate and parse headers
        const headersValidation = validateWebhookHeaders(headersText);
        if (!headersValidation.valid) {
            showMessage(headersValidation.error, 'error');
            return;
        }
        const headers = headersValidation.headers;
        
        // Check for duplicates
        const duplicateCheck = checkDuplicateWebhook(url, headers);
        if (duplicateCheck.isDuplicate) {
            const useExisting = await showConfirmDialog({
                title: i18n.t('msgDuplicateConfig'),
                message: `${i18n.t('msgDuplicateFound')}\n\n${i18n.t('msgUseExistingPrompt', [duplicateCheck.webhook.name])}\n\n${i18n.t('msgUseExistingOrNew')}`,
                confirmText: i18n.t('msgUseExisting'),
                cancelText: i18n.t('msgCreateNew'),
                confirmType: 'primary'
            });
            
            if (useExisting) {
                // Use existing config
                currentAPIWebhooks.push({
                    type: 'reference',
                    webhookId: duplicateCheck.webhook.id,
                    enabled: true
                });
            } else {
                // Create new inline config
                currentAPIWebhooks.push({
                    type: 'inline',
                    url,
                    headers,
                    enabled: true
                });
            }
        } else if (saveToLib) {
            // Save to library
            if (!libName) {
                showMessage(i18n.t('msgPleaseEnterConfigName'), 'error');
                return;
            }
            
            const newWebhook = {
                id: generateId(),
                name: libName,
                url,
                headers,
                enabled: true,
                createdAt: new Date().toISOString()
            };
            
            config.savedWebhooks.push(newWebhook);
            
            // Add reference
            currentAPIWebhooks.push({
                type: 'reference',
                webhookId: newWebhook.id,
                enabled: true
            });
            
            showMessage(i18n.t('msgConfigSavedToLibrary', [libName]), 'success');
        } else {
            // Add inline config
            currentAPIWebhooks.push({
                type: 'inline',
                url,
                headers,
                enabled: true
            });
        }
        
    } else {
        // Reference config mode
        const webhookId = document.getElementById('savedWebhookSelect').value;
        
        if (!webhookId) {
            showMessage(i18n.t('msgPleaseSelectConfig'), 'error');
            return;
        }
        
        // Check if already added
        const alreadyAdded = currentAPIWebhooks.find(wc => 
            wc.type === 'reference' && wc.webhookId === webhookId
        );
        
        if (alreadyAdded) {
            showMessage(i18n.t('msgConfigAlreadyAdded'), 'error');
            return;
        }
        
        currentAPIWebhooks.push({
            type: 'reference',
            webhookId,
            enabled: true
        });
    }
    
    renderAPIWebhooks();
    closeModal('webhookTargetModal');
}

// ========== Statistics Management ==========

// Currently selected stats period: 'today' | '7d' | '30d' | 'all'
let currentStatsPeriod = 'all';

async function loadStats() {
    // Use service worker's GET_PERIOD_STATS so we share the same compute logic
    // (computePeriodStats) across popup and config page.
    const period = currentStatsPeriod;
    const response = await new Promise((resolve) => {
        chrome.runtime.sendMessage({ type: 'GET_PERIOD_STATS', period }, (resp) => {
            if (chrome.runtime.lastError) {
                console.warn('[Config] GET_PERIOD_STATS failed:', chrome.runtime.lastError.message);
                resolve(null);
            } else {
                resolve(resp);
            }
        });
    });

    const siteStats = (response && response.siteStats) || {};
    const periodSiteCounts = (response && response.sites) || {};
    const periodTotal = (response && response.total) || 0;
    renderStats(siteStats, periodSiteCounts, periodTotal);
}

// Render stats with period filtering.
// - For 'all': show every site/API with cumulative counts (legacy behavior).
// - For time-bound periods: show only sites active in the window, and only APIs
//   whose lastTime is within the window. Per-site count uses the window count
//   from `periodSiteCounts`; per-API count remains cumulative (we don't store
//   per-API daily data).
function renderStats(siteStats, periodSiteCounts, periodTotal) {
    const container = document.getElementById('statsContainer');

    if (!periodTotal || periodTotal === 0) {
        container.innerHTML = `<div class="empty-message">${i18n.t('noDataCaptured')}</div>`;
        return;
    }

    const isAll = currentStatsPeriod === 'all';
    const days = currentStatsPeriod === 'today' ? 1 : currentStatsPeriod === '7d' ? 7 : currentStatsPeriod === '30d' ? 30 : null;
    const cutoffMs = days !== null ? Date.now() - days * 86400000 : null;

    let html = `
        <div class="stats-summary">
            <div class="stats-number">${periodTotal}</div>
            <div class="stats-label">${i18n.t('capturedLabel')}</div>
        </div>
    `;

    // Sort sites: for 'all', by cumulative count; for periods, by period count
    const sortedDomains = Object.entries(siteStats)
        .filter(([domain]) => isAll || periodSiteCounts[domain])
        .sort((a, b) => {
            const ac = isAll ? (a[1].count || 0) : (periodSiteCounts[a[0]] || 0);
            const bc = isAll ? (b[1].count || 0) : (periodSiteCounts[b[0]] || 0);
            return bc - ac;
        });

    sortedDomains.forEach(([domain, siteData]) => {
        // Filter APIs by lastTime for time-bound periods
        const apiEntries = Object.entries(siteData.apis || {}).filter(([, apiData]) => {
            if (cutoffMs === null) return true;
            const lt = apiData.lastTime ? new Date(apiData.lastTime).getTime() : 0;
            return lt && lt >= cutoffMs;
        });

        if (apiEntries.length === 0) return; // no APIs to show in this period

        const apiCount = apiEntries.length;
        // For period view, prefer the bucket-summed count (more accurate);
        // for 'all', use cumulative sum from per-API counts.
        const totalSiteCount = isAll
            ? apiEntries.reduce((sum, [, api]) => sum + (api.count || 0), 0)
            : (periodSiteCounts[domain] || 0);

        html += `
            <div class="stats-site">
                <div class="stats-site-header">
                    <div style="display: flex; justify-content: space-between; align-items: center;">
                        <span>${escapeHtml(domain)}</span>
                        <span style="font-weight: 400; color: #737373; font-size: 13px;">${apiCount} APIs • ${totalSiteCount} reqs</span>
                    </div>
                </div>
                <div class="stats-api-list">
        `;

        // Sort APIs by cumulative count desc (we don't have per-period API counts)
        apiEntries.sort((a, b) => (b[1].count || 0) - (a[1].count || 0));
        apiEntries.forEach(([apiUrl, apiData]) => {
            const time = apiData.lastTime ? new Date(apiData.lastTime).toLocaleString() : '';
            html += `
                <div class="stats-api-item">
                    <div class="stats-api-url">${escapeHtml(apiUrl)}</div>
                    <div style="display: flex; align-items: center;">
                        <div class="stats-api-count">${escapeHtml(String(apiData.count ?? 0))}</div>
                        <div class="stats-api-time">${time}</div>
                    </div>
                </div>
            `;
        });

        html += `
                </div>
            </div>
        `;
    });

    // If after filtering nothing remains (all sites' APIs are stale), show empty
    if (sortedDomains.length === 0) {
        container.innerHTML = `<div class="empty-message">${i18n.t('noDataCaptured')}</div>`;
        return;
    }

    container.innerHTML = html;
}

async function clearStats() {
    const confirmed = await showConfirmDialog({
        title: i18n.t('msgClearStats'),
        message: i18n.t('msgConfirmClearAllStats'),
        confirmText: i18n.t('btnClear'),
        confirmType: 'danger'
    });
    
    if (!confirmed) return;
    
    const response = await new Promise((resolve) => {
        chrome.runtime.sendMessage({ type: 'CLEAR_STATS' }, (resp) => {
            if (chrome.runtime.lastError) {
                console.warn('[Config] CLEAR_STATS failed:', chrome.runtime.lastError.message);
                resolve(null);
            } else {
                resolve(resp);
            }
        });
    });

    if (response && response.success) {
        showMessage(i18n.t('msgStatisticsCleared'), 'success');
        loadStats();
    } else {
        showMessage('Failed to clear statistics', 'error');
    }
}

// ========== Utility Functions ==========

function generateId() {
    return Date.now().toString(36) + Math.random().toString(36).substr(2);
}

// Normalise a configured hostname: lower-case, no scheme, no path, no port.
// Must stay in sync with normalizeHost() in service-worker.js — content-script
// match patterns and host permissions cannot express ports, so both strip them.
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

// Hostname of a webhook URL, '' when the URL is malformed.
function hostOfUrl(url) {
    try {
        return new URL(url).hostname.toLowerCase();
    } catch (_) {
        return '';
    }
}

function validateDomain(domain) {
    // Empty domain is invalid
    if (!domain) {
        return false;
    }
    
    // Reject if contains protocol prefix - must be exact match
    if (/^https?:\/\//i.test(domain)) {
        return false;
    }
    
    // Reject if contains any slash (path)
    if (domain.includes('/')) {
        return false;
    }
    
    // Reject common invalid patterns
    if (/^(http:|https:|ftp:|ftps:)/i.test(domain)) {
        return false;
    }
    
    // Extract domain without port for validation
    const domainWithoutPort = domain.split(':')[0];
    
    // Basic domain validation regex
    // Allows: example.com, sub.example.com, example.co.uk, localhost, 192.168.1.1
    const domainRegex = /^(?:[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.)*[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$/;
    const ipRegex = /^(?:(?:25[0-5]|2[0-4][0-9]|[01]?[0-9][0-9]?)\.){3}(?:25[0-5]|2[0-4][0-9]|[01]?[0-9][0-9]?)$/;
    const localhostRegex = /^localhost$/i;
    
    // Validate domain/IP part
    const isValidDomain = domainRegex.test(domainWithoutPort) || 
                          ipRegex.test(domainWithoutPort) || 
                          localhostRegex.test(domainWithoutPort);
    
    if (!isValidDomain) {
        return false;
    }
    
    // If there's a port, validate it
    if (domain.includes(':')) {
        const port = domain.split(':')[1];
        const portNum = parseInt(port, 10);
        if (!port || isNaN(portNum) || portNum < 1 || portNum > 65535) {
            return false;
        }
    }
    
    return true;
}

function closeModal(modalId) {
    document.getElementById(modalId).classList.add('hidden');
}

// Check if there are unsaved changes in site modal
function hasUnsavedSiteChanges() {
    const name = document.getElementById('siteName').value.trim();
    const domain = document.getElementById('siteDomain').value.trim();
    
    // If editing existing site, check if values changed
    if (currentEditingSite) {
        const site = config.sites.find(s => s.id === currentEditingSite);
        if (site) {
            return name !== site.name || 
                   domain !== site.domain || 
                   document.getElementById('siteEnabled').checked !== site.enabled;
        }
    }
    
    // If adding new site, check if any data entered or temporary APIs added
    return (name !== '' || domain !== '' || temporaryAPIs.length > 0);
}

// Close site modal with unsaved changes confirmation
async function closeSiteModal() {
    if (hasUnsavedSiteChanges()) {
        const confirmed = await showConfirmDialog({
            title: i18n.t('msgConfirmCloseWithoutSaving'),
            message: i18n.t('msgUnsavedChangesWillBeLost'),
            confirmText: i18n.t('btnDiscard'),
            cancelText: i18n.t('btnCancel'),
            confirmType: 'danger'
        });
        
        if (!confirmed) {
            return; // User chose to continue editing
        }
        
        // User confirmed to discard changes
        clearSiteModal();
    }
    
    closeModal('siteModal');
}

// Clear all site modal data
function clearSiteModal() {
    // Clear input fields
    document.getElementById('siteName').value = '';
    document.getElementById('siteDomain').value = '';
    document.getElementById('siteEnabled').checked = true;
    
    // Clear error states
    const domainInput = document.getElementById('siteDomain');
    const errorMsg = document.getElementById('domainError');
    domainInput.classList.remove('error');
    errorMsg.classList.remove('visible');
    
    // Clear temporary APIs
    temporaryAPIs = [];
    
    // Reset editing state
    currentEditingSite = null;
    
    // Re-enable input fields (in case they were disabled)
    document.getElementById('siteName').disabled = false;
    document.getElementById('siteDomain').disabled = false;
    document.getElementById('siteEnabled').disabled = false;
}

function escapeHtml(text) {
    if (text === null || text === undefined) return '';
    return String(text)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#039;');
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

// Test Webhook connection
async function testWebhookConnection(url, headersText) {
    if (!url) {
        showMessage(i18n.t('msgPleaseEnterWebhookUrl'), 'error');
        return;
    }
    
    // Validate webhook URL
    const urlValidation = validateWebhookURL(url);
    if (!urlValidation.valid) {
        showMessage(urlValidation.error, 'error');
        return;
    }

    // Validate and parse headers
    let headers = {};
    if (headersText) {
        const headersStr = typeof headersText === 'object' ? JSON.stringify(headersText) : headersText;
        const headersValidation = validateWebhookHeaders(headersStr);
        if (!headersValidation.valid) {
            showMessage(headersValidation.error, 'error');
            return;
        }
        headers = headersValidation.headers;
    }

    const btn = document.activeElement;
    const originalText = btn.innerText;
    btn.disabled = true;
    btn.innerText = 'Testing...';

    try {
        const payload = {
            type: 'ping',
            source: 'API Mirror Extension',
            timestamp: new Date().toISOString()
        };

        const response = await fetch(url, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                ...headers
            },
            body: JSON.stringify(payload)
        });

        if (response.ok) {
            showMessage(i18n.t('msgTestSuccess', [response.status]), 'success');
        } else {
            showMessage(i18n.t('msgTestFailed', [`${response.status} ${response.statusText}`]), 'error');
        }
    } catch (error) {
        showMessage(i18n.t('msgTestFailed', [error.message]), 'error');
    } finally {
        btn.disabled = false;
        btn.innerText = originalText;
    }
}

// Load delivery logs
async function loadLogs() {
    const response = await new Promise((resolve) => {
        chrome.runtime.sendMessage({ type: 'GET_LOGS' }, (resp) => {
            if (chrome.runtime.lastError) {
                console.warn('[Config] GET_LOGS failed:', chrome.runtime.lastError.message);
                resolve(null);
            } else {
                resolve(resp);
            }
        });
    });
    renderLogs((response && response.logs) || []);
}

// Render delivery logs
function renderLogs(logs) {
    const container = document.getElementById('logsContainer');
    
    if (!logs || logs.length === 0) {
        container.innerHTML = `<div class="empty-message">${i18n.t('noLogs')}</div>`;
        return;
    }

    let html = `
        <table class="logs-table">
            <thead>
                <tr>
                    <th>${i18n.t('logTime')}</th>
                    <th>${i18n.t('logSource')}</th>
                    <th>${i18n.t('logTarget')}</th>
                    <th>${i18n.t('logStatus')}</th>
                    <th>${i18n.t('logDuration')}</th>
                </tr>
            </thead>
            <tbody>
    `;

    logs.forEach(log => {
        const time = new Date(log.timestamp).toLocaleString();
        const statusClass = log.success ? 'status-success' : 'status-error';
        const statusText = log.success ? log.status : (log.error || log.status);
        
        // Fallback for old logs
        // Old format: targetUrl stored the Source URL
        // New format: sourceUrl stores Source URL, webhookUrl stores Webhook URL
        const sourceUrl = log.sourceUrl || log.targetUrl || 'Unknown';
        const webhookUrl = log.webhookUrl || '';
        
        html += `
            <tr>
                <td>${time}</td>
                <td title="${escapeHtml(sourceUrl)}">${escapeHtml(sourceUrl.length > 40 ? '...' + sourceUrl.substr(-37) : sourceUrl)}</td>
                <td title="${escapeHtml(webhookUrl)}">${escapeHtml(log.webhookName)}</td>
                <td><span class="status-badge ${statusClass}">${escapeHtml(String(statusText))}</span></td>
                <td>${escapeHtml(String(log.duration ?? 0))}ms</td>
            </tr>
        `;
    });

    html += `</tbody></table>`;
    container.innerHTML = html;
}

// Clear delivery logs
async function clearLogs() {
    const confirmed = await showConfirmDialog({
        title: i18n.t('msgClearLogs'),
        message: i18n.t('msgConfirmClearAllLogs'),
        confirmText: i18n.t('btnClear'),
        confirmType: 'danger'
    });
    
    if (!confirmed) return;
    
    const response = await new Promise((resolve) => {
        chrome.runtime.sendMessage({ type: 'CLEAR_LOGS' }, (resp) => {
            if (chrome.runtime.lastError) {
                console.warn('[Config] CLEAR_LOGS failed:', chrome.runtime.lastError.message);
                resolve(null);
            } else {
                resolve(resp);
            }
        });
    });

    if (response && response.success) {
        showMessage(i18n.t('msgLogsCleared'), 'success');
        loadLogs();
    } else {
        showMessage('Failed to clear logs', 'error');
    }
}

// ============================================================================
// Export / Import Configuration
// ============================================================================

// Export configuration to JSON file
async function exportConfiguration() {
    try {
        // Get all configuration from storage
        const localData = await chrome.storage.local.get(['savedWebhooks', 'webhooks', 'sites', 'configVersion', 'captureStats']);
        const syncData = await chrome.storage.sync.get(['globalConfig']);
        
        // Prepare export data
        const exportData = {
            version: '2.0.0',
            exportedAt: new Date().toISOString(),
            config: {
                // Main configuration
                savedWebhooks: localData.savedWebhooks || localData.webhooks || [],
                sites: localData.sites || [],
                globalConfig: syncData.globalConfig || {},
                configVersion: localData.configVersion || 2
            },
            // Statistics (optional)
            stats: {
                captureStats: localData.captureStats || {}
            }
        };
        
        // Create download link
        const dataStr = JSON.stringify(exportData, null, 2);
        const dataBlob = new Blob([dataStr], { type: 'application/json' });
        const url = URL.createObjectURL(dataBlob);
        
        // Generate filename with timestamp
        const timestamp = new Date().toISOString().replace(/[:.]/g, '-').substring(0, 19);
        const filename = `api-mirror-config-${timestamp}.json`;
        
        // Trigger download
        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
        
        showMessage(i18n.t('msgExportSuccess') || 'Configuration exported successfully', 'success');
        
    } catch (error) {
        console.error('Export failed:', error);
        showMessage(i18n.t('msgExportFailed') || `Export failed: ${error.message}`, 'error');
    }
}

// Import configuration from JSON file
async function importConfiguration(file) {
    try {
        // CRITICAL: Check file size before reading (max 10MB)
        const MAX_FILE_SIZE = 10 * 1024 * 1024; // 10MB
        if (file.size > MAX_FILE_SIZE) {
            throw new Error(`File too large: ${(file.size / 1024 / 1024).toFixed(2)}MB (max 10MB)`);
        }
        
        // Read file
        const text = await file.text();
        
        // CRITICAL: Check text length
        if (text.length > MAX_FILE_SIZE) {
            throw new Error('File content too large');
        }
        
        const importData = JSON.parse(text);
        
        // Validate import data structure
        if (!importData.config) {
            throw new Error('Invalid configuration file format: missing config object');
        }
        
        if (!importData.config.sites || !Array.isArray(importData.config.sites)) {
            throw new Error('Invalid configuration file format: sites must be an array');
        }
        
        // Show confirmation dialog
        const confirmed = await showConfirmDialog({
            title: i18n.t('msgImportConfig') || 'Import Configuration',
            message: i18n.t('msgConfirmImport') || 'This will replace your current configuration. Continue?',
            confirmText: i18n.t('btnImport') || 'Import',
            confirmType: 'warning'
        });
        
        if (!confirmed) return;
        
        // Import configuration
        const configToImport = {
            savedWebhooks: importData.config.savedWebhooks || [],
            sites: importData.config.sites || [],
            globalConfig: importData.config.globalConfig || {},
            configVersion: importData.config.configVersion || 2
        };
        
        // Save to local storage (webhooks and sites - large data)
        await chrome.storage.local.set({
            savedWebhooks: configToImport.savedWebhooks,
            webhooks: configToImport.savedWebhooks,
            sites: configToImport.sites,
            configVersion: configToImport.configVersion
        });
        
        // Save to sync storage (global config - small data)
        await chrome.storage.sync.set({
            globalConfig: configToImport.globalConfig
        });
        
        // Optionally import statistics
        if (importData.stats && importData.stats.captureStats) {
            await chrome.storage.local.set({
                captureStats: importData.stats.captureStats
            });
        }
        
        // Ask the service worker to refresh its cache and re-register the
        // dynamic content scripts for the imported sites.
        await new Promise((resolve) => {
            chrome.runtime.sendMessage({
                type: 'UPDATE_CONFIG',
                config: {
                    savedWebhooks: configToImport.savedWebhooks,
                    webhooks: configToImport.savedWebhooks,
                    sites: configToImport.sites,
                    globalConfig: configToImport.globalConfig,
                    configVersion: 2
                }
            }, (resp) => {
                if (chrome.runtime.lastError) {
                    console.warn('[Config] UPDATE_CONFIG after import failed:', chrome.runtime.lastError.message);
                }
                resolve();
            });
        });
        
        showMessage(i18n.t('msgImportSuccess') || 'Configuration imported successfully', 'success');
        
        // Reload page to refresh all displays
        setTimeout(() => {
            location.reload();
        }, 1000);
        
    } catch (error) {
        console.error('Import failed:', error);
        showMessage(i18n.t('msgImportFailed') || `Import failed: ${error.message}`, 'error');
    }
}

// Event listeners for export/import buttons
document.getElementById('exportConfigBtn')?.addEventListener('click', exportConfiguration);

document.getElementById('importConfigBtn')?.addEventListener('click', () => {
    document.getElementById('importFileInput').click();
});

document.getElementById('importFileInput')?.addEventListener('change', (e) => {
    const file = e.target.files[0];
    if (file) {
        importConfiguration(file);
        // Reset input to allow importing the same file again
        e.target.value = '';
    }
});
