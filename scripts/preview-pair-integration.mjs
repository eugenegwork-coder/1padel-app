// Real API smoke, ONLY against a newly initialized upstream Docker preview.
// No production URL, credentials, or executable request can enter this adapter.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { createAuthClient } from '../src/auth.ts';
import { createScheduleClient } from '../src/schedule.ts';
import { createPairBooking, bookingQuote, buildPartnerPayload } from '../src/pairBooking.ts';

const revision = '3935f2178699e61c588a96d3f43212426e2dbfab';
assert(process.argv[2], 'Pass the path of a fresh isolated backend checkout');
const termsMode = process.argv[3] ?? 'true';
assert(['true', 'false'].includes(termsMode), 'Pass a valid pair-terms mode');
const termsEnabled = termsMode === 'true';
const root = realpathSync(process.argv[2]);
const runtime = resolve(root, 'automation/ui-preview/runtime');
const state = JSON.parse(readFileSync(resolve(runtime, 'state.json'), 'utf8'));
assert.match(state.instance, /^[0-9a-f-]{36}$/);
assert.equal(state.project, 'padel-ui-v2-' + state.instance.replaceAll('-', '').slice(0, 12));
assert.equal(readFileSync(resolve(runtime, 'instance_id'), 'utf8'), state.instance);
assert(Number.isSafeInteger(state.port) && state.port >= 1024 && state.port <= 65535);
assert(typeof state.fixture_password === 'string' && state.fixture_password.length >= 24);
const expectedOrigin = 'https://preview.invalid';
function command(program, args, input = '') {
  const out = spawnSync(program, args, { cwd: root, input, encoding: 'utf8', timeout: 45000, maxBuffer: 4 * 1024 * 1024 });
  if (out.status !== 0) throw new Error(program + ' failed (exit ' + out.status + '); inspect isolated runner logs');
  return out.stdout;
}
assert.equal(command('git', ['rev-parse', 'HEAD']).trim(), revision);
const status = JSON.parse(command('python3', ['automation/ui-preview/preview.py', 'status']));
assert.equal(status.environment, 'preview');
assert.equal(status.revision, revision);
const fixtures = status.fixtures;
assert.equal(fixtures.tournamentIds.length, 6);
assert.equal(fixtures.playerIds.length, 8);
for (const id of [...fixtures.tournamentIds, ...fixtures.playerIds]) assert(Number.isSafeInteger(id) && id > 0);
const compose = ['compose', '--project-name', state.project, '--env-file', resolve(runtime, 'compose.env'), '-f', resolve(root, 'automation/ui-preview/compose.yml')];
const docker = (...args) => command('docker', [...compose, ...args]);
assert.equal(docker('exec', '-T', 'app', 'printenv', 'SPRING_PROFILES_ACTIVE').trim(), 'preview');
assert.equal(docker('exec', '-T', 'app', 'printenv', 'APP_PAIR_TERMS_ENABLED').trim(), termsMode);
// The production-integrated preview guard checks the database identity at startup.
// Only change price/capacity on the two verified synthetic fixture events.
const soloEvent = fixtures.tournamentIds[3], fullEvent = fixtures.tournamentIds[4];
const sql = `BEGIN;
DO $$ BEGIN
 IF current_database() <> 'padel_ui_v2_preview' OR NOT EXISTS
   (SELECT 1 FROM ui_preview.control WHERE instance_id = '${state.instance}') THEN RAISE EXCEPTION 'wrong preview database'; END IF;
 UPDATE tournaments_db SET cupo_max=4, precio=35000 WHERE id=${soloEvent} AND nombre='Preview 3';
 IF NOT FOUND THEN RAISE EXCEPTION 'wrong solo event'; END IF;
 UPDATE tournaments_db SET cupo_max=1, precio=35000 WHERE id=${fullEvent} AND nombre='Preview 4';
 IF NOT FOUND THEN RAISE EXCEPTION 'wrong full event'; END IF;
END $$;
COMMIT;`;
command('docker', [...compose, 'exec', '-T', 'preview-db', 'psql', '-v', 'ON_ERROR_STOP=1', '-U', 'preview', '-d', 'padel_ui_v2_preview'], sql);

