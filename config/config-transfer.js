// API Mirror - Configuration export / import
// Kept in a separate file from config.js to keep the page controller smaller.
// Depends on config-utils.js (normalizeImportedConfig), i18n.js and the dialog
// helpers defined in config.js.

// Export configuration to JSON file
async function exportConfiguration() {
    try {
        const localData = await chrome.storage.local.get(['savedWebhooks', 'webhooks', 'sites', 'configVersion', 'captureStats']);
        const syncData = await chrome.storage.sync.get(['globalConfig']);

        const exportData = {
            version: '2.0.0',
            exportedAt: new Date().toISOString(),
            config: {
                savedWebhooks: localData.savedWebhooks || localData.webhooks || [],
                sites: localData.sites || [],
                globalConfig: syncData.globalConfig || {},
                configVersion: localData.configVersion || 2
            },
            stats: {
                captureStats: localData.captureStats || {}
            }
        };

        const dataStr = JSON.stringify(exportData, null, 2);
        const dataBlob = new Blob([dataStr], { type: 'application/json' });
        const url = URL.createObjectURL(dataBlob);

        const timestamp = new Date().toISOString().replace(/[:.]/g, '-').substring(0, 19);
        const filename = `api-mirror-config-${timestamp}.json`;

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
        showMessage(`${i18n.t('msgExportFailed') || 'Export failed'}: ${error.message}`, 'error');
    }
}

// Import configuration from JSON file
async function importConfiguration(file) {
    try {
        const MAX_FILE_SIZE = 10 * 1024 * 1024;
        if (file.size > MAX_FILE_SIZE) {
            throw new Error(`File too large: ${(file.size / 1024 / 1024).toFixed(2)}MB (max 10MB)`);
        }

        const text = await file.text();
        if (text.length > MAX_FILE_SIZE) {
            throw new Error('File content too large');
        }

        const importData = JSON.parse(text);
        const normalized = normalizeImportedConfig(importData);
        const configToImport = normalized.config;

        const confirmed = await showConfirmDialog({
            title: i18n.t('msgImportConfig') || 'Import Configuration',
            message: i18n.t('msgConfirmImport') || 'This will replace your current configuration. Continue?',
            confirmText: i18n.t('btnImport') || 'Import',
            confirmType: 'warning'
        });
        if (!confirmed) return;

        await chrome.storage.local.set({
            savedWebhooks: configToImport.savedWebhooks,
            webhooks: configToImport.savedWebhooks,
            sites: configToImport.sites,
            configVersion: 2
        });

        await chrome.storage.sync.set({
            globalConfig: configToImport.globalConfig
        });

        if (normalized.stats) {
            await chrome.storage.local.set({
                captureStats: normalized.stats
            });
        }

        // Drop stale in-memory accumulators so the worker re-seeds from the
        // freshly imported statistics, then refresh scripts and caches.
        await sendRuntimeMessage({ type: 'RELOAD_STATS' });
        await sendRuntimeMessage({
            type: 'UPDATE_CONFIG',
            config: configToImport
        });

        showMessage(i18n.t('msgImportSuccess') || 'Configuration imported successfully', 'success');
        setTimeout(() => {
            location.reload();
        }, 1000);
    } catch (error) {
        console.error('Import failed:', error);
        showMessage(`${i18n.t('msgImportFailed') || 'Import failed'}: ${error.message}`, 'error');
    }
}

function sendRuntimeMessage(message) {
    return new Promise((resolve) => {
        try {
            chrome.runtime.sendMessage(message, (response) => {
                if (chrome.runtime.lastError) {
                    console.warn('[Config] Message failed:', chrome.runtime.lastError.message);
                }
                resolve(response);
            });
        } catch (error) {
            console.warn('[Config] Message failed:', error.message);
            resolve(null);
        }
    });
}

document.getElementById('exportConfigBtn')?.addEventListener('click', exportConfiguration);

document.getElementById('importConfigBtn')?.addEventListener('click', () => {
    document.getElementById('importFileInput').click();
});

document.getElementById('importFileInput')?.addEventListener('change', (e) => {
    const file = e.target.files[0];
    if (file) {
        importConfiguration(file);
        e.target.value = '';
    }
});
