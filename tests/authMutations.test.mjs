import assert from 'node:assert/strict';
import test from 'node:test';
import { createAuthClient } from '../src/auth.ts';
const json = (value, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } });
const token = { accessToken: 'test-access', refreshToken: 'test-refresh', expiresIn: 60000 };
const player = { id: 4, email: 'test@example.test', nombreCompleto: 'Test Player' };
function fixture(reply) {
  let saved = null; const calls = [];
  const client = createAuthClient({ store: { get: async () => saved, set: async value => { saved = value; } }, fetchImpl: async (url, init) => {
    calls.push({ url, init });
    if (url.endsWith('/login') || url.endsWith('/refresh')) return json(token);
    if (url.endsWith('/me')) return json(player);
    return reply(url, init);
  } });
  return { client, calls };
}
test('authenticated registration sends one empty POST over HTTPS with no cookies or player ID', async () => {
  const f = fixture(() => json({ success: true, status: 'CONFIRMED' })); await f.client.login(player.email, 'test-only-password');
  await f.client.registerIndividual(42);
  const call = f.calls.at(-1); assert.equal(call.url, 'https://1-padel.com/players/tournaments/42/register');
  assert.equal(call.init.method, 'POST'); assert.equal(call.init.body, undefined); assert.equal(call.init.credentials, 'omit');
  assert.equal(call.init.headers.Authorization, 'Bearer test-access');
  assert.equal(f.calls.filter(call => call.init.method === 'POST' && call.url.endsWith('/register')).length, 1);
});
test('business flags and rejection text survive JSON 400 and success=false', async () => {
  for (const status of [200, 400]) {
    const f = fixture(() => json({ success: false, message: 'Set your level', needLevel: true }, status)); await f.client.login(player.email, 'test-only-password');
    await assert.rejects(f.client.registerIndividual(42), error => error.code === 'REJECTED' && error.needLevel && error.detail === 'Set your level');
  }
});
test('authenticated cancellation sends one empty POST over HTTPS with no cookies or player ID', async () => {
  const f = fixture(() => json({ success: true, message: 'Cancelled' })); await f.client.login(player.email, 'test-only-password');
  await f.client.cancelIndividual(42, 0);
  const call = f.calls.at(-1); assert.equal(call.url, 'https://1-padel.com/players/tournaments/42/cancel');
  assert.equal(call.init.method, 'POST'); assert.equal(call.init.body, undefined); assert.equal(call.init.credentials, 'omit');
  assert.equal(call.init.headers.Authorization, 'Bearer test-access');
  assert.equal(call.init.headers['If-Registration-Version'], '0');
  assert.equal(f.calls.filter(call => call.init.method === 'POST' && call.url.endsWith('/cancel')).length, 1);
});
test('cancellation rejection text (deadline passed) survives JSON 400', async () => {
  const f = fixture(() => json({ success: false, message: 'Cannot cancel registration after deadline' }, 400)); await f.client.login(player.email, 'test-only-password');
  await assert.rejects(f.client.cancelIndividual(42, 0), error => error.code === 'REJECTED' && error.detail === 'Cannot cancel registration after deadline');
});
test('401 on cancellation renews tokens but does not replay the mutation', async () => {
  const f = fixture(() => json({}, 401)); await f.client.login(player.email, 'test-only-password');
  await assert.rejects(f.client.cancelIndividual(42, 0), { code: 'REVIEW_REQUIRED' });
  assert.equal(f.calls.filter(call => call.url.endsWith('/cancel')).length, 1);
});
test('401 renews tokens but does not replay a mutation; 403 does not falsely classify player as organizer', async () => {
  for (const status of [401, 403]) {
    const f = fixture(() => json({}, status)); await f.client.login(player.email, 'test-only-password');
    await assert.rejects(f.client.registerIndividual(42), { code: status === 401 ? 'REVIEW_REQUIRED' : 'FORBIDDEN' });
    assert.equal(f.calls.filter(call => call.url.endsWith('/register')).length, 1);
  }
});
test('contact PATCH uses the same private session and does not include user ID', async () => {
  const f = fixture(() => json({ success: true })); await f.client.login(player.email, 'test-only-password');
  await f.client.saveContact({ telegramUsername: '@test_person' }); const call = f.calls.at(-1);
  assert.equal(call.init.method, 'PATCH'); assert.equal(call.init.credentials, 'omit'); assert.deepEqual(JSON.parse(call.init.body), { telegramUsername: '@test_person' });
});
// LFPT-0706/LFPT-0707: pareja — my-registration, búsqueda de compañero y las mutaciones de double-registration.
test('myRegistration is a private GET to the per-tournament endpoint', async () => {
  const f = fixture(() => json({ registered: false })); await f.client.login(player.email, 'test-only-password');
  await f.client.myRegistration(42); const call = f.calls.at(-1);
  assert.equal(call.url, 'https://1-padel.com/players/tournaments/42/my-registration');
  assert.equal(call.init.method, 'GET'); assert.equal(call.init.credentials, 'omit');
});
test('searchPartners sends tournamentId and an encoded query string, never the player ID', async () => {
  const f = fixture(() => json([])); await f.client.login(player.email, 'test-only-password');
  await f.client.searchPartners(42, 'Ana Gómez'); const call = f.calls.at(-1);
  assert.equal(call.url, 'https://1-padel.com/api/players/search?tournamentId=42&query=Ana%20G%C3%B3mez');
});
test('registerPair sends the partner payload as-is, with no email field for a new partner', async () => {
  const f = fixture(() => json({ success: true, status: 'CONFIRMED' })); await f.client.login(player.email, 'test-only-password');
  const partner = { isExistingUser: false, nombre: 'Ana', apellido: 'Gomez', telefono: '+5491111111111' };
  await f.client.registerPair(42, partner); const call = f.calls.at(-1);
  assert.equal(call.url, 'https://1-padel.com/api/tournaments/double/42/register');
  assert.equal(call.init.method, 'POST'); assert.deepEqual(JSON.parse(call.init.body), partner);
  assert.equal('email' in JSON.parse(call.init.body), false);
});
test('registerSoloPair and addPartner hit their own endpoints with the expected bodies', async () => {
  const f = fixture(() => json({ success: true, status: 'SOLO_SEARCH' })); await f.client.login(player.email, 'test-only-password');
  await f.client.registerSoloPair(42, 'SEARCH', true); let call = f.calls.at(-1);
  assert.equal(call.url, 'https://1-padel.com/api/tournaments/double/42/register-solo');
  assert.deepEqual(JSON.parse(call.init.body), { soloType: 'SEARCH', shareContacts: true });
  await f.client.addPartner(42, { isExistingUser: true, existingUserId: 9, nombre: 'Ana', apellido: 'Gomez' }); call = f.calls.at(-1);
  assert.equal(call.url, 'https://1-padel.com/api/tournaments/double/42/add-partner');
  assert.deepEqual(JSON.parse(call.init.body), { isExistingUser: true, existingUserId: 9, nombre: 'Ana', apellido: 'Gomez' });
});
test('proposePair posts to the target registration with no body', async () => {
  const f = fixture(() => json({ success: true })); await f.client.login(player.email, 'test-only-password');
  await f.client.proposePair(42, 7); const call = f.calls.at(-1);
  assert.equal(call.url, 'https://1-padel.com/api/tournaments/double/42/propose-pair/7');
  assert.equal(call.init.method, 'POST'); assert.equal(call.init.body, undefined);
});

