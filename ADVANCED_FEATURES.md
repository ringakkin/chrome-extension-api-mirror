# Advanced Features Guide

## 🎯 Overview

API Mirror v2.0+ includes powerful advanced features to give you fine-grained control over API monitoring and webhook forwarding.

---

## 🔍 HTTP Method Filtering

### What is it?
Filter API captures by HTTP method (GET, POST, PUT, DELETE, etc.)

### How to use:
1. Edit an API configuration in your site
2. Add `httpMethods` array to the API config:

```json
{
  "name": "User API",
  "pattern": "/api/users",
  "matchType": "contains",
  "enabled": true,
  "httpMethods": ["POST", "PUT", "DELETE"],
  "webhooks": [...]
}
```

### Examples:
- **Only capture POST requests:** `["POST"]`
- **Capture modifications only:** `["POST", "PUT", "DELETE", "PATCH"]`
- **Capture read operations:** `["GET", "HEAD"]`
- **No filter (default):** `[]` or omit field entirely

---

## 📊 Status Code Filtering

### What is it?
Filter API captures by HTTP response status code ranges

### How to use:
Add `statusCodes` object to your API configuration:

```json
{
  "name": "Error Monitoring",
  "pattern": "/api/",
  "matchType": "startsWith",
  "enabled": true,
  "statusCodes": {
    "enabled": true,
    "ranges": ["4xx", "5xx"]
  },
  "webhooks": [...]
}
```

### Available ranges:
- `"all"` - Capture all status codes (default)
- `"2xx"` - Success responses (200-299)
- `"3xx"` - Redirects (300-399)
- `"4xx"` - Client errors (400-499)
- `"5xx"` - Server errors (500-599)
- `200`, `404`, etc. - Exact status code (as number or string)

### Examples:

**Monitor only errors:**
```json
{
  "statusCodes": {
    "enabled": true,
    "ranges": ["4xx", "5xx"]
  }
}
```

**Monitor successful responses:**
```json
{
  "statusCodes": {
    "enabled": true,
    "ranges": ["2xx"]
  }
}
```

**Monitor specific status code:**
```json
{
  "statusCodes": {
    "enabled": true,
    "ranges": [401, 403, 404]
  }
}
```

---

## 🚦 Rate Limiting

### What is it?
Prevent webhook spamming on high-traffic websites by limiting requests per time window

### How to use:
Add `rateLimit` object to your webhook configuration:

```json
{
  "id": "webhook_001",
  "name": "Production Webhook",
  "url": "https://api.example.com/webhook",
  "rateLimit": {
    "enabled": true,
    "maxRequests": 100,
    "windowMs": 60000
  },
  "enabled": true
}
```

### Parameters:
- `enabled` (boolean) - Enable/disable rate limiting
- `maxRequests` (number) - Maximum requests allowed in window (default: 100)
- `windowMs` (number) - Time window in milliseconds (default: 60000 = 1 minute)

### Examples:

**Limit to 100 requests per minute:**
```json
{
  "rateLimit": {
    "enabled": true,
    "maxRequests": 100,
    "windowMs": 60000
  }
}
```

**Limit to 10 requests per second:**
```json
{
  "rateLimit": {
    "enabled": true,
    "maxRequests": 10,
    "windowMs": 1000
  }
}
```

**Limit to 1000 requests per hour:**
```json
{
  "rateLimit": {
    "enabled": true,
    "maxRequests": 1000,
    "windowMs": 3600000
  }
}
```

### Important Notes:
- Rate limits are **per-webhook**
- Counter resets when time window expires
- Excess requests are **silently dropped** (logged in debug mode)
- Rate limit state is **in-memory** (resets when service worker restarts)

---

## 📦 Batch Mode

### What is it?
Queue captured API calls and send them in batches to reduce network overhead

### How to use:
Add `batchMode` object to your webhook configuration:

```json
{
  "id": "webhook_001",
  "name": "Analytics Webhook",
  "url": "https://analytics.example.com/batch",
  "batchMode": {
    "enabled": true,
    "maxSize": 10,
    "maxWaitMs": 5000
  },
  "enabled": true
}
```

### Parameters:
- `enabled` (boolean) - Enable/disable batch mode
- `maxSize` (number) - Maximum items per batch (default: 10)
- `maxWaitMs` (number) - Maximum wait time before sending batch (default: 5000ms)

### Batch Payload Format:
```json
{
  "source": "API Mirror Extension",
  "batchSize": 3,
  "capturedAt": "2025-12-20T12:34:56.789Z",
  "items": [
    {
      "domain": "api.example.com",
      "url": "https://api.example.com/users",
      "method": "GET",
      "status": 200,
      ...
    },
    {
      "domain": "api.example.com",
      "url": "https://api.example.com/posts",
      "method": "POST",
      "status": 201,
      ...
    },
    ...
  ]
}
```

### Behavior:
- Batch is sent when **maxSize** is reached OR **maxWaitMs** time elapses
- Webhook receives special header: `X-API-Mirror-Batch: true`
- Each item in batch has same structure as single-request payload
- **Survives worker restarts:** the pending queue is mirrored to `chrome.storage.local`
  as it fills, so a suspended or recycled service worker does not lose the items.
  On the next start the queue is restored and flushed with the remaining wait time
