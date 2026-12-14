# Security Policy

## Supported Versions

The `main` branch is the only supported version. There are no long-term
support branches; fixes are released as new tags on `main`.

## Reporting a Vulnerability

Please do **not** open a public issue for security problems.

Use GitHub's private reporting instead:

1. Go to the **Security** tab of this repository
2. Click **Report a vulnerability**
3. Describe the issue, the affected file/line, and how to reproduce it

If private reporting is unavailable, open a minimal issue asking for a private
channel and do not include exploit details.

You can expect an initial response within 7 days. Confirmed issues are fixed on
`main` and mentioned in the release notes; credit is given unless you ask
otherwise.

## What Is In Scope

This extension runs inside arbitrary web pages and forwards captured data to
user-defined endpoints, so the following are treated as security issues:

- Leakage of configured webhook URLs, custom headers or tokens to a web page
  (for example through the page bridge channel)
- Any path that lets a page forge captured data into a user's webhook
- Sensitive headers (`Authorization`, `Cookie`, `Set-Cookie`, …) reaching a
  webhook despite the filter
- Data leaving the extension to anywhere other than the user's own webhooks
- Bypasses of the response size / payload limits that cause the extension or the
  page to hang or run out of memory

## What Is Out of Scope

- The extension being detectable by a page (hooks are deliberately visible to
  a determined detector; `Function.prototype.toString` spoofing is best-effort)
- The extension failing to capture traffic on sites where the user has not
  granted host permission
- Websites blocking the user's account because of monitoring activity
- Vulnerabilities in Chrome itself or in the user's own webhook endpoint

## Handling of Captured Data

The extension has no backend. Captured request/response data, statistics and
delivery logs stay in `chrome.storage` on the local machine, and captured data
is sent only to webhook URLs the user configures. Reports that assume a project
server exists are out of scope.
