// Real API smoke, ONLY against a newly initialized upstream Docker preview.
// No production URL, credentials, or executable request can enter this adapter.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { createAuthClient } from '../src/auth.ts';
import { createScheduleClient } from '../src/schedule.ts';
import { createIndividualBooking, bookingQuote, cancellationQuote } from '../src/individualBooking.ts';

const revision = 'fd96f15ff607a35183369da0d39a85a01675390b';
assert(process.argv[2], 'Pass the path of a fresh isolated backend checkout');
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
import { loadMyEvents, allowsIndividualCancellation, matchesCancellationCycle, savedPriceFor } from '../src/myEvents.ts';
const writes = [];
async function previewFetch(url, init = {}) {
  const u = new URL(url);
  assert.equal(u.origin, expectedOrigin);
  assert(!u.username && !u.password && !u.hash);
  // Exact app API endpoints, no arbitrary URLs or redirects.
  assert(/^\/(api\/(auth\/(login|me|refresh)|public\/tournaments\/\d+|players\/me\/(contact-status|tournaments|events)|tournaments\/\d+\/booking-prices|tournaments\/double\/\d+\/register-solo)|players\/(booking-prices|tournaments\/\d+\/(my-registration|booking-review|booking-confirm|cancel|register)))$/.test(u.pathname));
  assert(!u.search);
  const method = init.method ?? 'GET';
  assert(['GET', 'POST'].includes(method));
  if (method === 'POST' && /(?:\/players\/tournaments\/|\/tournaments\/double\/)/.test(u.pathname)) writes.push(u.pathname.split('/').at(-1));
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
  const auth = createAuthClient({ baseUrl: expectedOrigin, fetchImpl: previewFetch, store: { get: async () => refresh, set: async v => { refresh = v; } } });
  const profile = await auth.login('preview-player-' + index + '@example.test', state.fixture_password);
  assert.equal(profile.id, fixtures.playerIds[index]);
  const schedule = createScheduleClient({ baseUrl: expectedOrigin, fetchImpl: previewFetch });
  return { auth, booking: createIndividualBooking({ ...auth, details: id => schedule.details(id, 'es') }) };
}

const original = await account(0);
const other = await account(1);
const empty = await account(4);
const originalView = await loadMyEvents(original.auth);
const otherView = await loadMyEvents(other.auth);
const emptyView = await loadMyEvents(empty.auth);
assert.equal(originalView.source, 'overview');
assert.equal(otherView.source, 'overview');
assert.equal(emptyView.source, 'overview');
const upcoming = originalView.overview.upcoming;
const past = originalView.overview.history;
assert(upcoming.some(row => row.event.id === fixtures.tournamentIds[0] && row.mode === 'INDIVIDUAL' && row.registrationStatus === 'CONFIRMED'));
assert(upcoming.some(row => row.event.id === fixtures.tournamentIds[1] && row.mode === 'INDIVIDUAL'));
const pair = upcoming.find(row => row.event.id === fixtures.tournamentIds[2]);
assert(pair && pair.mode === 'PAIR' && pair.partnerName);
assert(past.some(row => row.event.id === fixtures.tournamentIds[5] && row.registrationStatus === 'CANCELLED'));
assert(otherView.overview.upcoming.some(row => row.event.id === fixtures.tournamentIds[2]));
assert(!otherView.overview.upcoming.some(row => row.registrationId === pair.registrationId));
assert.deepEqual(emptyView.overview, { upcoming: [], history: [] });
assert.equal(writes.length, 0);
console.log('PASS: real JWT overview, event modes, partner, history, account isolation; no writes on read');
const reserveAccount = await account(2);
const reserveView = await loadMyEvents(reserveAccount.auth);
assert.equal(reserveView.source, 'overview');
assert(reserveView.overview.upcoming.some(row => row.event.id === fixtures.tournamentIds[2] && row.registrationStatus === 'WAITLIST'));
console.log('PASS: real pair reserve');
// Create the SOLO_SEARCH test state via the real registration API, rather than assuming the original fixture status.
const soloEvent = fixtures.tournamentIds[3];
const soloSql = `BEGIN;
DO $$ BEGIN
 IF current_database() <> 'padel_ui_v2_preview' OR NOT EXISTS
  (SELECT 1 FROM ui_preview.control WHERE instance_id = '${state.instance}') THEN RAISE EXCEPTION 'wrong preview database'; END IF;
 UPDATE tournaments_db SET cupo_max=4, precio=35000 WHERE id=${soloEvent} AND nombre='Preview 3';
 IF NOT FOUND THEN RAISE EXCEPTION 'wrong solo fixture'; END IF;
END $$;
COMMIT;`;
command('docker', [...compose, 'exec', '-T', 'preview-db', 'psql', '-v', 'ON_ERROR_STOP=1', '-U', 'preview', '-d', 'padel_ui_v2_preview'], soloSql);
const soloResult = await empty.auth.registerSoloPair(soloEvent, 'SEARCH', false);
assert.equal(soloResult.status, 'SOLO_SEARCH');
const soloView = await loadMyEvents(empty.auth);
assert.equal(soloView.source, 'overview');
const solo = soloView.overview.upcoming.find(row => row.event.id === soloEvent);
assert(solo && solo.mode === 'SOLO' && solo.registrationStatus === 'SOLO_SEARCH');
assert(solo.availableActions.includes('CHANGE_CONTACT_VISIBILITY'));
console.log('PASS: real solo search and server-authorized contact visibility');
// Reuse only verified synthetic event 5 (its only preview registration is inactive).
// Seed published price settings; this is NOT the production publishing operation.
const eventId = fixtures.tournamentIds[5];
assert(Number.isSafeInteger(fixtures.ownerId) && fixtures.ownerId > 0);
const sql = `BEGIN;
DO $$ BEGIN
 IF current_database() <> 'padel_ui_v2_preview' OR NOT EXISTS
   (SELECT 1 FROM ui_preview.control WHERE instance_id = '${state.instance}') THEN RAISE EXCEPTION 'wrong preview database'; END IF;
 IF EXISTS (SELECT 1 FROM tournament_registrations_db WHERE tournament_id=${eventId} AND is_active) THEN RAISE EXCEPTION 'fixture must be empty'; END IF;
 UPDATE tournaments_db SET tipo='CANCHA_ABIERTA', modalidad='INDIVIDUAL', genero_formato='MIXTO', categoria_nivel='TODOS',
   cupo_max=1, precio=30000, moneda='ARS', duration_minutes=300, duracion='5 h',
   fecha_inicio=(CURRENT_TIMESTAMP AT TIME ZONE 'America/Argentina/Buenos_Aires')::date + 10,
   hora_inicio='13:00', deadline_cancelacion=NULL
 WHERE id=${eventId} AND nombre='Preview 5' AND is_active AND estado='REGISTRO_ABIERTO';
 IF NOT FOUND THEN RAISE EXCEPTION 'wrong Cancha fixture'; END IF;
 INSERT INTO cancha_booking_configurations(event_id,revision,enabled,percentage,hours_before,ends_at,channels,tariff_codes,actor_id,created_at,published)
 VALUES (${eventId},1,true,10,48,NULL,'WEB','THREE_HOURS,FIVE_HOURS',${fixtures.ownerId},now(),true);
 INSERT INTO cancha_booking_tariffs(event_id,revision,code,duration_minutes,amount,currency,active)
 VALUES (${eventId},1,'THREE_HOURS',180,31000,'ARS',true),(${eventId},1,'FIVE_HOURS',300,41000,'ARS',true);
END $$;
COMMIT;`;
command('docker', [...compose, 'exec', '-T', 'preview-db', 'psql', '-v', 'ON_ERROR_STOP=1', '-U', 'preview', '-d', 'padel_ui_v2_preview'], sql);


