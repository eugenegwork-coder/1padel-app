const PRODUCTION = 'https://1-padel.com';
const productionOrigins = [PRODUCTION, 'https://www.1-padel.com'];

function apiOrigin(value) {
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new Error('EXPO_PUBLIC_API_BASE_URL must be an HTTPS origin without credentials, path, query or fragment');
  }
  return url.origin;
}

function previewOrigin(value) {
  if (!value?.trim()) throw new Error('Device preview requires a dedicated HTTPS test API; production fallback is forbidden');
  const origin = apiOrigin(value.trim());
  const hostname = new URL(origin).hostname.replace(/\.$/, '');
  if (['1-padel.com', 'www.1-padel.com', 'epadel.org', 'www.epadel.org'].includes(hostname)) {
    throw new Error('Device preview cannot use production or legacy production hosts');
  }
  return origin;
}

function previewLinkAllowed(url, origin) {
  try {
    const target = new URL(url);
    return target.origin === origin && !target.username && !target.password;
  } catch { return false; }
}

function resolveBackend({ apiBaseUrl, platform, webOrigin, localScheduleProxy = false, devicePreview = false } = {}) {
  const origin = devicePreview ? previewOrigin(apiBaseUrl) : apiOrigin(apiBaseUrl?.trim() || (productionOrigins.includes(webOrigin) ? webOrigin : PRODUCTION));
  let localWeb = false;
  if (platform === 'web' && webOrigin) {
    const url = new URL(webOrigin);
    localWeb = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  }
  // Keep existing production sessions; isolate test-server tokens from production.
  const sessionKey = productionOrigins.includes(origin) ? 'onepadel.refresh.v1'
    : 'onepadel.refresh.v1.' + Array.from(origin).map(c => c.charCodeAt(0).toString(16).padStart(2, '0')).join('');
  return {
    apiBaseUrl: origin,
    devicePreview,
    scheduleBaseUrl: platform === 'web' && (webOrigin === origin || (!devicePreview && localWeb && localScheduleProxy)) ? '' : origin,
    sessionKey,
    // The current server returns Google to /app/, not an arbitrary web/native client.
    googleAvailable: !devicePreview && platform === 'web' && webOrigin === origin && productionOrigins.includes(origin),
  };
}

module.exports = { apiOrigin, previewOrigin, previewLinkAllowed, resolveBackend };

