import test from 'node:test';
import assert from 'node:assert/strict';
import { latinName, invalidPartnerNames, loadNamePolicy, hasLatinFieldError } from '../src/playerNames.ts';
import { PlayerRequestError } from '../src/auth.ts';
test('matches LFPT-2093 Latin names including accents, initials and attached combining marks', () => {
  for (const name of ['José Peña', 'Jose\u0301', "O’Connor", "D'Angelo", 'Jean-Luc', 'J. R.', 'Åsa', 'A\u0301']) assert.equal(latinName(name), true, name);
  for (const name of ['Кирилл', 'Aнa', 'A2', 'Ana😀', '李', 'A-\u0301', '.-', '\u0301A']) assert.equal(latinName(name), false, name);
});
test('policy rejects only new non-Latin names when enabled, never selected legacy accounts', () => {
  const guest={isExistingUser:false,nombre:'Иван',apellido:'Петров',telefono:'+5491111111111'};
  assert.equal(invalidPartnerNames(guest,true),true);
  assert.equal(invalidPartnerNames(guest,false),false);
  assert.equal(invalidPartnerNames({...guest,isExistingUser:true,existingUserId:9},true),false);
  assert.equal(invalidPartnerNames({...guest,nombre:'José',apellido:'Peña'},true),false);
});
test('policy request is bound to selected origin, no auth/cookies or redirects; legacy fallback', async () => {
  const origin='https://preview.invalid';
  assert.equal(await loadNamePolicy(origin, async (url,init) => {
    assert.equal(url,origin+'/api/public/player-name-policy');
    assert.equal(init.credentials,'omit'); assert.equal(init.redirect,'manual');
    return Response.json({latinNamesEnabled:true});
  }),true);
  for (const response of [new Response(null,{status:404}),Response.json({latinNamesEnabled:false}),Response.json({latinNamesEnabled:'true'}),new Response('bad')]) assert.equal(await loadNamePolicy(origin, async () => response),false);
  assert.equal(await loadNamePolicy(origin, async () => { throw Error('offline'); }),false);
});
test('only recognized NAME_LATIN fields drive inline error text', () => {
  const error=new PlayerRequestError({fieldErrors:[{field:'nombre',code:'NAME_LATIN',message:'Latin'},{field:'email',code:'NAME_LATIN',message:'Email'},{field:'apellido',code:'REQUIRED',message:'Required'},null]});
  assert.equal(hasLatinFieldError(error,'nombre'),true);
  assert.equal(hasLatinFieldError(error,'apellido'),false);
  assert.equal(hasLatinFieldError(error),true);
});
