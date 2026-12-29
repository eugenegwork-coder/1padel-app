import assert from 'node:assert/strict';
import test from 'node:test';
import { AuthError, createAuthClient } from '../src/auth.ts';
import { parseEventOverview, loadMyEvents, savedPriceFor, allowsIndividualCancellation, matchesCancellationCycle, hasWebsiteActions, overviewDate } from '../src/myEvents.ts';
import { myEventsCopy } from '../src/myEventsCopy.ts';

const entry = (overrides = {}) => ({
  event: { id: 42, name: 'Preview tournament', type: 'AMERICANO', status: 'REGISTRO_ABIERTO', modality: 'INDIVIDUAL', gender: 'MIXTO', level: 'TODOS', startsAt: '2030-01-20T13:00:00-03:00', clubName: 'Preview club' },
  registrationId: 175, version: 1, registrationStatus: 'CONFIRMED', mode: 'INDIVIDUAL', partnerName: null, queuedAt: null, queuePosition: null,
  participationStatus: 'NOT_REQUIRED', participation: [], replacementNeeded: false, replacementSearch: false, shareContacts: false,
  paymentStatus: 'PAID', availableActions: ['WITHDRAW'], cancellations: [], cancellationDeadlinePassed: false, ...overrides,
});
const cancellation = { eventId: '13579aaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa', tournamentId: 42, registrationId: 175, version: 1, cancelledAt: '2029-12-01T12:30:00', initiator: 'PLAYER', scope: 'PARTICIPANT', reasonCode: 'PARTICIPANT_WITHDRAWAL', organizerComment: null };
const history = () => entry({ registrationStatus: 'CANCELLED', mode: null, paymentStatus: null, availableActions: [], cancellations: [cancellation] });
const pair = () => entry({ event: { ...entry().event, modality: 'DOBLES' }, mode: 'PAIR', partnerName: 'Partner Test', availableActions: ['WITHDRAW', 'CANCEL_PAIR', 'SEARCH_REPLACEMENT'], replacementNeeded: true, replacementSearch: true,
  participationStatus: 'PENDING', participation: [{ requestId: 'aaaa0000-aaaa-4aaa-aaaa-aaaaaaaaaaaa', playerName: 'Partner Test', status: 'PENDING', delegated: true, availableActions: ['CONFIRM', 'DECLINE'] }] });
const overview = (upcoming = [entry()], past = [history()]) => ({ upcoming, history: past });
const transport = (overrides = {}) => ({ eventOverview: async () => overview(), registrations: async () => [], ownCanchaPrices: async () => [], sessionVersion: () => 1, ...overrides });

