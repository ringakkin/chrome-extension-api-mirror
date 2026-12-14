// Zero-dependency test runner: node tests/run.js
//
// Each *.test.js file exports `async ({ check }) => void`. Failures are collected
// instead of thrown, so one broken assertion does not hide the rest.
const fs = require('fs');
const path = require('path');

const results = [];
const check = (name, actual, expected) => {
    const ok = JSON.stringify(actual) === JSON.stringify(expected);
    results.push({ name, ok, actual, expected });
};

(async () => {
    const files = fs.readdirSync(__dirname).filter((f) => f.endsWith('.test.js')).sort();

    for (const file of files) {
        const mod = require(path.join(__dirname, file));
        try {
            await mod({ check });
        } catch (error) {
            results.push({
                name: `${file} threw`,
                ok: false,
                actual: error && error.message ? error.message : String(error),
                expected: 'no exception'
            });
        }
    }

    let failed = 0;
    let lastFile = null;
    for (const r of results) {
        if (!r.ok) {
            failed++;
            console.log(`FAIL  ${r.name}`);
            console.log(`      expected: ${JSON.stringify(r.expected)}`);
            console.log(`      actual:   ${JSON.stringify(r.actual)}`);
        } else {
            console.log(`ok    ${r.name}`);
        }
    }

    console.log('');
    if (failed > 0) {
        console.error(`${failed} of ${results.length} checks failed`);
        process.exit(1);
    }
    console.log(`All ${results.length} checks passed`);
    // MessagePorts opened by the handshake test keep the event loop alive
    process.exit(0);
})();