const first = empty;
const snapshot = await first.booking.load(eventId);
const quote = await first.booking.prepareCancha(eventId, 'THREE_HOURS', bookingQuote(snapshot.event));
const joined = await first.booking.confirmCancha(eventId, quote);
const before = await loadMyEvents(first.auth);
assert.equal(before.source, 'overview');
const card = before.overview.upcoming.find(row => row.event.id === eventId);
assert(card && card.mode === 'INDIVIDUAL' && allowsIndividualCancellation(card, false));
assert.equal(card.registrationId, joined.registrationPrice.registrationId);
assert.equal(savedPriceFor(card, before.savedPrices).price.finalAmount, 27900);
const review = await first.booking.loadCancellation(eventId);
assert(matchesCancellationCycle(card, review));
await first.booking.cancel(eventId, cancellationQuote(review));
const cancelled = await loadMyEvents(first.auth);
assert.equal(cancelled.source, 'overview');
assert(!cancelled.overview.upcoming.some(row => row.event.id === eventId));
const record = cancelled.overview.history.find(row => row.event.id === eventId);
assert(record && record.registrationStatus === 'CANCELLED');
// The server stores the incremented cancellation version, not the submitted pre-cancel version.
assert(record.cancellations.some(row => row.registrationId === card.registrationId && row.version === card.version + 1));
assert.equal(record.availableActions.length, 0);
assert.equal(savedPriceFor(record, cancelled.savedPrices), undefined);
const next = await first.booking.load(eventId);
await first.booking.confirmCancha(eventId, await first.booking.prepareCancha(eventId, 'THREE_HOURS', bookingQuote(next.event)));
const rejoined = await loadMyEvents(first.auth);
assert.equal(rejoined.source, 'overview');
const active = rejoined.overview.upcoming.find(row => row.event.id === eventId);
assert(active && active.registrationId === card.registrationId && active.version === card.version + 1);
const prior = rejoined.overview.history.find(row => row.event.id === eventId);
assert(prior && prior.mode === null && prior.registrationStatus === 'CANCELLED' && prior.cancellations.some(row => row.version === active.version));
assert.equal(prior.availableActions.length, 0);
assert.equal(matchesCancellationCycle(card, await first.booking.loadCancellation(eventId)), false);
assert.equal(savedPriceFor(active, rejoined.savedPrices).price.finalAmount, 27900);
assert.equal(savedPriceFor(prior, rejoined.savedPrices), undefined);
assert.deepEqual(writes, ['register-solo', 'booking-review', 'booking-confirm', 'cancel', 'booking-review', 'booking-confirm']);
console.log('PASS: real Cancha receipt, cancellation and rejoin; old history stays separate and cannot cancel newer cycle');
