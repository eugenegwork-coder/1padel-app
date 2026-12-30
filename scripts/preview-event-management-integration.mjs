// Real API smoke, ONLY against a newly initialized upstream Docker preview.
// No production URL, credentials, or executable request can enter this adapter.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { createAuthClient } from '../src/auth.ts';
import { createEventManagement } from '../src/eventManagement.ts';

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
import { parseEventOverview } from '../src/myEvents.ts';
const writes = [];
// Use the real server's 60/min greedy API bucket; the preceding cabinet smoke
// consumes part of it. Pace requests like a human instead of disabling the guard.
let lastRequest = 0;
async function previewFetch(url, init = {}) {
  const u = new URL(url);
  assert.equal(u.origin, expectedOrigin);
  assert(!u.username && !u.password && !u.hash);
  // Exact app API endpoints, no arbitrary URLs or redirects.
  assert(/^\/(api\/(auth\/(login|me|refresh)|players\/me\/(events(\/\d+\/(withdraw|contact-visibility))?|participation\/[0-9a-f-]{36}|tournaments\/\d+\/replacement-search)|tournaments\/double\/\d+\/(pair-terms|pair-cancellation|add-partner|replace-partner))|players\/tournaments\/\d+\/my-registration)$/.test(u.pathname));
  assert(!u.search);
  const method = init.method ?? 'GET';
  assert(['GET', 'POST', 'PUT'].includes(method));
  if (method !== 'GET' && !u.pathname.includes('/auth/')) writes.push(u.pathname.split('/').at(-1));
  const delay = Math.max(0, 1100 - (Date.now() - lastRequest));
  if (delay) await new Promise(resolve => setTimeout(resolve, delay));
  lastRequest = Date.now();
  const cfg = ['silent', 'show-error', 'max-time = 15', 'request = ' + JSON.stringify(method),
    'url = ' + JSON.stringify('http://127.0.0.1:8080' + u.pathname),
    'write-out = "\\n%{http_code}\\n%{content_type}"'];
  for (const [key, value] of new Headers(init.headers ?? {})) cfg.push('header = ' + JSON.stringify(key + ': ' + value));
  if (init.body !== undefined) cfg.push('data-binary = ' + JSON.stringify(String(init.body)));
  const result = command('docker', [...compose, 'exec', '-T', 'app', 'curl', '--config', '-'], cfg.join('\n') + '\n');
  const match = result.match(/\n(\d{3})\n([^\n]*)$/);
  assert(match, 'Unexpected isolated HTTP response');
  const code = Number(match[1]), body = result.slice(0, match.index);
  if (code >= 400) console.log('Isolated preview HTTP', method, u.pathname, code);
  return new Response([204, 205, 304].includes(code) ? null : body, { status: code, headers: { 'content-type': match[2] } });
}
async function account(index) {
  let refresh = null;
  const auth = createAuthClient({ baseUrl: expectedOrigin, fetchImpl: previewFetch, store: { get: async () => refresh, set: async v => { refresh = v; } } });
  const profile = await auth.login('preview-player-' + index + '@example.test', state.fixture_password);
  assert.equal(profile.id, fixtures.playerIds[index]);
  return { auth, manager: createEventManagement(auth) };
}


