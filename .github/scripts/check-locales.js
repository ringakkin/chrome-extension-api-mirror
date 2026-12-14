// Verifies that the i18n catalogs and the code agree.
// Run from the repository root: node .github/scripts/check-locales.js
const fs = require('fs');
const path = require('path');

const root = process.cwd();
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const problems = [];

const en = JSON.parse(read('_locales/en/messages.json'));
const zh = JSON.parse(read('_locales/zh_CN/messages.json'));

// 1) en and zh must define exactly the same keys
for (const key of Object.keys(en)) {
    if (!zh[key]) problems.push(`_locales/zh_CN/messages.json is missing key: ${key}`);
}
for (const key of Object.keys(zh)) {
    if (!en[key]) problems.push(`_locales/en/messages.json is missing key: ${key}`);
}

// 2) placeholder declarations must be well formed ($1..$9 with a matching $NAME$)
for (const [file, catalog] of [['en', en], ['zh_CN', zh]]) {
    for (const [key, entry] of Object.entries(catalog)) {
        const used = [...String(entry.message).matchAll(/\$([A-Za-z0-9_@]+)\$/g)]
            .map((m) => m[1].toLowerCase());
        const declared = Object.keys(entry.placeholders || {});
        for (const name of used) {
            if (!declared.includes(name)) {
                problems.push(`${file}:${key} uses $${name}$ but declares no such placeholder`);
            }
        }
        for (const name of declared) {
            if (!/^\$[1-9]$/.test(entry.placeholders[name].content)) {
                problems.push(`${file}:${key} placeholder "${name}" must be "$1".."$9"`);
            }
        }
    }
}

// 3) every translation key referenced by the pages must exist
for (const file of ['config/config.html', 'popup/popup.html']) {
    const src = read(file);
    for (const m of src.matchAll(/data-i18n[a-z-]*\s*=\s*"([^"]+)"/g)) {
        const key = m[1];
        if (!en[key] || !zh[key]) {
            problems.push(`${file} references unknown key: ${key}`);
        }
    }
}

// 4) every i18n.t('...') call in the scripts must exist
for (const file of ['config/config.js', 'popup/popup.js']) {
    const src = read(file);
    for (const m of src.matchAll(/i18n\.t\(\s*'([^']+)'/g)) {
        const key = m[1];
        if (!en[key] || !zh[key]) {
            problems.push(`${file} references unknown key: ${key}`);
        }
    }
}

if (problems.length > 0) {
    console.error('i18n check failed:');
    for (const p of problems) console.error('  - ' + p);
    process.exit(1);
}

console.log(`i18n OK (${Object.keys(en).length} keys, en/zh parity, HTML and JS references resolved)`);
