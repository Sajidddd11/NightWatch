// HTTP entry point. Two routes only: GET /health and POST /decide.
import http from 'node:http';
import { handleDecide } from './sessions.js';

const MAX_BODY = 1024 * 1024; // 1 MB cap (DoS guard)

function send(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let tooLarge = false;
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) {
        tooLarge = true;
        chunks.length = 0;
        if (size > 10 * MAX_BODY) {
          reject(Object.assign(new Error('too large'), { tooLarge: true }));
          req.destroy();
        }
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      if (tooLarge) return reject(Object.assign(new Error('too large'), { tooLarge: true }));
      resolve(Buffer.concat(chunks).toString('utf8'));
    });
    req.on('error', reject);
  });
}

export function createServer() {
  const server = http.createServer(async (req, res) => {
    try {
      const path = (req.url || '').split('?')[0];
      if (path === '/health') {
        if (req.method === 'GET' || req.method === 'HEAD') return send(res, 200, { status: 'ok' });
        return send(res, 405, { error: 'METHOD_NOT_ALLOWED' });
      }
      if (path === '/decide') {
        if (req.method !== 'POST') return send(res, 405, { error: 'METHOD_NOT_ALLOWED' });
        let text;
        try {
          text = await readBody(req);
        } catch (e) {
          if (e.tooLarge) return send(res, 413, { error: 'PAYLOAD_TOO_LARGE' });
          return send(res, 400, { error: 'MALFORMED_JSON' });
        }
        const { status, body } = await handleDecide(text);
        return send(res, status, body);
      }
      return send(res, 404, { error: 'NOT_FOUND' });
    } catch (e) {
      console.error('unhandled', e);
      if (!res.headersSent) send(res, 500, { error: 'INTERNAL_ERROR' });
    }
  });
  server.keepAliveTimeout = 65_000;
  server.headersTimeout = 66_000;
  return server;
}

// Start only when run directly (tests import createServer).
if (import.meta.url === `file://${process.argv[1]}`) {
  // Never crash the single in-memory instance on an unexpected async error during the 48h window.
  process.on('unhandledRejection', (err) => console.error('unhandledRejection', err));
  process.on('uncaughtException', (err) => console.error('uncaughtException', err));
  const port = Number(process.env.PORT) || 3000;
  createServer().listen(port, '0.0.0.0', () => console.log(`night-watch listening on ${port}`));
}