test('addPartner sends new guest phone and optional Telegram, without email or a second registration', async () => {
  const f = fixture(() => json({ success: true, status: 'CONFIRMED' }));
  await f.client.login(player.email, 'test-only-password');
  for (const optional of [{}, { telegramUsername: '@ana_padel' }]) {
    const partner = { isExistingUser: false, nombre: 'Ana', apellido: 'Gomez', telefono: '+5491111111111', ...optional };
    const before = f.calls.length;
    await f.client.addPartner(42, partner);
    assert.equal(f.calls.length, before + 1);
    const call = f.calls.at(-1);
    assert.equal(call.url, 'https://1-padel.com/api/tournaments/double/42/add-partner');
    assert.equal(call.init.method, 'POST');
    assert.equal(call.init.headers.Authorization, 'Bearer test-access');
    assert.deepEqual(JSON.parse(call.init.body), partner);
  }
});

test('GET pair-terms accepts explicit 204 without JSON and sends the private bearer token', async () => {
  const f = fixture(() => new Response(null, { status: 204 }));
  await f.client.login(player.email, 'test-only-password');
  assert.equal(await f.client.pairTerms(42), null);
  const call = f.calls.at(-1);
  assert.equal(call.url, 'https://1-padel.com/api/tournaments/double/42/pair-terms');
  assert.equal(call.init.method, 'GET');
  assert.equal(call.init.headers.Authorization, 'Bearer test-access');
  assert.equal(call.init.body, undefined);
  assert.equal(call.init.credentials, 'omit');
});
test('offer GET returns JSON, but HTTP 404 or JSON null cannot activate the old contract', async () => {
  const offer = { token: 'example', version: 2 };
  const f = fixture(() => json(offer)); await f.client.login(player.email, 'test-only-password');
  assert.deepEqual(await f.client.pairTerms(42), offer);
  for (const reply of [() => json(null), () => json({}, 404)]) {
    const g = fixture(reply); await g.client.login(player.email, 'test-only-password');
    await assert.rejects(g.client.pairTerms(42), { code: 'UNAVAILABLE' });
  }
});
test('offer GET preserves 204 semantics after token refresh', async () => {
  let reads = 0;
  const f = fixture(() => ++reads === 1 ? json({}, 401) : new Response(null, { status: 204 }));
  await f.client.login(player.email, 'test-only-password');
  assert.equal(await f.client.pairTerms(42), null);
  assert.equal(reads, 2);
});
test('pair register and add-partner serialize the reviewed token without a separate acceptance POST', async () => {
  const f = fixture(() => json({ success: true, status: 'CONFIRMED' })); await f.client.login(player.email, 'test-only-password');
  const body = { isExistingUser: false, nombre: 'Ana', apellido: 'Gomez', telefono: '+5491111111111', pairTermsToken: 'reviewed-token' };
  for (const method of ['registerPair', 'addPartner']) {
    const before = f.calls.length;
    await f.client[method](42, body);
    assert.equal(f.calls.length, before + 1);
    assert.deepEqual(JSON.parse(f.calls.at(-1).init.body), body);
  }
});
test('a 409 from either pair mutation requires a new review and is not replayed, including problem+json', async () => {
  for (const method of ['registerPair', 'addPartner']) {
    const f = fixture(() => new Response(JSON.stringify({ detail: 'PAIR_TERMS_CHANGED' }), { status: 409, headers: { 'Content-Type': 'application/problem+json' } }));
    await f.client.login(player.email, 'test-only-password');
    const before = f.calls.length;
    await assert.rejects(f.client[method](42, { isExistingUser: true, existingUserId: 9, nombre: 'Ana', apellido: 'Gomez', pairTermsToken: 'stale' }), { code: 'PAIR_TERMS_CHANGED' });
    assert.equal(f.calls.length, before + 1);
  }
});

