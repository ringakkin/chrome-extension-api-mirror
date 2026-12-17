<div align="center">
    <img src="logo/logo-128.png"/>
    <h1>API Mirror</h1>
    <h3>🪞 Mirror API traffic to your webhooks without disruption</h3>
    <p><em>See Everything. Change Nothing.</em></p>
</div>

A powerful Chrome Extension (Manifest V3) that mirrors API requests from **any website** to your webhook endpoints - capturing complete request/response data without affecting the original traffic.

---

## 🛡️ Core Principles

> **"Never affect the host website" - Site functionality is never affected**

This extension is built on three non-negotiable principles:

### 1️⃣ **No Impact on Site Behaviour**
- ✅ **Fully Asynchronous** - capture never blocks, delays or reorders the original request
- ✅ **Error Isolation** - extension failures cannot crash websites (every capture path is wrapped)
- ✅ **Read-Only Operation** - requests and responses are never modified, only observed
- ✅ **Dynamic Loading** - scripts are injected only on domains you configure, not globally
- ℹ️ **Honest Caveat** - on monitored domains the extension replaces a few global functions (`fetch`, `XMLHttpRequest.open/send/setRequestHeader`, `navigator.sendBeacon`, and `Function.prototype.toString`) with wrappers around the originals. That is how traffic is observed; see [Known Limitations](#-known-limitations)

### 2️⃣ **100% Correct Forwarding**
- ✅ **Complete Data Capture** - Headers, body, status, timing, all preserved
- ✅ **Input Validation** - Rigorous validation throughout codebase
- ✅ **Error Handling** - 100% coverage on all async operations and Chrome APIs
- ✅ **Retry Mechanism** - Auto-retry on network failures (max 2 retries)
- ✅ **Payload Fidelity** - Request headers, response headers, bodies, status and timing preserved for every capture

### 3️⃣ **Lightweight & Secure**
- ✅ **Minimal Resources** - Concurrency limit (10 parallel), queue cap (50), size limit (1MB), streaming body reader
- ✅ **Automatic Cleanup** - Memory managed with WeakMap, periodic cleanup, log rotation (50 entries)
- ✅ **Performance Optimized** - Regex caching, batch mode, parallel forwarding, config caching
- ✅ **Security First** - ReDoS protection, sensitive header filtering (7 types), CSP compliance
- ✅ **Stealth Mode** - `Function.prototype.toString` spoofing, Symbol-based markers, no global variables
- ✅ **Privacy Focus** - Zero data collection, all data goes directly to YOUR webhooks

---

## 🔐 Security & Privacy

### Data Flow & Privacy Guarantee
```
Browser → Extension (Local) → YOUR Webhook
             ↑ No data to developer servers
```

**We DON'T collect ANY data:**
- ❌ No telemetry, analytics, or tracking
- ❌ No data sent to our servers
- ❌ No third-party services
- ✅ 100% local processing → YOUR webhooks only

### Automatic Sensitive Data Filtering

**Sensitive headers automatically removed:**
```
authorization, cookie, set-cookie,
x-api-key, x-auth-token, x-csrf-token,
proxy-authorization
```

**Defense in Depth:**
1. **First Filter**: Content script removes sensitive headers at capture time
2. **Second Filter**: Service worker re-filters before anything leaves the extension
3. **No Remote Code**: No `eval`, no `new Function`, no third-party scripts (MV3 CSP)

⚠️ **Note**: Response bodies may contain sensitive data. Secure your webhooks.

### Legal & Compliance

**⚠️ READ BEFORE USE:**

**✅ Intended Use:**
- Debug YOUR web applications
- Monitor systems YOU have access to
- Development/QA workflows

**❌ Prohibited:**
- Unauthorized data scraping
- Violating website Terms of Service
- Commercial harvesting without permission

**Risks:**
- May violate ToS of monitored sites
- Websites may block your account
- Legal liability for misuse

**Disclaimer:** Developer assumes NO responsibility for misuse. You bear full legal responsibility.

### Reporting Security Issues

Please do not open a public issue for vulnerabilities. Use GitHub's private vulnerability reporting — see [SECURITY.md](SECURITY.md) for scope and expectations.

---

## ✨ Key Features

### Core Capabilities
- **🪞 Non-Intrusive Mirroring** - Captures API data without modifying requests or responses
- **🌐 Universal Monitoring** - Works on any website you configure
- **📦 Complete Data Capture** - Request/response headers, body, status, timing, etc.
- **🎯 Triple Hook Coverage** - Intercepts `fetch()`, `XMLHttpRequest`, and `navigator.sendBeacon`
- **🪝 Webhook Forwarding** - Automatically sends mirrored data to multiple webhook endpoints in parallel
- **🔒 Zero Data Collection** - All data goes directly to YOUR webhooks, we never see it
- **👻 Stealth Mode** - `toString()` spoofing makes hooks invisible to anti-detection scripts
- **⚙️ Flexible Configuration** - Per-site API rules with inline and reusable webhooks
- **💾 Local History** - Keeps recent capture history for review

### Advanced Features
- ✅ **Inline Webhooks** - Quick one-time webhook configurations
- ✅ **Saved Webhooks** - Create reusable webhook templates with custom headers
- ✅ **Multi-Target** - Forward same API data to multiple webhooks simultaneously
- ✅ **Pattern Matching** - Use wildcards to match API URL patterns
- ✅ **Custom Headers** - Add authentication tokens, API keys, etc.
- ✅ **Enable/Disable** - Toggle monitoring per site or per API
- ✅ **HTTP Method Filtering** - Monitor specific HTTP methods (GET/POST/etc)
- ✅ **Status Code Filtering** - Capture only specific response codes
- ✅ **Rate Limiting** - Prevent webhook flooding
- ✅ **Batch Mode** - Aggregate requests before sending; the pending queue is mirrored to local storage, so a background-worker restart cannot lose it

📖 **See [Advanced Features Guide](ADVANCED_FEATURES.md) for detailed documentation**

### Technical Specifications

| Parameter | Value | Purpose |
|-----------|-------|---------|
| Max response body | 1 MB | Prevents OOM; larger responses get metadata-only capture |
| Max request body (string) | 1 MB | Preview only for oversized POST bodies |
| Max concurrent body reads | 10 | Caps JS heap at ~10 MB during burst traffic |
| Capture queue depth | 50 | Drops excess to prevent unbounded memory growth |
| Non-JSON text truncation | 10 KB | Full capture only for JSON responses |
| Webhook timeout | 30 s | AbortController-based, prevents hanging requests |
| Retry on network error | 2 retries | TypeError or timeout only; server 4xx/5xx not retried |
| Batch flush | 10 items / 5 s | Whichever comes first |
| Delivery log retention | 50 entries | Oldest evicted on overflow |
| Stats: max sites | 20 | Oldest evicted |
| Stats: max APIs per site | 100 | Least-used evicted |
| Regex cache | 50 patterns | LRU eviction, ReDoS-safe |
| Rate limit state | In-memory, lazy reset | Cleared when the service worker suspends (~30 s idle) |
| Storage flush debounce | 2 s | Batches stats + logs writes |

---

## 🚀 Use Cases

| Scenario | Description |
|----------|-------------|
| **API Debugging** | Mirror production API calls without backend access or code changes |
| **Integration Testing** | Forward mirrored data to test automation systems |
| **Data Logging** | Archive API requests to your database or analytics platform |
| **Workflow Automation** | Trigger actions based on specific API patterns (via webhooks) |
| **Development & QA** | Inspect API behavior across different environments |
| **Third-Party APIs** | Monitor calls to external services you don't control |

---

## 🎯 Core Design Principles

### Critical Principles (P0)

**1. Non-Intrusive Operation**
- Asynchronous processing: API capture never blocks original requests
- Immediate response: Always returns original Response first, processes in background
- Error isolation: Extension failures don't crash websites
- Transparent interception: Only "mirrors" data, never modifies requests/responses
- Response cloning protection: Graceful degradation on clone failures

**2. Targeted Monitoring**
- Dynamic injection: Scripts only loaded on user-configured domains
- On-demand loading: Unconfigured websites remain completely unaffected
- Permission control: `optional_host_permissions` lets users decide
- Configuration validation: Every request checked against user's API rules

**3. Minimal Resource Usage**
- Dynamic script injection: Avoids global script loading
- Concurrency control: Max 10 parallel body reads, 50-item queue cap
- Streaming body reader: Aborts early when response exceeds 1MB (prevents OOM for chunked/gzip)
- Response size limits: 1MB unified cap with metadata fallback for larger responses
- Binary detection: Automatically skips images, video, audio, fonts, etc.
- Bounded storage: Limited statistics (20 sites, 100 APIs per site)
- Log rotation: Only keeps latest 50 delivery logs
- Event listeners: Auto-cleanup with `{ once: true }`
- WeakMap usage: Automatic garbage collection for XHR metadata
- Config caching: In-memory cache with thundering-herd protection

**4. Security & Privacy**
- Sensitive header filtering: Auto-removes Authorization, Cookies, API Keys
- Zero data collection: All data goes directly to user's webhooks
- Local storage only: Configurations stay in user's browser
- Origin validation: Message communication validates sources
- Webhook validation: URL format and header security checks

### Important Principles (P1)

**5. Flexible Configuration**
- Multiple match patterns: exact, contains, startsWith, regex
- HTTP method filtering: Monitor specific methods (GET/POST/etc)
- Status code filtering: Capture only success/error responses
- Multi-webhook forwarding: Send same data to multiple endpoints
- Import/Export: Backup and migrate configurations

**6. Production Optimization**
- Rate limiting: Prevents webhook flooding on high-traffic sites
- Batch mode: Reduces network overhead with bulk sending
- Retry mechanism: Auto-retry on network failures (max 2 retries)
- DEBUG mode: Production builds suppress debug logging
- Performance tracking: Records capture counts and forwarding duration

**7. Chrome Store Compliance**
- Manifest V3: Latest extension standard
- Minimal permissions: Only requests necessary permissions
- CSP policy: Content Security Policy protection
- Limited Use Policy: Complies with Chrome privacy requirements
- Clear permission explanations: Users understand why permissions are needed

### Enhancement Principles (P2)

**8. User Experience**
- Trilingual support: Full English, Simplified Chinese and Traditional Chinese internationalization
- Visual statistics: Real-time capture and forwarding status
- Instant updates: Auto-reload tabs after configuration changes
- Error feedback: Detailed logs and success/failure indicators
- Configuration validation: Real-time format checking

**9. Developer-Friendly**
- Clear architecture: Separation of Content Scripts, Bridge, Service Worker
- Auto-migration: Seamless V1 to V2 configuration upgrade
- Backward compatibility: Preserves legacy format fields
- Comprehensive docs: README, security guide, advanced features guide
- Debug mode: Toggle for detailed logging

**10. Reliability**
- Error boundaries: Try-catch on all async operations
- Failure isolation: One failing webhook never blocks the others
- Memory management: Periodic cleanup of expired data
- Auto-reconnect: Re-registers scripts on service worker restart

---

## ⚠️ Known Limitations

| Limitation | Detail |
|---|---|
| Page-level hooks only | Only `fetch`, `XMLHttpRequest` and `navigator.sendBeacon` calls made by page scripts are captured. Browser-initiated requests (`<img>`, `<script>`, `<link>`), requests made by the site's own Service Worker, and iframe requests (`allFrames: false`) are not |
| Early requests | Requests fired before the site config reaches the page (typically inline scripts in `<head>`) are not captured |
| Webhook CORS | The delivery POST is issued by the extension's service worker. Grant host permission for the webhook origin in the **Permissions** tab — without it the browser applies CORS, the delivery is retried twice and then logged as failed, even though the server may have received copies |
| Read-only | Requests and responses are never modified; the extension cannot rewrite, block or replay traffic |
| No `eval` | MV3 forbids `eval`/`new Function` in extension pages, so user-supplied JavaScript transforms are not supported |
| Stealth is best-effort | `Function.prototype.toString` spoofing defeats basic detection, but a determined page can still spot injected hooks (iframe comparison, `Error.stack`) |

---

## 📦 Installation

### Option 1: Chrome Web Store (Recommended)
*Coming soon - awaiting publication*

### Option 2: Manual Installation (Developer Mode)

1. **Download or Clone**
   ```bash
   git clone https://github.com/ringakkin/chrome-extension-api-mirror.git
   ```

2. **Open Chrome Extensions Page**
   - Navigate to `chrome://extensions`
   - Or Menu → More Tools → Extensions

3. **Enable Developer Mode**
   - Toggle the switch in top-right corner

4. **Load Extension**
   - Click "Load unpacked"
   - Select the extension folder
   - Click "Select Folder"

5. **Done!**
   - Extension icon appears in toolbar
   - Click to start configuring
   - **Note**: Content scripts are only injected on sites you configure, ensuring optimal performance

---

## 🛠️ Quick Start Guide

### Step 1: Add a Site Configuration

1. Click the extension icon → **Open Configuration**
2. Click **"+ Add Site"**
3. Enter:
   - **Site Name**: e.g., "My API Server"
   - **Domain Pattern**: e.g., `api.example.com`
     - ✅ Valid: `example.com`, `sub.example.com`, `localhost`, `192.168.1.1`
     - ⚠️ Ports (`localhost:3000`) are accepted but **ignored**: Chrome match patterns and host permissions cannot express a port, so a site is monitored on every port
     - ❌ Invalid: `https://example.com`, `example.com/path`
     - **Note**: No protocol (https://) or paths needed - just the domain/IP
4. Click **Save**
5. Open the **Permissions** tab and grant access — without it, scripts are never injected

### Step 2: Add API Monitoring Rules

1. Under your site, click **"+ Add API"**
2. Configure:
   - **API Pattern**: e.g., `/api/users/*` or `/v1/orders`
   - **Match Type**: Choose "Contains", "Exact", "Starts With", or "Regex"
3. Add webhook target(s) to forward captured data

### Step 3: Configure Webhook Target

**Inline Mode** (Quick setup for temporary testing):
```
Webhook URL: https://your-server.com/api/webhook
Custom Headers (optional):
{
  "Authorization": "Bearer your-token",
  "X-Custom-Header": "value"
}
☑️ Save to library for reuse (optional)
```

**Reference Mode** (Reusable webhook):
1. Go to **"Webhook Library"** tab
2. Create a webhook with name, URL, headers
3. Select it when adding API targets

> Saving a webhook asks for the webhook host's permission so the extension's delivery POST is not blocked by CORS. If you deny it, the webhook still saves and the **Permissions** tab can grant access later.

### Step 4: Test

1. Visit the configured website
2. Trigger an API call matching your pattern
3. Check your webhook endpoint - data should arrive!

---

## 📊 Data Format

The extension sends mirrored API data in this format:

```json
{
  "source": "API Mirror Extension",
  "capturedAt": "2026-01-17T10:30:45.123Z",
  "domain": "api.example.com",
  "url": "https://api.example.com/v1/orders/123",
  "method": "POST",
  "status": 200,
  "statusText": "OK",
  "requestHeaders": {
    "content-type": "application/json",
    "accept": "application/json"
  },
  "responseHeaders": {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store"
  },
  "requestBody": {
    "orderId": "123",
    "quantity": 5
  },
  "responseBody": {
    "success": true,
    "data": { ... }
  }
}
```

---

## 🔧 Advanced Configuration

📖 **For comprehensive advanced features documentation, see [Advanced Features Guide](ADVANCED_FEATURES.md)**

### Webhook Templates

Create reusable webhook configurations for common scenarios:

**Example: Slack Integration**
```json
{
  "name": "Slack Notifications",
  "url": "https://hooks.slack.com/services/YOUR/WEBHOOK/URL",
  "headers": {
    "Content-Type": "application/json"
  }
}
```

**Example: Custom API with Auth**
```json
{
  "name": "Analytics Server",
  "url": "https://analytics.mycompany.com/api/events",
  "headers": {
    "Authorization": "Bearer sk_live_xxxxxxxxxxxxx",
    "X-API-Version": "2024-11-01"
  }
}
```

### Pattern Matching Examples

| Pattern | Match Type | Matches |
|---------|------------|----------|
| `/api/users` | Exact | Only exact path /api/users |
| `/api/users` | Contains | Any URL containing /api/users |
| `/api/users` | Starts With | URLs starting with /api/users |
| `/api/users/.*` | Regex | /api/users/123, /api/users/abc, etc. |
| `.*\.(json|xml)$` | Regex | URLs ending with .json or .xml |

Patterns may be written as a path (`/api/users`) or as a full URL (`https://api.example.com/api/users`). `Exact` and `Starts With` compare against both the pathname and the full URL, so either form works. `Contains` and `Regex` always run against the full URL.

### Multi-Webhook Forwarding

You can forward the same captured API data to multiple webhooks:

1. Add multiple webhook URLs to one API rule
2. Extension sends data to all webhooks **in parallel** (`Promise.allSettled`)
3. Failure in one webhook doesn't affect others

---

## 🔒 Privacy & Security

### ⚠️ Security Notes
This extension includes multiple layers of security protection. See [Advanced Features](ADVANCED_FEATURES.md) for details.

### What Data is Collected?
- Only APIs matching your configured patterns
- Request/response data you explicitly monitor
- **🔒 Sensitive headers are automatically filtered** (Authorization, Cookie, etc.)
- No data sent anywhere except your configured webhooks

Full details: [privacy-policy.html](privacy-policy.html)

### Permissions Explained
- **`storage`** - Save your configuration locally
- **`tabs`** - Detect which sites you're visiting
- **`scripting`** - Inject monitoring scripts dynamically
- **`alarms`** - Wake the service worker to flush queued batch captures
- **`optional_host_permissions`** - Request access only for sites you configure

### 🛡️ Built-in Security Features
- ✅ Automatic sensitive header filtering
- ✅ Response size limits (1MB) to prevent memory issues
- ✅ No remote code execution (MV3 CSP: no `eval`, no `new Function`)
- ✅ Optional permissions model (user control)
- ✅ No data uploaded to cloud

### Best Practices
- ✅ Only monitor APIs you need
- ✅ Use HTTPS webhooks with authentication
- ✅ Review captured data before forwarding sensitive info
- ✅ Disable monitoring when not needed
- ✅ Use environment-specific webhook URLs (dev vs prod)
- ✅ Regularly review and clean up configurations

### 🚨 Login Issues?
If you experience login errors after enabling monitoring, it's likely because the extension is forwarding `authorization` or `cookie` headers to your webhook. These 7 sensitive header types are **automatically filtered** by default. If you still have issues, try disabling monitoring for the affected site temporarily.

---

## 🧪 Example Workflows

### 1. Debug Production Issues
```
Scenario: Users report checkout failures
Setup:
  - Add site: shop.example.com
  - Monitor API: /api/checkout/*
  - Match Type: Contains
  - Webhook: Your debugging server
Result: See exact API calls causing failures
```

### 2. Integration Testing
```
Scenario: Test third-party API integration
Setup:
  - Add site: partner-api.com
  - Monitor API: /api/webhooks/incoming
  - Match Type: Contains
  - Webhook: Your test automation server
Result: Verify data format and trigger test cases
```

### 3. Analytics & Logging
```
Scenario: Track API usage patterns
Setup:
  - Add site: app.mycompany.com
  - Monitor API: /api/v1/
  - Match Type: Starts With
  - Webhook: Your analytics/logging platform
Result: Build dashboards from captured API data
```

---

## 🛠️ Development

### Project Structure
```
├── manifest.json             # Extension configuration (Manifest V3)
├── content-main.js           # MAIN world script (hooks fetch/XHR/sendBeacon)
├── content-bridge.js         # ISOLATED world script (messaging bridge)
├── service-worker.js         # Background worker (config, forwarding, stats)
├── i18n.js                   # Internationalization helper
├── privacy-policy.html       # Privacy policy page
├── SECURITY.md               # Vulnerability reporting policy
├── ADVANCED_FEATURES.md      # Rate limiting, batching, filters, extra params
├── config/
│   ├── config.html           # Configuration UI
│   ├── config-utils.js       # Pure validation/escaping/import-normalisation helpers
│   ├── config.js             # Configuration logic
│   ├── config-transfer.js    # Configuration export / import
│   └── config.css            # UI styles
├── popup/
│   ├── popup.html            # Quick view UI
│   ├── popup.js              # Popup logic
│   └── popup.css             # Popup styles
├── _locales/
│   ├── en/messages.json      # English translations
│   ├── zh_CN/messages.json   # Simplified Chinese translations
│   └── zh_TW/messages.json   # Traditional Chinese translations
├── tests/                    # Zero-dependency behaviour tests
├── .github/                  # CI workflow + locale consistency check
└── logo/                     # Extension icons
```

### Architecture

```
┌─────────────────────┐
│   Target Website    │
│  (e.g., api.com)    │
└──────────┬──────────┘
           │
           │ API Request/Response
           ▼
┌─────────────────────┐
│  content-main.js    │ ← Hooks fetch(), XMLHttpRequest & sendBeacon
│   (MAIN world)      │   Stealth: toString spoofing, Symbol markers
│                     │   Limits: 10 concurrent, 50 queue, 1MB body
└──────────┬──────────┘
           │
           │ window.postMessage (origin-restricted)
           ▼
┌─────────────────────┐
│  content-bridge.js  │ ← Bridges MAIN ↔ ISOLATED world
│  (ISOLATED world)   │   Config relay + data forwarding
└──────────┬──────────┘
           │
           │ chrome.runtime.sendMessage
           ▼
┌─────────────────────┐
│  service-worker.js  │ ← Config cache, stats, rate limiting
│                     │   Batch queue, parallel webhook forwarding
│                     │   Auto-retry (2x) on network failures
└──────────┬──────────┘
           │
           │ HTTP POST (30s timeout)
           ▼
┌─────────────────────┐
│  Your Webhook(s)    │ ← Receive captured data
│                     │   Process/store/analyze
└─────────────────────┘
```

### Debugging

**Service Worker Console:**
```
chrome://extensions → Click "Service Worker"
```

**Content Script Console:**
```
F12 on target website → Console tab
Look for "[API Mirror]" logs (requires DEBUG_MODE = true in content-main.js)
```

**Configuration UI Console:**
```
Right-click extension icon → "Inspect"
```

---

## 🤝 Contributing

Contributions are welcome! Please feel free to submit a Pull Request.

### Development Setup
```bash
git clone https://github.com/ringakkin/chrome-extension-api-mirror.git
cd chrome-extension-api-mirror
# Load in Chrome as unpacked extension
# Make changes and reload extension
```

### Tests & checks

Everything runs on plain Node.js — no `npm install`, no dependencies.

```bash
# Behavior tests: URL/host matching, handshake retry, batch durability, import validation
node tests/run.js

# Syntax check every script
for f in service-worker.js content-main.js content-bridge.js i18n.js config/config-utils.js config/config.js config/config-transfer.js popup/popup.js; do node --check "$f"; done

# Verify en/zh catalogs agree with each other and with the code
node .github/scripts/check-locales.js
```

CI (`.github/workflows/ci.yml`) runs the same commands plus JSON and manifest validation on every push and pull request.

### Real Chrome smoke-test checklist

Unit tests cannot exercise MV3 lifecycle, permissions or real web pages. Before a release, load the unpacked extension in Chrome and verify:

1. **Load & locales** — `chrome://extensions` shows no errors; switch Chrome's UI language between English, Simplified Chinese and Traditional Chinese and confirm the popup, options page, tooltips and extension action title are translated.
2. **Site permission flow** — add a site such as `example.com`; saving shows the warning until access is granted; granting in the **Permissions** tab adds the site and subdomain patterns; revoking (including a broad **All URLs** grant) removes them and stops capture.
3. **Webhook permission prompt** — add a webhook on a host without permission; saving requests that host's permission, and a denied prompt shows the warning but still saves the webhook.
4. **Capture & forwarding** — open a configured site, trigger a matching request, and confirm the webhook receives it, the **Statistics** tab updates immediately and a delivery log is written.
5. **Service worker lifecycle** — in the service worker DevTools, click **Stop** right after a capture and after enabling batch mode with a 30s wait; confirm statistics/logs and queued batch items survive and flush after the worker restarts (batch mode may duplicate on crash, which is expected at-least-once behavior).
6. **Handshake retries** — load the site, then restore it from the back/forward cache or switch tabs back; capture must resume without reloading the page.
7. **Import / export** — export a config, import it, and verify sites, webhooks, advanced options and stats are restored; importing a malformed file (invalid site domain, non-array sites, wrong JSON) is rejected with an error.
8. **Permissions tab wildcards** — grant a broad host permission; it appears as a single **All URLs** row and revoking it removes the wildcard origins.
9. **CI parity** — `node tests/run.js` and `node .github/scripts/check-locales.js` pass locally from the repo root.

---

## 📄 License

MIT License - See [LICENSE](LICENSE) file for details

---

## 🙏 Acknowledgments

- Started from the [Chrome Extension v3 Starter Template](https://github.com/SimGus/chrome-extension-v3-starter) by SimGus (MIT), whose copyright notice is kept in [LICENSE](LICENSE)
- Built with Chrome Extension Manifest V3 APIs

---

## 📞 Support

- **Issues**: [github.com/ringakkin/chrome-extension-api-mirror/issues](https://github.com/ringakkin/chrome-extension-api-mirror/issues)
- **Repository**: [github.com/ringakkin/chrome-extension-api-mirror](https://github.com/ringakkin/chrome-extension-api-mirror)

---

<div align="center">
Made with ❤️ for the developer community
</div>
