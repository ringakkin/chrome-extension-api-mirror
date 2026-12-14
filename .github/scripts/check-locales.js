// Verifies that the i18n catalogs and the code agree.
// Run from the repository root: node .github/scripts/check-locales.js
const fs = require('fs');
const path = require('path');

const root = process.cwd();
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const problems = [];

// Every locale that ships a catalog is checked, so adding a language needs no
// change here.
const localesDir = path.join(root, '_locales');
const locales = fs
    .readdirSync(localesDir)
    .filter((name) => fs.existsSync(path.join(localesDir, name, 'messages.json')))
    .sort();

const catalogs = {};
for (const locale of locales) {
    catalogs[locale] = JSON.parse(read(`_locales/${locale}/messages.json`));
}

const en = catalogs.en;
if (!en) {
    console.error('_locales/en/messages.json is required as the fallback catalog');
    process.exit(1);
}

// 1) every locale must define exactly the same keys as en
for (const locale of locales) {
    if (locale === 'en') continue;
    for (const key of Object.keys(en)) {
        if (!catalogs[locale][key]) {
            problems.push(`_locales/${locale}/messages.json is missing key: ${key}`);
        }
    }
    for (const key of Object.keys(catalogs[locale])) {
        if (!en[key]) {
            problems.push(`_locales/${locale}/messages.json has an unknown key: ${key}`);
        }
    }
}

// 2) placeholder declarations must be well formed ($1..$9 with a matching $NAME$)
for (const locale of locales) {
    for (const [key, entry] of Object.entries(catalogs[locale])) {
        const used = [...String(entry.message).matchAll(/\$([A-Za-z0-9_@]+)\$/g)]
            .map((m) => m[1].toLowerCase());
        const declared = Object.keys(entry.placeholders || {});
        for (const name of used) {
            if (!declared.includes(name)) {
                problems.push(`${locale}:${key} uses $${name}$ but declares no such placeholder`);
            }
        }
        for (const name of declared) {
            if (!/^\$[1-9]$/.test(entry.placeholders[name].content)) {
                problems.push(`${locale}:${key} placeholder "${name}" must be "$1".."$9"`);
            }
        }
        if (!String(entry.message).trim()) {
            problems.push(`${locale}:${key} has an empty message`);
        }
    }
}

// 3) every translation key referenced by the pages must exist in every locale
const referenced = new Set();
for (const file of ['config/config.html', 'popup/popup.html']) {
    const src = read(file);
    for (const m of src.matchAll(/data-i18n[a-z-]*\s*=\s*"([^"]+)"/g)) {
        referenced.add(m[1]);
    }
}
for (const file of ['config/config.js', 'popup/popup.js']) {
    const src = read(file);
    for (const m of src.matchAll(/i18n\.t\(\s*'([^']+)'/g)) {
        referenced.add(m[1]);
    }
}
for (const key of referenced) {
    for (const locale of locales) {
        if (!catalogs[locale][key]) {
            problems.push(`${locale} is missing a key referenced by the pages: ${key}`);
        }
    }
}

if (problems.length > 0) {
    console.error('i18n check failed:');
    for (const p of problems) console.error('  - ' + p);
    process.exit(1);
}

console.log(
    `i18n OK (${Object.keys(en).length} keys, ${locales.join('/')} parity, ` +
    `${referenced.size} referenced keys resolved in every locale)`
);
