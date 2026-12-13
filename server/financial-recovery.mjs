import { once } from 'node:events';
import { createServer } from 'node:http';

const notice = 'Funded Devnet is on a financial recovery hold. Financial operations are unavailable.\n';
const retryAfter = '300';
const rejectedResponse = 'HTTP/1.1 503 Service Unavailable\r\n' +
  `Connection: close\r\nCache-Control: no-store\r\nRetry-After: ${retryAfter}\r\nContent-Length: 0\r\n\r\n`;
const jsonType = 'application/json; charset=utf-8';
const textType = 'text/plain; charset=utf-8';

export function createFinancialRecovery({ env = process.env } = {}) {
  if (env.FUNDED_FINANCIAL_RECOVERY_HOLD !== 'true' ||
      env.SOLANA_CLUSTER !== 'devnet' || env.VITE_SOLANA_CLUSTER !== 'devnet') {
    throw new Error('Financial recovery requires explicit opt-in and both cluster variables set to devnet.');
  }

  const unavailable = {
    service: 'funded-financial-recovery',
    cluster: 'devnet',
    build: env.FUNDED_BUILD_ID || null,
    financialRecoveryHold: true,
    financialAdmission: false,
    ready: false,
    programReady: false,
    settlementVerified: false,
  };
  const statusBody = JSON.stringify({ ...unavailable, status: 'financial-recovery-hold' });
  const routes = new Map([
    ['/', [200, textType, notice]],
    ['/api/health', [200, jsonType, JSON.stringify({ ...unavailable, ok: true })]],
    ['/api/status', [200, jsonType, statusBody]],
    ['/api/readiness', [503, jsonType, statusBody]],
    ['/api/v3-launch-config', [200, jsonType, statusBody]],
  ]);

  const sockets = new Map();
  const acceptedResponses = new Set();
  const usedSockets = new WeakSet();
  let closing;
  let sealed = false;

  function respond(req, res, status, type, body) {
    res.setHeader('Connection', 'close');
    res.setHeader('Cache-Control', 'no-store');
    if (status === 503) res.setHeader('Retry-After', retryAfter);
    res.setHeader('Content-Type', type);
    res.setHeader('Content-Length', Buffer.byteLength(body));
    res.writeHead(status);
    res.end(req.method === 'HEAD' ? undefined : body);
  }

  function rejectRequest(req, res) {
    usedSockets.add(req.socket);
    respond(req, res, 503, textType, notice);
  }

  function rejectSocket(socket) {
    if (!usedSockets.has(socket) && socket.writable) socket.write(rejectedResponse);
    usedSockets.add(socket);
    socket.destroySoon();
  }

  const server = createServer((req, res) => {
    const route = routes.get(req.url);
    if (sealed || usedSockets.has(req.socket) || !route ||
        (req.method !== 'GET' && req.method !== 'HEAD') ||
        req.headers.upgrade !== undefined ||
        req.headers['transfer-encoding'] !== undefined ||
        (req.headers['content-length'] !== undefined && req.headers['content-length'] !== '0')) {
      rejectRequest(req, res);
      return;
    }

    usedSockets.add(req.socket);
    const completion = Promise.withResolvers();
    acceptedResponses.add(completion.promise);
    const complete = () => {
      res.off('finish', complete);
      res.off('close', complete);
      acceptedResponses.delete(completion.promise);
      completion.resolve();
    };
    res.once('finish', complete);
    res.once('close', complete);
    respond(req, res, ...route);
  });

  server.on('connection', socket => {
    const closed = new Promise(resolve => socket.once('close', () => {
      sockets.delete(socket);
      resolve();
    }));
    sockets.set(socket, closed);
  });
  server.on('checkContinue', rejectRequest);
  server.on('checkExpectation', rejectRequest);
  server.on('upgrade', (_req, socket) => rejectSocket(socket));
  server.on('connect', (_req, socket) => rejectSocket(socket));
  server.on('clientError', (_error, socket) => rejectSocket(socket));
  server.setTimeout(10_000);

  function close() {
    if (closing) return closing;
    sealed = true;
    closing = (async () => {
      const httpClosed = server.listening
        ? new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
        : Promise.resolve();
      await Promise.all(acceptedResponses);
      for (const socket of sockets.keys()) socket.destroySoon();
      await Promise.all([httpClosed, ...sockets.values()]);
    })();
    return closing;
  }

  return { server, close };
}

async function main(env) {
  let hold;
  try {
    hold = createFinancialRecovery({ env });
  } catch {
    console.error(JSON.stringify({ event: 'financial_recovery_startup_refused' }));
    process.exitCode = 1;
    return;
  }

  const { server, close } = hold;
  const listening = once(server, 'listening');
  let stopping = false;
  const stop = signal => {
    if (stopping) return;
    stopping = true;
    console.log(JSON.stringify({ event: 'financial_recovery_http_closing', signal }));
    void listening.then(async () => {
      await close();
      console.log(JSON.stringify({ event: 'financial_recovery_http_closed', signal }));
    }, () => {}).catch(() => {
      console.error(JSON.stringify({ event: 'financial_recovery_http_close_failed' }));
      process.exitCode = 1;
    });
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);

  try {
    server.listen({ port: Number(env.PORT || 8787), host: env.HOST || '127.0.0.1' });
    await listening;
    if (!stopping) console.log(JSON.stringify({ event: 'financial_recovery_listening', port: server.address().port }));
  } catch {
    console.error(JSON.stringify({ event: 'financial_recovery_listen_failed' }));
    process.exitCode = 1;
  }
}

if (import.meta.main) await main(process.env);
