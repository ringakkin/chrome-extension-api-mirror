// Extracts a top-level (or IIFE-nested) function declaration from source text so
// pure helper logic can be unit tested without loading the whole extension file
// (which depends on `chrome`, DOM globals, etc.).
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');

function readSource(relativePath) {
    return fs.readFileSync(path.join(ROOT, relativePath), 'utf8');
}

function extractFunction(src, name) {
    const start = src.search(new RegExp('\\bfunction\\s+' + name + '\\s*\\('));
    if (start === -1) throw new Error('function not found: ' + name);

    const open = src.indexOf('{', start);
    if (open === -1) throw new Error('no body found for: ' + name);

    let depth = 0;
    for (let i = open; i < src.length; i++) {
        const ch = src[i];
        if (ch === '{') depth++;
        else if (ch === '}') {
            depth--;
            if (depth === 0) return src.slice(start, i + 1);
        }
    }
    throw new Error('unbalanced braces while extracting: ' + name);
}

module.exports = { ROOT, readSource, extractFunction };
