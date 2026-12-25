'use strict';

/**
 * Feature 123 (T008) — a `node -r` preload standing in for `expo-server/adapter/express` when
 * `bff-server-flag-token-boot.test.ts` boots the REAL `server.js`. It records every request the
 * handler receives on stdout (`stub-request: <method> <url> from <remote address>`) and answers
 * `/bff-api/health` with the status in STUB_HEALTH_STATUS (default 200), so the test can prove the
 * start-up self-check happens once, over loopback, and that a failing answer never stops the server.
 * The other fixture (`expo-adapter-stub.cjs`) is left as it is: its suite pins the express layer.
 */
const Module = require('module');

const STUB_ID = 'expo-server/adapter/express';
const originalLoad = Module._load;

Module._load = function load(request, parent, isMain) {
  if (request === STUB_ID) {
    return {
      createRequestHandler: () => (req, res) => {
        console.log(`stub-request: ${req.method} ${req.url} from ${req.socket.remoteAddress}`);
        const status =
          req.url === '/bff-api/health' ? Number(process.env.STUB_HEALTH_STATUS ?? 200) : 200;
        res.statusCode = status;
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ status: 'ok', flagToken: 'not-checked' }));
      },
    };
  }
  return originalLoad.call(this, request, parent, isMain);
};