test('Cancha API reads tariffs and saved prices with bearer, posts only tariff code then token', async () => {
  const f = fixture(() => json({})); await f.client.login(player.email, 'test-only-password');
  const reviewToken = '12345678-1234-1234-1234-123456789abc';
  await f.client.bookingPrices(42); await f.client.ownCanchaPrices();
  await f.client.reviewCancha(42, 'FIVE_HOURS'); await f.client.confirmCancha(42, reviewToken);
  const calls = f.calls.slice(-4);
  assert.deepEqual(calls.map(call => [new URL(call.url).pathname, call.init.method]), [
    ['/api/tournaments/42/booking-prices', 'GET'], ['/players/booking-prices', 'GET'],
    ['/players/tournaments/42/booking-review', 'POST'], ['/players/tournaments/42/booking-confirm', 'POST']]);
  assert.deepEqual(JSON.parse(calls[2].init.body), { tariffCode: 'FIVE_HOURS' });
  assert.deepEqual(JSON.parse(calls[3].init.body), { token: reviewToken });
  for (const call of calls) { assert.equal(call.init.credentials, 'omit'); assert.equal(call.init.headers.Authorization, 'Bearer test-access'); }
});
test('Cancha 409, 422 and 401 never replay confirmation; invalid token/version never sends anything', async () => {
  for (const [status, code] of [[409, 'CHANGED'], [422, 'CANCHA_UNAVAILABLE'], [401, 'REVIEW_REQUIRED']]) {
    const f = fixture(() => json({ code }, status)); await f.client.login(player.email, 'test-only-password');
    await assert.rejects(f.client.confirmCancha(42, '12345678-1234-1234-1234-123456789abc'), { code });
    assert.equal(f.calls.filter(call => call.url.endsWith('/booking-confirm')).length, 1);
    await assert.rejects(f.client.confirmCancha(42, 'bad'), { code: 'UNAVAILABLE' });
    await assert.rejects(f.client.cancelIndividual(42, undefined), { code: 'UNAVAILABLE' });
    assert.equal(f.calls.filter(call => call.url.endsWith('/cancel')).length, 0);
  }
});

test('Latin-name 422 problem JSON is a definite rejection in booking, add and replacement', async () => {
  const issue = {code:'VALIDATION_ERROR',fieldErrors:[{field:'nombre',code:'NAME_LATIN',message:'Latin only'}]};
  const f=fixture(() => new Response(JSON.stringify(issue),{status:422,headers:{'Content-Type':'application/problem+json;charset=UTF-8'}}));
  await f.client.login(player.email,'test-only-password');
  const guest={isExistingUser:false,nombre:'Иван',apellido:'Test',telefono:'+5491111111111'};
  for(const request of [() => f.client.registerPair(42,guest),() => f.client.addPartner(42,guest),() => f.client.replaceEventPartner(42,8,{nombre:guest.nombre,apellido:guest.apellido,telefono:guest.telefono})]) {
    await assert.rejects(request(), e => e.code==='REJECTED' && e.fieldErrors[0].code==='NAME_LATIN');
  }
});
