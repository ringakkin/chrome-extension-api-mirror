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
    // Keep a leading `async` with the function — dropping it turns the extracted
    // body into a syntax error as soon as it contains an `await`.
    const start = src.search(new RegExp('(?:async\\s+)?\\bfunction\\s+' + name + '\\s*\\('));
    if (start === -1) throw new Error('function not found: ' + name);

    const open = src.indexOf('{', start);
    if (open === -1) throw new Error('no body found for: ' + name);

    let depth = 0;
    let i = open;

    while (i < src.length) {
        const ch = src[i];

        // Strings, template literals and comments may contain unbalanced braces,
        // so they have to be skipped instead of counted.
        if (ch === '"' || ch === "'" || ch === '`') {
            i++;
            while (i < src.length) {
                if (src[i] === '\\') { i += 2; continue; }
                if (src[i] === ch) { i++; break; }
                i++;
            }
            continue;
        }

        if (ch === '/' && src[i + 1] === '/') {
            while (i < src.length && src[i] !== '\n') i++;
            continue;
        }

        if (ch === '/' && src[i + 1] === '*') {
            i += 2;
            while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) i++;
            i += 2;
            continue;
        }

        if (ch === '{') {
            depth++;
        } else if (ch === '}') {
            depth--;
            if (depth === 0) return src.slice(start, i + 1);
        }
        i++;
    }

    throw new Error('unbalanced braces while extracting: ' + name);
}

module.exports = { ROOT, readSource, extractFunction };
