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

const writes = [];
async function previewFetch(url, init = {}) {
  const u = new URL(url);
  assert.equal(u.origin, expectedOrigin);
  assert(!u.username && !u.password && !u.hash);
  // Exact app API endpoints, no arbitrary URLs or redirects.
  assert(/^\/(api\/(auth\/(login|me|refresh)|public\/tournaments\/\d+|players\/me\/(contact-status|tournaments)|tournaments\/\d+\/booking-prices)|players\/(booking-prices|tournaments\/\d+\/(my-registration|booking-review|booking-confirm|cancel|register)))$/.test(u.pathname));
  assert(!u.search);
  const method = init.method ?? 'GET';
  assert(['GET', 'POST'].includes(method));
  if (method === 'POST' && /\/players\/tournaments\//.test(u.pathname)) writes.push(u.pathname.split('/').at(-1));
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
const first = await account(4);
const second = await account(5);
const snapshot = await first.booking.load(eventId);
assert.equal(snapshot.event.type, 'CANCHA_ABIERTA');
assert(snapshot.cancha?.configured && snapshot.cancha.enabled);
assert.equal(snapshot.cancha.tariffs.length, 2);
assert.equal(snapshot.cancha.tariffs.find(p => p.tariffCode === 'THREE_HOURS').finalAmount, 27900);
assert.equal(snapshot.cancha.tariffs.find(p => p.tariffCode === 'FIVE_HOURS').finalAmount, 36900);
assert.equal(snapshot.registration, null);
assert.equal(snapshot.hasContact, true);
await assert.rejects(first.booking.join(eventId, bookingQuote(snapshot.event)), { code: 'CANCHA_UNAVAILABLE' });
assert.equal(writes.length, 0);
const reviewed = await first.booking.prepareCancha(eventId, 'THREE_HOURS', bookingQuote(snapshot.event));
assert.equal(reviewed.status, 'CONFIRMED');
assert.equal(reviewed.price.finalAmount, 27900);
assert.deepEqual(writes, ['booking-review']);
const result = await first.booking.confirmCancha(eventId, reviewed);
assert.equal(result.status, 'CONFIRMED');
assert.equal(result.registrationPrice.price.finalAmount, 27900);
assert.equal(result.registrationPrice.preliminary, false);
assert.equal((await first.auth.ownCanchaPrices()).find(row => row.eventId === eventId).price.finalAmount, 27900);
assert.equal((await second.auth.bookingPrices(eventId)).registrationPrices.length, 0);
assert.equal((await first.booking.reconcile(eventId)).receipt.registrationPrice.price.finalAmount, 27900);
console.log('PASS: real JWT, server tariff/discount, separate review/confirm and private saved price');

const full = await second.booking.load(eventId);
assert.equal(full.event.available, 0);
const reserve = await second.booking.confirmCancha(eventId, await second.booking.prepareCancha(eventId, 'FIVE_HOURS', bookingQuote(full.event)));
assert.equal(reserve.status, 'WAITLIST');
assert.equal(reserve.registrationPrice.price.finalAmount, 36900);
assert.equal(reserve.registrationPrice.preliminary, true);
const before = await first.booking.loadCancellation(eventId);
assert.equal(before.cancellationVersion, 0);
await first.booking.cancel(eventId, cancellationQuote(before));
assert.equal((await first.auth.ownCanchaPrices()).some(row => row.eventId === eventId), false);
const promoted = (await second.auth.ownCanchaPrices()).find(row => row.eventId === eventId);
assert.equal(promoted.preliminary, false);
assert.equal(promoted.price.finalAmount, 36900);
console.log('PASS: reserve preliminary price and promotion, versioned cancellation');

const next = await first.booking.load(eventId);
const again = await first.booking.confirmCancha(eventId, await first.booking.prepareCancha(eventId, 'THREE_HOURS', bookingQuote(next.event)));
assert.equal(again.registrationPrice.registrationId, result.registrationPrice.registrationId);
const current = await first.booking.loadCancellation(eventId);
assert.equal(current.cancellationVersion, 1);
await assert.rejects(first.booking.cancel(eventId, cancellationQuote(before)), { code: 'CHANGED' });
await assert.rejects(first.auth.cancelIndividual(eventId, 0), { code: 'REJECTED' });
assert.equal((await first.auth.myRegistration(eventId)).cancellationVersion, 1);
assert.equal((await first.auth.ownCanchaPrices()).some(row => row.eventId === eventId), true);
await first.booking.cancel(eventId, cancellationQuote(current));
assert.equal((await first.auth.ownCanchaPrices()).some(row => row.eventId === eventId), false);
assert.deepEqual(writes, ['booking-review', 'booking-confirm', 'booking-review', 'booking-confirm', 'cancel', 'booking-review', 'booking-confirm', 'cancel', 'cancel']);
console.log('PASS: stale cancellation cannot cancel a later cycle, current version succeeds; only isolated preview traffic');