test('active and historical cycles of the same registration remain separate and use actual identifiers', () => {
  const view = parseEventOverview(overview());
  assert.equal(view.upcoming[0].registrationId, view.history[0].registrationId);
  assert.equal(view.upcoming[0].version, 1);
  assert.equal(view.history[0].cancellations[0].version, 1);
  assert.equal(view.history[0].mode, null);
  assert.equal(view.history[0].paymentStatus, null);
  assert.equal(view.upcoming[0].paymentStatus, 'PAID');
  assert.equal(allowsIndividualCancellation(view.upcoming[0], false), true);
  assert.equal(allowsIndividualCancellation(view.history[0], true), false);
});
test('pair replacement, partner, participation and allowed actions come from the server', () => {
  const active = parseEventOverview(overview([pair()], [])).upcoming[0];
  assert.equal(active.partnerName, 'Partner Test');
  assert.equal(active.participation[0].delegated, true);
  assert.deepEqual(active.participation[0].availableActions, ['CONFIRM', 'DECLINE']);
  assert.equal(active.replacementNeeded, true);
  assert.equal(hasWebsiteActions(active, false), true);
  assert.equal(allowsIndividualCancellation(active, false), false);
  const historical = parseEventOverview(overview([], [pair()])).history[0];
  assert.deepEqual(historical.availableActions, []);
  assert.deepEqual(historical.participation[0].availableActions, []);
  assert.equal(hasWebsiteActions(historical, true), false);
});
test('queue metadata and local timestamps are preserved, even with a foreign device timezone', () => {
  const row = entry({ registrationStatus: 'WAITLIST', queuePosition: 3, queuedAt: '2029-12-01T15:00:00.123456' });
  const data = parseEventOverview(overview([row])).upcoming[0];
  assert.equal(data.queuePosition, 3);
  assert.match(overviewDate(data.event.startsAt, 'es'), /13:00/);
  assert.match(overviewDate(data.queuedAt, 'es'), /15:00/);
});
test('invalid or ambiguous server contract never yields actionable cards', () => {
  for (const value of [null, {}, overview([entry({ version: -1 })]), overview([entry({ availableActions: ['UNRECOGNIZED'] })]), overview([entry(), entry()]), overview([entry({ registrationStatus: 'CANCELLED' })]), overview([entry({ event: { ...entry().event, startsAt: '2030-01-20T13:00:00' } })]), overview([], [history(), history()]), overview([], [historyWithWrongEvent()])]) {
    assert.throws(() => parseEventOverview(value), { code: 'EVENT_OVERVIEW_INVALID' });
  }
  function historyWithWrongEvent() { return { ...history(), cancellations: [{ ...cancellation, tournamentId: 200 }] }; }
});
test('cancellation requires server permission, correct cycle and deadline', () => {
  assert.equal(allowsIndividualCancellation(entry({ cancellationDeadlinePassed: true }), false), false);
  assert.equal(allowsIndividualCancellation(entry({ availableActions: [] }), false), false);
  assert.equal(allowsIndividualCancellation(entry({ registrationStatus: 'WAITLIST_INVITED' }), false), false);
  assert.equal(matchesCancellationCycle(entry(), { cancellationRegistrationId: 175, cancellationVersion: 1 }), true);
  assert.equal(matchesCancellationCycle(entry(), { cancellationRegistrationId: 175, cancellationVersion: 0 }), false);
  assert.equal(matchesCancellationCycle(entry(), { cancellationRegistrationId: 42, cancellationVersion: 1 }), false);
});
test('Cancha receipt can only belong to the exact active registration cycle', () => {
  const row = entry({ event: { ...entry().event, type: 'CANCHA_ABIERTA' } });
  const old = { eventId: 42, registrationId: 175, version: 0 };
  const other = { eventId: 42, registrationId: 176, version: 1 };
  const matching = { eventId: 42, registrationId: 175, version: 1 };
  assert.equal(savedPriceFor(row, [old, other]), undefined);
  assert.equal(savedPriceFor(row, [old, other, matching]), matching);
  assert.equal(savedPriceFor({ ...row, registrationStatus: 'CANCELLED' }, [matching]), undefined);
});
test('only an explicitly unsupported route permits legacy fallback; empty overview stays authoritative', async () => {
  let calls = 0;
  const registrations = async () => { calls++; return []; };
  const unsupported = await loadMyEvents(transport({ eventOverview: async () => { throw new AuthError('EVENT_OVERVIEW_UNSUPPORTED'); }, registrations }));
  assert.equal(unsupported.source, 'legacy');
  for (const code of ['FORBIDDEN', 'SESSION_EXPIRED', 'UNAVAILABLE']) {
    await assert.rejects(loadMyEvents(transport({ eventOverview: async () => { throw new AuthError(code); }, registrations })), { code });
  }
  await assert.rejects(loadMyEvents(transport({ eventOverview: async () => ({}), registrations })), { code: 'EVENT_OVERVIEW_INVALID' });
  const empty = await loadMyEvents(transport({ eventOverview: async () => overview([], []), registrations }));
  assert.equal(empty.source, 'overview');
  assert.equal(calls, 1);
});
test('price enrichment cannot replace canonical statuses and session changes reject stale data', async () => {
  const result = await loadMyEvents(transport({ registrations: async () => { throw new Error('temporary failure'); } }));
  assert.equal(result.source, 'overview');
  assert.equal(result.overview.upcoming[0].paymentStatus, 'PAID');
  assert.deepEqual(result.legacyPrices, []);
  let epoch = 1;
  await assert.rejects(loadMyEvents(transport({ sessionVersion: () => epoch, eventOverview: async () => { epoch++; return overview(); } })), { code: 'CANCELLED' });
});
test('private JWT endpoint and explicit unsupported HTTP status mapping', async () => {
  for (const status of [200, 404, 405, 403, 500]) {
    const calls = [];
    const json = (value, code = 200) => new Response(JSON.stringify(value), { status: code, headers: { 'Content-Type': 'application/json' } });
    const auth = createAuthClient({ store: { get: async () => null, set: async () => {} }, fetchImpl: async (url, init) => {
      if (url.endsWith('/login')) return json({ accessToken: 'test-access', refreshToken: 'test-refresh', expiresIn: 60000 });
      if (url.endsWith('/me')) return json({ id: 9, email: 'test@example.test', nombreCompleto: 'Test User' });
      calls.push({ url, init }); return json(overview(), status);
    } });
    await auth.login('test@example.test', 'test-password');
    if (status === 200) assert.deepEqual(await auth.eventOverview(), overview());
    else await assert.rejects(auth.eventOverview(), err => status === 404 || status === 405 ? err.code === 'EVENT_OVERVIEW_UNSUPPORTED' : err.code !== 'EVENT_OVERVIEW_UNSUPPORTED');
    assert.equal(calls.length, 1);
    assert.match(calls[0].url, /\/api\/players\/me\/events$/);
    assert.equal(calls[0].init.method, 'GET');
    assert.equal(calls[0].init.credentials, 'omit');
    assert.equal(calls[0].init.headers.Authorization, 'Bearer test-access');
    assert.equal(calls[0].init.body, undefined);
  }
});
test('all three languages cover the same status and action keys', () => {
  assert.deepEqual(Object.keys(myEventsCopy.ru).sort(), Object.keys(myEventsCopy.es).sort());
  assert.deepEqual(Object.keys(myEventsCopy.ru).sort(), Object.keys(myEventsCopy.en).sort());
});