- **Retries:** network failures and timeouts re-queue the items up to 2 times, 3 seconds
  apart. The retry queue is capped at 20 items — the oldest are dropped first
- **Delivery is at-least-once:** a crash between a successful send and the queue cleanup
  can re-send that batch, so make your receiver idempotent if duplicates matter
- **Persistence cap:** queues larger than 2 MB are kept in memory only, so that a very
  large payload cannot exhaust the storage quota used by your configuration

### Examples:

**Small, frequent batches:**
```json
{
  "batchMode": {
    "enabled": true,
    "maxSize": 5,
    "maxWaitMs": 2000
  }
}
```

**Large, less frequent batches:**
```json
{
  "batchMode": {
    "enabled": true,
    "maxSize": 50,
    "maxWaitMs": 30000
  }
}
```

### Use Cases:
- ✅ **Analytics systems** - Batch writes for better performance
- ✅ **Time-series databases** - Reduce insert overhead
- ✅ **High-traffic sites** - Reduce network requests
- ❌ **Real-time alerts** - Use single-request mode instead
- ❌ **Critical monitoring** - Batching adds latency

### Important Notes:
- Batch queues are **persisted** to `chrome.storage.local` (`pendingBatches`) and restored when the service worker restarts; in-flight sends stay persisted until they resolve so a worker crash retries the batch (at-least-once delivery, duplicates possible)
- Batch payload shape: `{ source, batchSize, capturedAt, items: [...] }`
- Rate limiting is applied to **batch sends**, not individual items

---

## 🎨 Combining Features

You can combine multiple advanced features for powerful monitoring:

### Example 1: Error Monitoring
```json
{
  "name": "Error Tracker",
  "pattern": "/api/",
  "matchType": "startsWith",
  "httpMethods": ["POST", "PUT", "DELETE"],
  "statusCodes": {
    "enabled": true,
    "ranges": ["4xx", "5xx"]
  },
  "webhooks": [{
    "type": "reference",
    "webhookId": "slack_webhook",
    "enabled": true
  }]
}
```

With webhook config:
```json
{
  "id": "slack_webhook",
  "name": "Slack Alerts",
  "url": "https://hooks.slack.com/...",
  "rateLimit": {
    "enabled": true,
    "maxRequests": 10,
    "windowMs": 60000
  }
}
```

### Example 2: High-Volume Analytics
```json
{
  "name": "User Activity",
  "pattern": "/api/users",
  "matchType": "contains",
  "httpMethods": ["GET"],
  "statusCodes": {
    "enabled": true,
    "ranges": ["2xx"]
  },
  "webhooks": [{
    "type": "reference",
    "webhookId": "analytics_webhook",
    "enabled": true
  }]
}
```

With webhook config:
```json
{
  "id": "analytics_webhook",
  "name": "Analytics Endpoint",
  "url": "https://analytics.example.com/batch",
  "batchMode": {
    "enabled": true,
    "maxSize": 20,
    "maxWaitMs": 10000
  },
  "rateLimit": {
    "enabled": true,
    "maxRequests": 100,
    "windowMs": 60000
  }
}
```

---

## ⚠️ Best Practices

### Rate Limiting:
1. ✅ Set realistic limits based on webhook capacity
2. ✅ Monitor rate limit hits in debug logs
3. ✅ Use batch mode for high-volume scenarios
4. ❌ Don't set limits too low (risk missing data)

### Batch Mode:
1. ✅ Use for analytics and metrics
2. ✅ Balance batch size vs latency
3. ✅ Ensure webhook endpoint supports batch format
4. ❌ Don't use for real-time alerts

### Filtering:
1. ✅ Filter early (HTTP methods & status codes) to reduce processing
2. ✅ Use specific filters to reduce noise
3. ✅ Combine filters for precision
4. ❌ Don't over-filter (risk missing important data)

---

## 🔧 Troubleshooting

### Webhook never receives anything?
- Check the delivery log in the popup — failures carry the reason
- Authorise the webhook's domain in the **Permissions** tab. Without host permission
  the browser applies CORS to the extension's POST, so the delivery fails even
  though the server may already have received a copy
- Make sure the monitored site is authorised, otherwise content scripts are never injected
- Requests fired before the site config arrives (very early page load) are not captured

### Rate limit too restrictive?
- Check debug logs to see hit rate
- Increase `maxRequests` or `windowMs`
- Consider using batch mode to reduce request count

### Batch mode not batching?
- Verify `enabled: true`
- Check if `maxSize` or `maxWaitMs` is reached
- Ensure webhook endpoint supports batch format
- Check service worker hasn't restarted (clears queue)

### Filters not matching?
- Verify HTTP method case (uppercase: GET, POST, etc.)
- Check status code ranges vs exact codes
- Test URL pattern matching separately
- Use debug logs to see what's being filtered

---

## 📚 Resources

- [README.md](README.md) - Getting started guide
- [SECURITY_UPDATES.md](SECURITY_UPDATES.md) - Security improvements
- [privacy-policy.html](privacy-policy.html) - Privacy policy
- GitHub Issues - Report bugs or request features

---

## 🎓 Examples Repository

Check the `examples/` directory (coming soon) for:
- Complete configuration examples
- Batch processing endpoint examples
- Testing utilities

---

**API Mirror v2.0** - Made with ❤️ for developers