const writes = [];
let refreshRequests = 0;
async function previewFetch(url, init = {}) {
  const u = new URL(url);
  assert.equal(u.origin, expectedOrigin);
  assert(!u.username && !u.password && !u.hash);
  // Exact app API endpoints, no arbitrary URLs or redirects.
  assert(/^\/(api\/(auth\/(login|me|refresh)|public\/tournaments(?:\/\d+)?|players\/me\/contact-status|tournaments\/double\/\d+\/(pair-terms|register-solo|register|add-partner|my-pair-terms))|players\/tournaments\/\d+\/my-registration)$/.test(u.pathname));
  assert(!u.search);
  const method = init.method ?? 'GET';
  assert(['GET', 'POST'].includes(method));
  if (method === 'POST' && u.pathname === '/api/auth/refresh') refreshRequests++;
  if (method === 'POST' && /\/tournaments\/double\//.test(u.pathname)) {
    writes.push(u.pathname.split('/').at(-1));
    if (['register', 'add-partner'].includes(writes.at(-1))) {
      const payload = JSON.parse(String(init.body));
      assert.equal(typeof payload.pairTermsToken === 'string', termsEnabled);
    }
  }
  const cfg = ['silent', 'show-error', 'max-time = 15', 'request = ' + JSON.stringify(method),
    'url = ' + JSON.stringify('http://127.0.0.1:8080' + u.pathname),
    'write-out = "\\n%{http_code}\\n%{content_type}"'];
  for (const [key, value] of new Headers(init.headers ?? {})) cfg.push('header = ' + JSON.stringify(key + ': ' + value));
  if (init.body !== undefined) cfg.push('data-binary = ' + JSON.stringify(String(init.body)));
  const result = command('docker', [...compose, 'exec', '-T', 'app', 'curl', '--config', '-'], cfg.join('\n') + '\n');
  const match = result.match(/\n(\d{3})\n([^\n]*)$/);
  assert(match, 'Unexpected isolated HTTP response');
  const code = Number(match[1]), body = result.slice(0, match.index);
  return new Response([204, 205, 304].includes(code) ? null : body, { status: code, headers: { 'content-type': match[2] } });
}
async function account(index) {
  let refresh = null;
  let authorization;
  const authenticatedFetch = async (url, init) => {
    const header = new Headers(init?.headers ?? {}).get('authorization');
    if (header) authorization = header;
    return previewFetch(url, init);
  };
  const store = { get: async () => refresh, set: async v => { refresh = v; } };
  const client = () => createAuthClient({ baseUrl: expectedOrigin, fetchImpl: authenticatedFetch, store });
  const loginClient = client();
  const profile = await loginClient.login('preview-player-' + index + '@example.test', state.fixture_password);
  assert.equal(profile.id, fixtures.playerIds[index]);
  assert(refresh, 'Login must persist the refresh token');
  const auth = client();
  const beforeRefresh = refreshRequests;
  assert.equal((await auth.restore()).id, profile.id);
  assert.equal(refreshRequests, beforeRefresh + 1, 'Restoring a new client must call the real refresh endpoint');
  const schedule = createScheduleClient({ baseUrl: expectedOrigin, fetchImpl: previewFetch });
  return { auth, booking: createPairBooking({ ...auth, details: id => schedule.details(id, 'es') }),
    async acceptedTerms(id) {
      assert(authorization, 'No authenticated session');
      const response = await previewFetch(expectedOrigin + '/api/tournaments/double/' + id + '/my-pair-terms', { headers: { Authorization: authorization } });
      assert.equal(response.status, 200);
      const value = await response.json();
      assert.equal(value.accepted, true);
      assert.equal(value.terms.pricePerPlayer, 35000);
      assert.equal(value.terms.lateObligation, 35000);
    },
  };
}
function guest(first, phone) {
  const data = buildPartnerPayload('new', null, { firstName: first, lastName: 'Integration', whatsapp: phone, telegram: '' });
  assert(data); return data;
}
const publicSchedule = createScheduleClient({ baseUrl: expectedOrigin, fetchImpl: previewFetch });
const events = await publicSchedule.list('es');
assert(events.some(event => event.id === soloEvent));
assert(events.some(event => event.id === fullEvent));
console.log('PASS: actual public schedule contains both isolated pair fixture events');

