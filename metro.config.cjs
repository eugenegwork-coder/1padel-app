const { getDefaultConfig } = require('expo/metro-config');
const { createHash } = require('node:crypto');
const { resolveBackend } = require('./config/backend.cjs');

const config = getDefaultConfig(__dirname);
const devicePreview = process.env.EXPO_PUBLIC_DEVICE_PREVIEW === '1';
const upstream = resolveBackend({ apiBaseUrl: process.env.EXPO_PUBLIC_API_BASE_URL, devicePreview }).apiBaseUrl;
// Expo's inlined public variables must never be reused between preview and production exports.
config.cacheVersion = (config.cacheVersion || '1') + '-' + createHash('sha256')
  .update(JSON.stringify([devicePreview, process.env.EXPO_PUBLIC_API_BASE_URL || '']))
  .digest('hex');

// Только чтение расписания. Куки/токены браузера на внешний сервер не передаются.
config.server.enhanceMiddleware = (middleware) => async (request, response, next) => {
  const path = new URL(request.url, 'http://localhost').pathname;
  if (request.method !== 'GET' || !/^\/api\/public\/tournaments(?:\/\d+)?$/.test(path)) {
    return middleware(request, response, next);
  }
  response.setHeader('Cache-Control', 'no-store');
  try {
    const result = await fetch(upstream + path, {
      headers: { Accept: 'application/json', 'Accept-Language': request.headers['accept-language'] || 'es' },
      redirect: 'manual', signal: AbortSignal.timeout(12000),
    });
    if (!result.headers.get('content-type')?.includes('application/json') || result.status >= 300 && result.status < 400) {
      response.writeHead(503, { 'Content-Type': 'application/json' });
      return response.end(JSON.stringify({ code: 'SCHEDULE_UNAVAILABLE' }));
    }
    response.writeHead(result.status, { 'Content-Type': 'application/json' });
    response.end(await result.text());
  } catch {
    response.writeHead(503, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify({ code: 'SCHEDULE_UNAVAILABLE' }));
  }
};

module.exports = config;

