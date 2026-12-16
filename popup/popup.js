// API Mirror - Popup Script

document.addEventListener('DOMContentLoaded', function() {
    // DOM elements
    const monitorStatus = document.getElementById('monitorStatus');
    const captureCount = document.getElementById('captureCount');
    const openConfigBtn = document.getElementById('openConfigBtn');
    const dataList = document.getElementById('dataList');
    const clearDataBtn = document.getElementById('clearDataBtn');
    const messageDiv = document.getElementById('message');
    const periodTabs = document.getElementById('periodTabs');

    // Currently selected period: 'today' | '7d' | '30d' | 'all'
    let currentPeriod = 'all';

    // Load configuration and data
    loadConfig();
    loadStats();

    // Refresh statistics every 10 seconds (reduced from 3s to minimize resource usage)
    const statsInterval = setInterval(loadStats, 10000);

    // Clean up interval when popup is closed to prevent memory leak
    window.addEventListener('unload', () => {
        clearInterval(statsInterval);
    });

    // Event listeners
    openConfigBtn.addEventListener('click', openConfigPage);
    clearDataBtn.addEventListener('click', clearData);

    // Period tab switching
    periodTabs.addEventListener('click', (e) => {
        const btn = e.target.closest('.period-tab');
        if (!btn) return;
        const period = btn.dataset.period;
        if (!period || period === currentPeriod) return;
        currentPeriod = period;
        // Update active state
        periodTabs.querySelectorAll('.period-tab').forEach(b => {
            b.classList.toggle('active', b === btn);
        });
        loadStats();
    });
    
    // Open configuration page
    function openConfigPage() {
        chrome.runtime.openOptionsPage();
    }
    
    // Load configuration
    function loadConfig() {
        chrome.runtime.sendMessage({ type: 'GET_CONFIG' }, (response) => {
            // CRITICAL: Check for runtime errors
            if (chrome.runtime.lastError) {
                console.warn('[Popup] Failed to load config:', chrome.runtime.lastError.message);
                return;
            }
            
            if (response && response.config) {
                const config = response.config;
                
                // Update monitoring status
                const enabled = config.globalConfig && config.globalConfig.enableMonitoring !== false;
                updateMonitorStatus(enabled);
            }
        });
    }
    
    // Update monitoring status
    function updateMonitorStatus(enabled) {
        if (enabled) {
            monitorStatus.textContent = i18n.t('statusRunning');
            monitorStatus.className = 'status-badge status-active';
        } else {
            monitorStatus.textContent = i18n.t('statusStopped');
            monitorStatus.className = 'status-badge status-inactive';
        }
    }
    
    // Load statistics for the currently selected period
    function loadStats() {
        chrome.runtime.sendMessage({ type: 'GET_PERIOD_STATS', period: currentPeriod }, (response) => {
            // CRITICAL: Check for runtime errors
            if (chrome.runtime.lastError) {
                console.warn('[Popup] Failed to load stats:', chrome.runtime.lastError.message);
                return;
            }

            if (response) {
                // Top number reflects the selected period
                captureCount.textContent = response.total || 0;
                renderStats(response.siteStats || {}, response.sites || {});
            }
        });
    }

    // Render statistics. periodSiteCounts maps domain -> count for the active window;
    // for 'all' it equals cumulative siteStats counts. APIs without per-period data
    // are filtered by lastTime when a time-bound period is active.
    function renderStats(siteStats, periodSiteCounts) {
        dataList.innerHTML = '';

        const hasAnyPeriodData = Object.keys(periodSiteCounts || {}).length > 0;
        if (!siteStats || Object.keys(siteStats).length === 0 || !hasAnyPeriodData) {
            dataList.innerHTML = `<div class="empty-message">${i18n.t('noDataCaptured')}</div>`;
            return;
        }

        // Cutoff for filtering APIs by lastTime (only for time-bound periods).
        // Uses (days - 1) so "today" matches computePeriodStats, which counts
        // today as one full day rather than the last 24 hours.
        const days = currentPeriod === 'today' ? 1 : currentPeriod === '7d' ? 7 : currentPeriod === '30d' ? 30 : null;
        const cutoffMs = days !== null ? Date.now() - (days - 1) * 86400000 : null;

        // Collect APIs from sites that have activity in the selected period
        const allAPIs = [];
        Object.entries(siteStats).forEach(([domain, siteData]) => {
            // Skip sites with no activity in the period
            if (!periodSiteCounts[domain]) return;
            Object.entries(siteData.apis || {}).forEach(([apiUrl, apiData]) => {
                // For time-bound periods, only include APIs whose lastTime is within window
                if (cutoffMs !== null) {
                    const lt = apiData.lastTime ? new Date(apiData.lastTime).getTime() : 0;
                    if (!lt || lt < cutoffMs) return;
                }
                allAPIs.push({
                    domain,
                    url: apiUrl,
                    count: apiData.count,
                    lastTime: apiData.lastTime
                });
            });
        });

        if (allAPIs.length === 0) {
            dataList.innerHTML = `<div class="empty-message">${i18n.t('noDataCaptured')}</div>`;
            return;
        }

        // Sort by capture count (cumulative)
        allAPIs.sort((a, b) => b.count - a.count);

        // Show only top 10
        const topAPIs = allAPIs.slice(0, 10);
        
        // Create table header
        const header = document.createElement('div');
        header.className = 'stats-header';
        header.innerHTML = `
            <div class="stats-row">
                <div class="stats-col">${i18n.t('domainApiLabel')}</div>
                <div class="stats-col stats-count">${i18n.t('countLabel')}</div>
            </div>
        `;
        dataList.appendChild(header);
        
        // Render statistics for each API
        topAPIs.forEach(api => {
            const statItem = document.createElement('div');
            statItem.className = 'stats-item';
            
            statItem.innerHTML = `
                <div class="stats-row">
                    <div class="stats-col stats-url" title="${escapeHtml(api.domain)}\n${escapeHtml(api.url)}">
                        <div>${escapeHtml(api.domain)}</div>
                        <div class="stats-url-text">${escapeHtml(api.url)}</div>
                    </div>
                    <div class="stats-col stats-count">${escapeHtml(String(api.count ?? 0))}</div>
                </div>
            `;
            
            dataList.appendChild(statItem);
        });
        
        // Show summary information
        if (allAPIs.length > 10) {
            const summary = document.createElement('div');
            summary.className = 'stats-summary';
            summary.textContent = i18n.t('moreApisNotShown', [allAPIs.length - 10]);
            dataList.appendChild(summary);
        }
    }
    
    // Clear data
    function clearData() {
        if (confirm(i18n.t('confirmClearStats'))) {
            chrome.runtime.sendMessage({ type: 'CLEAR_STATS' }, (response) => {
                // CRITICAL: Check for runtime errors
                if (chrome.runtime.lastError) {
                    console.warn('[Popup] Failed to clear stats:', chrome.runtime.lastError.message);
                    showMessage(i18n.t('msgClearStatsFailed'), 'error');
                    return;
                }
                
                if (response && response.success) {
                    loadStats();
                    showMessage(i18n.t('statsClearedSuccess'), 'success');
                }
            });
        }
    }
    
    // Show message
    function showMessage(text, type = 'info') {
        messageDiv.textContent = text;
        messageDiv.className = `message message-${type}`;
        
        setTimeout(() => {
            messageDiv.className = 'message hidden';
        }, 3000);
    }

    // Escape HTML to prevent XSS
    function escapeHtml(text) {
        if (!text) return '';
        return text
            .replace(/&/g, "&amp;")
            .replace(/</g, "&lt;")
            .replace(/>/g, "&gt;")
            .replace(/"/g, "&quot;")
            .replace(/'/g, "&#039;");
    }
});