const player = await account(4);
const pre = await player.booking.load(soloEvent);
assert.equal(pre.registration.registered, false);
assert.equal(pre.event.price, 35000);
const solo = await player.booking.joinSolo(soloEvent, bookingQuote(pre.event), 'SEARCH', false);
assert.equal(solo.status, 'SOLO_SEARCH');
const soloSnapshot = await player.booking.load(soloEvent);
assert.equal(soloSnapshot.registration.status, 'SOLO_SEARCH');
if (termsEnabled) {
  assert(soloSnapshot.pairTerms, 'LFPT-0713 must be enabled and applicable on a fresh solo registration');
  assert.equal(soloSnapshot.pairTerms.pricePerPlayer, 35000);
  assert.equal(soloSnapshot.pairTerms.pairPrice, 70000);
  assert.equal(soloSnapshot.pairTerms.lateObligation, 35000);
  assert.equal(Date.parse(soloSnapshot.pairTerms.startsAt) - Date.parse(soloSnapshot.pairTerms.freeUntil), 3 * 3600000);
  const before = writes.length;
  await assert.rejects(player.booking.addPartnerNow(soloEvent, bookingQuote(soloSnapshot.event), guest('Sample', '+5491100009901'), null), { code: 'PAIR_TERMS_CHANGED' });
  assert.equal(writes.length, before, 'Unreviewed offer caused a POST');
} else {
  assert.equal(soloSnapshot.pairTerms, null, 'Disabled pair terms must return a valid 204/no terms');
}
const formed = await player.booking.addPartnerNow(soloEvent, bookingQuote(soloSnapshot.event), guest('Sample', '+5491100009901'), soloSnapshot.pairTerms);
assert.equal(formed.status, 'CONFIRMED');
const after = await player.booking.load(soloEvent);
assert.equal(after.registration.hasRegisteredPartner, true);
assert.equal(after.registration.partnerFirstName, 'Sample');
assert.equal(after.registration.status, 'CONFIRMED');
if (termsEnabled) await player.acceptedTerms(soloEvent);
const accepted = await player.auth.myRegistration(soloEvent);
assert.equal(accepted.registrationId, soloSnapshot.registration.registrationId);
const repeatBefore = writes.length;
assert.equal((await player.booking.addPartnerNow(soloEvent, bookingQuote(soloSnapshot.event), guest('Sample', '+5491100009901'), soloSnapshot.pairTerms)).existing, true);
assert.equal(writes.length, repeatBefore, 'Repeat caused a second mutation');
console.log('PASS: real JWT, solo registration, new partner, reviewed terms, confirmed pair and no duplicate write');

const other = await account(5);
const full = await other.booking.load(fullEvent);
assert.equal(full.event.available, 0);
if (termsEnabled) assert(full.pairTerms, 'Full open tournament still offers terms');
else assert.equal(full.pairTerms, null);
const result = await other.booking.joinWithPartner(fullEvent, bookingQuote(full.event), guest('Waiting', '+5491100009902'), full.pairTerms);
assert.equal(result.status, 'WAITLIST');
const waiting = await other.booking.load(fullEvent);
assert.equal(waiting.registration.status, 'WAITLIST');
assert.equal(waiting.registration.hasRegisteredPartner, true);
assert(waiting.registration.waitlistPosition > 0);
if (termsEnabled) await other.acceptedTerms(fullEvent);
console.log('PASS: real full tournament, new pair and actual waitlist position');
assert.deepEqual(writes, ['register-solo', 'add-partner', 'register']);
assert.equal(refreshRequests, 2);
console.log(`PASS: isolated integration finished (pair terms: ${termsMode}); 3 intended mutation requests, no production traffic`);
