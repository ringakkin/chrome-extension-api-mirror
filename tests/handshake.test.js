// Behaviour test for the page <-> isolated-world handshake.
//
// The MAIN-world script is 45KB and its listener may not exist yet when the
// bridge posts the MessagePort. The bridge must therefore keep retrying until it
// receives an ACK, otherwise the whole page is silently never monitored.
//
// The test simulates the page with real MessageChannels: the first transfer is
// dropped on purpose, exactly like the race this code has to survive.
const { readSource } = require('./lib/extract');

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

module.exports = async ({ check }) => {
    const src = readSource('content-bridge.js');

    const received = [];
    const sent = [];
    let attempts = 0;
    let mainPort = null;

    const fakeWindow = {
        location: { origin: 'https://site.test', hostname: 'site.test' },
        postMessage(data, origin, ports) {
            attempts++;
            // Simulate the MAIN world not having installed its listener yet
            if (attempts === 1) return;

            mainPort = ports[0];
            mainPort.onmessage = (event) => received.push(event.data);
            mainPort.postMessage({ t: 9 });                  // ACK: port consumed
            mainPort.postMessage({ t: 0, d: 'site.test' });  // ask for site config
        }
    };

    const fakeChrome = {
        runtime: {
            sendMessage(message, callback) {
                sent.push(message.type);
                if (message.type === 'GET_SITE_CONFIG') {
                    setTimeout(() => callback({ siteConfig: { enabled: true, apis: [] } }), 0);
                } else if (callback) {
                    callback();
                }
            }
        }
    };

    new Function('window', 'chrome', 'MessageChannel', 'setTimeout', 'console', src)(
        fakeWindow, fakeChrome, MessageChannel, setTimeout, console
    );

    await wait(400);

    check('handshake: retries after a dropped transfer', attempts, 2);
    check('handshake: worker asked for the site config', sent.includes('GET_SITE_CONFIG'), true);
    check('handshake: config response reaches the page', received.some((m) => m && m.t === 1), true);

    if (mainPort) {
        mainPort.postMessage({
            t: 2,
            p: { domain: 'site.test', url: 'https://site.test/api/x', method: 'GET' }
        });
        await wait(50);
        try { mainPort.close(); } catch (_) {}
    }

    check('handshake: captured data forwarded to the worker', sent.includes('API_CAPTURED'), true);
};