// Runs immediately after the cabinet smoke, in the same disposable preview. That smoke
// created a real SOLO_SEARCH registration for account 4; no SQL changes to registrations.
async function overview(account) { return parseEventOverview(await account.auth.eventOverview()); }
async function current(account,eventId) {
  const row=(await overview(account)).upcoming.find(row=>row.event.id===eventId);
  assert(row, 'Expected active synthetic entry'); return row;
}
async function execute(account,row,action,candidate) {
  return account.manager.execute(await account.manager.review(row,action),candidate);
}
await new Promise(resolve => setTimeout(resolve, 2500));
const first=await account(4), eventId=fixtures.tournamentIds[3];
let row=await current(first,eventId);
assert.equal(row.mode,'SOLO');assert.equal(row.registrationStatus,'SOLO_SEARCH');
assert.equal(row.shareContacts,false);
await execute(first,row,{kind:'CHANGE_CONTACT_VISIBILITY'});
row=await current(first,eventId);assert.equal(row.shareContacts,true);
await assert.rejects(first.manager.review({...row,version:row.version+1},{kind:'CHANGE_CONTACT_VISIBILITY'}),{code:'CHANGED'});
console.log('PASS: real own contact visibility, registration version and stale review protection');
const guest=(name,phone)=>({isExistingUser:false,nombre:name,apellido:'Integration',telefono:phone});
assert.deepEqual(await first.manager.partnerActions(row),[{kind:'ADD_PARTNER'}]);
const add=await first.manager.review(row,{kind:'ADD_PARTNER'});
assert(add.terms && add.terms.pricePerPlayer===35000);
await first.manager.execute(add,guest('First','+5491100009911'));
row=await current(first,eventId);assert.equal(row.mode,'PAIR');assert.equal(row.registrationStatus,'CONFIRMED');assert.match(row.partnerName,/First/);
assert.deepEqual(await first.manager.partnerActions(row),[{kind:'REPLACE_PARTNER'}]);
const before=row;
await execute(first,row,{kind:'REPLACE_PARTNER'},guest('Second','+5491100009912'));
row=await current(first,eventId);assert.equal(row.registrationId,before.registrationId);assert.equal(row.registrationStatus,before.registrationStatus);assert.match(row.partnerName,/Second/);
const request=row.participation.find(r=>r.delegated&&r.availableActions.includes('CONFIRM'));assert(request);
await execute(first,row,{kind:'CONFIRM',requestId:request.requestId});
row=await current(first,eventId);assert(row.participation.some(r=>r.requestId===request.requestId&&r.status==='CONFIRMED'));
await execute(first,row,{kind:'DECLINE',requestId:request.requestId});
row=await current(first,eventId);assert(row.replacementNeeded);assert.equal(row.registrationStatus,'CONFIRMED');assert.equal(row.partnerName,null);
console.log('PASS: real add with terms, booker replacement, delegated confirmation/decline, retained place');
assert(row.availableActions.includes('SEARCH_REPLACEMENT'));
const previousSearch=row.replacementSearch;
await execute(first,row,{kind:'SEARCH_REPLACEMENT'});
row=await current(first,eventId);assert.equal(row.replacementSearch,!previousSearch);
await execute(first,row,{kind:'CHANGE_CONTACT_VISIBILITY'});
row=await current(first,eventId);
assert.deepEqual(await first.manager.partnerActions(row),[{kind:'ADD_PARTNER'}]);
await execute(first,row,{kind:'ADD_PARTNER'},guest('Third','+5491100009913'));
row=await current(first,eventId);assert.match(row.partnerName,/Third/);
const cancellation=await first.manager.review(row,{kind:'CANCEL_PAIR'});
assert(cancellation.quote && !cancellation.quote.legacy);
assert.equal(cancellation.quote.currency,'ARS');assert.equal(cancellation.quote.obligation,0);
const receipt=await first.manager.execute(cancellation);assert.equal(receipt.obligation,0);
const after=await overview(first);assert(!after.upcoming.some(r=>r.event.id===eventId));assert(after.history.some(r=>r.event.id===eventId && r.cancellations.some(c=>c.scope==='PAIR')));
console.log('PASS: real replacement search, retained registration add and full pair cancellation with server receipt');
const owner=await account(0), partner=await account(1), pairId=fixtures.tournamentIds[2];
const pair=await current(owner,pairId), other=await current(partner,pairId);
assert.equal(pair.mode,'PAIR');
await execute(owner,pair,{kind:'WITHDRAW'});
const kept=await current(partner,pairId);assert.equal(kept.registrationId,other.registrationId);assert.equal(kept.registrationStatus,other.registrationStatus);assert(kept.replacementNeeded);
assert(!(await overview(owner)).upcoming.some(r=>r.event.id===pairId));
console.log('PASS: real versioned withdrawal of one player preserves second player’s place');
assert.deepEqual(writes,['contact-visibility','add-partner','replace-partner',request.requestId,request.requestId,'replacement-search','contact-visibility','add-partner','pair-cancellation','withdraw']);
console.log('PASS: isolated preview, intended actions only');
