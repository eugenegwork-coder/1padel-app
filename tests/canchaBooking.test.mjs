import assert from 'node:assert/strict';
import test from 'node:test';
import { AuthError } from '../src/auth.ts';
import { parseCanchaPrice, parseCanchaView, parseOwnCanchaPrices } from '../src/canchaBooking.ts';
import { createIndividualBooking, bookingQuote, cancellationQuote } from '../src/individualBooking.ts';

const token = '12345678-1234-1234-1234-123456789abc';
function fixture() {
  const event = { id: 42, name: 'Cancha', type: 'CANCHA_ABIERTA', modality: 'INDIVIDUAL', gender: 'MIXTO', level: 'TODOS', status: 'REGISTRO_ABIERTO', registrationOpen: true, startsAt: new Date(Date.now() + 4 * 86400000).toISOString(), timeZone: 'America/Argentina/Buenos_Aires', club: { id: 1, name: 'Test' }, price: 99999, currency: 'ARS', available: 1, cancellationDeadline: null };
  const price = { tariffCode: 'THREE_HOURS', durationMinutes: 180, standardAmount: 31000, currency: 'ARS', discountPercentage: 10, discountAmount: 3100, finalAmount: 27900, configurationRevision: 7, earlyBooking: true, offerDeadline: new Date(Date.now() + 86400000).toISOString() };
  const five = { ...price, tariffCode: 'FIVE_HOURS', durationMinutes: 300, standardAmount: 41000, discountPercentage: 0, discountAmount: 0, finalAmount: 41000, earlyBooking: false };
  const view = { configured: true, enabled: true, familyHint: false, tariffs: [price, five], registrationPrices: [] };
  const state = { event, view, rows: [], review: null, status: 'CONFIRMED', writes: 0, reviews: 0, legacy: 0, version: 0 };
  const transport = {
    details: async () => ({ ...event }), registrations: async () => state.rows,
    contactStatus: async () => ({ hasContact: true }), saveContact: async () => ({ success: true }),
    sessionVersion: () => state.version, bookingPrices: async () => structuredClone(state.view),
    reviewCancha: async (_id, code) => {
      state.reviews++;
      return state.review = { token, expiresAt: new Date(Date.now() + 600000).toISOString(), price: structuredClone(state.view.tariffs.find(price => price.tariffCode === code)), status: state.status };
    },
    confirmCancha: async (_id, received) => {
      assert.equal(received, token); state.writes++;
      const saved = { eventId: 42, registrationId: 123, version: 0, price: state.review.price, preliminary: state.status === 'WAITLIST' };
      state.view.registrationPrices = [saved];
      state.rows = [{ event, registrationId: 42, active: true, status: state.status, waitlistPosition: saved.preliminary ? 1 : null }];
      return { success: true, status: state.status, waitlistPosition: saved.preliminary ? 1 : null, registrationPrice: saved };
    },
    registerIndividual: async () => { state.legacy++; return { success: true, status: 'CONFIRMED' }; },
    cancelIndividual: async () => ({ success: true }),
    myRegistration: async () => ({ registered: false }),
  };
  const client = createIndividualBooking(transport);
  const prepare = (c = 'THREE_HOURS') => client.prepareCancha(42, c, bookingQuote(event));
  return { state, transport, client, prepare, price, five, quote: () => bookingQuote(event) };
}
test('server prices are not hardcoded; review is separate from confirmation, saved price is actual', async () => {
  const f = fixture(); const view = (await f.client.load(42)).cancha;
  assert.equal(view.tariffs[0].finalAmount, 27900); assert.equal(view.tariffs[1].finalAmount, 41000);
  assert.equal(f.state.writes, 0);
  const reviewed = await f.prepare('FIVE_HOURS');
  assert.equal(reviewed.price.finalAmount, 41000); assert.equal(f.state.writes, 0);
  const result = await f.client.confirmCancha(42, reviewed);
  assert.equal(result.registrationPrice.price.finalAmount, 41000);
  assert.equal(f.state.writes, 1); assert.equal(f.state.legacy, 0);
  assert.equal((await f.client.reconcile(42)).receipt.registrationPrice.price.tariffCode, 'FIVE_HOURS');
  await assert.rejects(f.client.confirmCancha(42, reviewed), { code: 'CHANGED' });
  assert.equal(f.state.writes, 1);
});
test('unconfigured event uses legacy only after positive server read; configured/disabled/error never does', async () => {
  for (const mode of ['configured', 'disabled', 'missing', 'malformed']) {
    const f = fixture();
    if (mode === 'disabled') f.state.view.enabled = false;
    if (mode === 'missing') f.transport.bookingPrices = async () => { throw new AuthError('NETWORK'); };
    if (mode === 'malformed') f.state.view = {};
    await assert.rejects(f.client.join(42, f.quote()), { code: 'CANCHA_UNAVAILABLE' }); assert.equal(f.state.legacy, 0);
  }
  const f = fixture(); f.state.view = { configured: false, enabled: false, familyHint: false, tariffs: [], registrationPrices: [] };
  await f.client.join(42, f.quote()); assert.equal(f.state.legacy, 1);
});
test('unoffered or STANDARD tariff, missing/altered token and discarded review cannot send confirmation', async () => {
  const f = fixture();
  await assert.rejects(f.prepare('STANDARD'), { code: 'CANCHA_UNAVAILABLE' });
  const review = await f.prepare();
  await assert.rejects(f.client.confirmCancha(42, { ...review, price: { ...review.price, finalAmount: 1 } }), { code: 'CHANGED' });
  await assert.rejects(f.client.confirmCancha(42, review), { code: 'CHANGED' });
  const next = await f.prepare(); f.client.discardCanchaReview(42);
  await assert.rejects(f.client.confirmCancha(42, next), { code: 'CHANGED' });
  assert.equal(f.state.writes, 0);
});
test('early deadline and server review expiry block writes; server price revision change demands new review', async () => {
  for (const change of ['deadline', 'token', 'revision', 'capacity', 'disabled']) {
    const f = fixture(); const review = await f.prepare();
    if (change === 'deadline' || change === 'token') {
      // Reproduce advancing device clock without actually waiting. Restore immediately.
      const now = Date.now; Date.now = () => Date.parse(change === 'deadline' ? review.price.offerDeadline : review.expiresAt) + 1;
      try { await assert.rejects(f.client.confirmCancha(42, review), { code: 'CHANGED' }); } finally { Date.now = now; }
    } else {
      if (change === 'revision') f.state.view.tariffs[0].configurationRevision++;
      if (change === 'capacity') f.state.event.available = 0;
      if (change === 'disabled') f.state.view.enabled = false;
      await assert.rejects(f.client.confirmCancha(42, review), { code: 'CHANGED' });
    }
    assert.equal(f.state.writes, 0);
  }
});
test('early discount is server authoritative; no discount invented for the five-hour tariff', async () => {
  const f = fixture(); const review = await f.prepare('FIVE_HOURS');
  assert.equal(review.price.earlyBooking, false); assert.equal(review.price.finalAmount, 41000);
  assert.equal((await f.client.confirmCancha(42, review)).registrationPrice.price.finalAmount, 41000);
});
test('WAITLIST price is preliminary and later reads use the saved promoted price, not the event price', async () => {
  const f = fixture(); f.state.status = 'WAITLIST'; f.state.event.available = 0;
  const result = await f.client.confirmCancha(42, await f.prepare());
  assert.equal(result.status, 'WAITLIST'); assert.equal(result.registrationPrice.preliminary, true);
  f.state.rows[0].status = 'CONFIRMED'; f.state.rows[0].waitlistPosition = null;
  f.state.view.registrationPrices[0] = { ...result.registrationPrice, price: { ...f.price, earlyBooking: false, discountPercentage: 0, discountAmount: 0, finalAmount: 31000 }, preliminary: false };
  assert.equal((await f.client.reconcile(42)).receipt.registrationPrice.price.finalAmount, 31000);
});
test('concurrent confirmation and uncertain response do not duplicate writes, reconcile uses only own active price', async () => {
  const f = fixture(); const review = await f.prepare();
  const original = f.transport.confirmCancha; let finish;
  f.transport.confirmCancha = async (...args) => { await new Promise(r => { finish = r; }); await original(...args); throw new AuthError('NETWORK'); };
  const first = f.client.confirmCancha(42, review);
  await assert.rejects(f.client.confirmCancha(42, review), { code: 'BUSY' });
  await new Promise(r => setImmediate(r)); finish();
  await assert.rejects(first, { code: 'UNCERTAIN' });
  await assert.rejects(f.prepare(), { code: 'UNCERTAIN' });
  const resolved = await f.client.reconcile(42);
  assert.equal(resolved.receipt.registrationPrice.price.finalAmount, 27900); assert.equal(resolved.uncertain, false);
  assert.equal(f.state.writes, 1);
});
test('rejected confirmation requires a new review, malformed successful response remains uncertain', async () => {
  for (const code of ['CHANGED', 'CANCHA_UNAVAILABLE', 'REVIEW_REQUIRED']) {
    const f = fixture(); f.transport.confirmCancha = async () => { throw new AuthError(code); };
    const review = await f.prepare();
    await assert.rejects(f.client.confirmCancha(42, review), { code });
    assert.equal(f.client.isUncertain(42), false);
    await assert.rejects(f.client.confirmCancha(42, review), { code: 'CHANGED' });
  }
  const f = fixture(); f.transport.confirmCancha = async () => ({ success: true, status: 'CONFIRMED' });
  await assert.rejects(f.client.confirmCancha(42, await f.prepare()), { code: 'UNCERTAIN' });
  assert.equal(f.client.isUncertain(42), true);
});
test('account switch invalidates preview and malformed prices cannot be used', async () => {
  const f = fixture(); const review = await f.prepare(); f.state.version++;
  await assert.rejects(f.client.confirmCancha(42, review), { code: 'CANCELLED' }); assert.equal(f.state.writes, 0);
  for (const price of [{ ...f.price, finalAmount: -1 }, { ...f.price, durationMinutes: 300 }, { ...f.price, finalAmount: 1 }]) assert.throws(() => parseCanchaPrice(price));
  assert.throws(() => parseCanchaView({ ...f.state.view, registrationPrices: [{ eventId: 99, registrationId: 123, version: 1, price: f.price, preliminary: false }] }, 42));
  assert.throws(() => parseOwnCanchaPrices([{}]));
});
