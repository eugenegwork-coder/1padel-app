import assert from 'node:assert/strict';
import test from 'node:test';
import { AuthError, createAuthClient } from '../src/auth.ts';
import { baseManagementActions, createEventManagement, parsePairCancellation } from '../src/eventManagement.ts';
import { managementCopy } from '../src/eventManagementCopy.ts';

const id = 'aaaa0000-aaaa-4aaa-aaaa-aaaaaaaaaaaa';
const token = 'bbbb0000-bbbb-4bbb-bbbb-bbbbbbbbbbbb';
const entry = (extra = {}) => ({event:{id:42,name:'Synthetic event',type:'AMERICANO_TEAMS',status:'REGISTRO_ABIERTO',modality:'DOBLES',gender:'MIXTO',level:'TODOS',startsAt:'2030-01-20T13:00:00-03:00',clubName:'Club'},registrationId:175,version:2,registrationStatus:'CONFIRMED',mode:'PAIR',partnerName:'Old Partner',queuedAt:null,queuePosition:null,participationStatus:'NOT_REQUIRED',participation:[],replacementNeeded:false,replacementSearch:false,shareContacts:false,paymentStatus:null,availableActions:['WITHDRAW','CANCEL_PAIR'],cancellations:[],cancellationDeadlinePassed:false,...extra});
const quote = (extra = {}) => ({token,legacy:false,late:true,canLeave:true,canReplace:true,freeUntil:'2030-01-20T10:00:00-03:00',currency:'ARS',obligation:35000,alreadyPaid:10000,remainingDue:25000,refundable:0,paymentInstructions:'Synthetic payment details',organizerContact:null,...extra});
const reg = (extra = {}) => ({registered:true,registrationId:175,cancellationVersion:2,status:'CONFIRMED',partnerId:55,canReplacePartner:true,replacementNeeded:false,isDoubleRegistration:true,...extra});
const candidate = {isExistingUser:true,existingUserId:88,nombre:'New',apellido:'Player'};
const request = {requestId:id,playerName:'Guest',status:'PENDING',delegated:true,availableActions:['CONFIRM','DECLINE']};
const participation = {requestId:id,tournamentId:42,playerName:'Guest',status:'PENDING',delegated:true,canRespond:true,canDecline:true,expired:false,outdated:false};
function fixture(row = entry()) {
  let state = row, epoch = 1, currentQuote = quote(), currentReg = reg(), currentReview = participation, fail;
  const writes = [];
  const record = (name, ...args) => {writes.push([name,...args]); if(fail) throw fail; return null;};
  const transport = {
    sessionVersion:()=>epoch,eventOverview:async()=>({upcoming:state?[state]:[],history:[]}),myRegistration:async()=>currentReg,
    pairTerms:async()=>null,pairCancellationQuote:async()=>currentQuote,
    pairCancellationConfirm:async(...args)=>{record('cancel',...args);return currentQuote;},
    eventWithdraw:async(...args)=>record('withdraw',...args),eventVisibility:async(...args)=>record('visibility',...args),eventReplacementSearch:async(...args)=>record('search',...args),
    participationReview:async()=>currentReview,participationAnswer:async(...args)=>{record('participation',...args);return {...currentReview,status:args[1]==='CONFIRM'?'CONFIRMED':'DECLINED',canRespond:false};},
    addPartner:async(...args)=>{record('add',...args);return {success:true,status:'CONFIRMED'};},replaceEventPartner:async(...args)=>record('replace',...args),
  };
  return {manager:createEventManagement(transport),transport,writes,setRow:v=>state=v,setEpoch:v=>epoch=v,setQuote:v=>currentQuote=v,setReg:v=>currentReg=v,setReview:v=>currentReview=v,setFail:v=>fail=v};
}
test('pair cancellation uses exact reviewed server token and receipt, never recalculates money', async()=>{
  const row=entry(), f=fixture(row), review=await f.manager.review(row,{kind:'CANCEL_PAIR'});
  assert.equal(review.quote.remainingDue,25000); assert.equal(f.writes.length,0);
  const result=await f.manager.execute(review);assert.deepEqual(result,quote());assert.deepEqual(f.writes,[['cancel',42,token]]);
});
test('changed quote, registration cycle, partner or account requires new consent',async()=>{
  for(const alter of [f=>f.setQuote(quote({remainingDue:20000})),f=>f.setRow(entry({version:3})),f=>f.setRow(entry({partnerName:'Different'})),f=>f.setEpoch(2)]){
    const row=entry(),f=fixture(row),r=await f.manager.review(row,{kind:'CANCEL_PAIR'});alter(f);
    await assert.rejects(f.manager.execute(r), e=>['CHANGED','CANCELLED'].includes(e.code));assert.equal(f.writes.length,0);
  }
});
test('individual exit from pair uses registration ID/version and pair quote canLeave',async()=>{
  const row=entry(), f=fixture(row),r=await f.manager.review(row,{kind:'WITHDRAW'});await f.manager.execute(r);assert.deepEqual(f.writes,[['withdraw',175,2]]);
  const bad=fixture(row);bad.setQuote(quote({canLeave:false}));await assert.rejects(bad.manager.review(row,{kind:'WITHDRAW'}),{code:'CHANGED'});assert.equal(bad.writes.length,0);
});
test('visibility is versioned; replacement search uses explicit boolean and current state',async()=>{
  const row=entry({replacementNeeded:true,partnerName:null,availableActions:['CHANGE_CONTACT_VISIBILITY','SEARCH_REPLACEMENT']});
  const f=fixture(row);for(const kind of ['CHANGE_CONTACT_VISIBILITY','SEARCH_REPLACEMENT'])await f.manager.execute(await f.manager.review(row,{kind}));
  assert.deepEqual(f.writes,[['visibility',175,2,true],['search',42,true]]);
});
test('participation uses request UUID and server permissions including delegated guest',async()=>{
  const row=entry({participation:[request]}), f=fixture(row);
  for(const kind of ['CONFIRM','DECLINE'])await f.manager.execute(await f.manager.review(row,{kind,requestId:id}));
  assert.deepEqual(f.writes,[['participation',id,'CONFIRM'],['participation',id,'DECLINE']]);
  f.setReview({...participation,canDecline:false});await assert.rejects(f.manager.review(row,{kind:'DECLINE',requestId:id}),{code:'CHANGED'});
  const own=entry({participation:[{...request,delegated:false}]});
  assert(!baseManagementActions(own).some(a=>a.kind==='WITHDRAW'));
  assert.deepEqual(baseManagementActions(own,true),[]);
});
test('add partner uses current solo eligibility and offer; replace passes only exact current partner ID and candidate DTO',async()=>{
  const row=entry({mode:'SOLO',registrationStatus:'SOLO_SEARCH',partnerName:null,availableActions:['WITHDRAW','CHANGE_CONTACT_VISIBILITY']});
  const f=fixture(row);f.setReg(reg({status:'SOLO_SEARCH',partnerId:null,canReplacePartner:false,isDoubleRegistration:false}));
  assert.deepEqual(await f.manager.partnerActions(row),[{kind:'ADD_PARTNER'}]);
  const offer={token,version:1,eventName:row.event.name,startsAt:row.event.startsAt,freeUntil:'2030-01-20T10:00:00-03:00',pricePerPlayer:35000,pairPrice:70000,lateObligation:35000,currency:'ARS',category:'TODOS',regulationUrl:null};
  f.transport.pairTerms=async()=>offer;
  const review=await f.manager.review(row,{kind:'ADD_PARTNER'});await f.manager.execute(review,candidate);
  assert.deepEqual(f.writes,[['add',42,{...candidate,pairTermsToken:token}]]);
  const paired=entry(),p=fixture(paired);assert.deepEqual(await p.manager.partnerActions(paired),[{kind:'REPLACE_PARTNER'}]);const replacement=await p.manager.review(paired,{kind:'REPLACE_PARTNER'});
  p.setReg(reg({partnerId:56}));await assert.rejects(p.manager.execute(replacement,candidate),{code:'CHANGED'});assert.equal(p.writes.length,0);
  p.setReg(reg());await p.manager.execute(replacement,candidate);assert.deepEqual(p.writes,[['replace',42,55,{nombre:'New',apellido:'Player',existingUserId:88}]]);
});
test('retained confirmed pair permits addition but never treats old booked place as new terms automatically',async()=>{
  const row=entry({partnerName:null,replacementNeeded:true,availableActions:['SEARCH_REPLACEMENT','CHANGE_CONTACT_VISIBILITY']});
  const f=fixture(row);f.setReg(reg({partnerId:null,canReplacePartner:false,replacementNeeded:true}));
  assert.deepEqual(await f.manager.partnerActions(row),[{kind:'ADD_PARTNER'}]);
  await f.manager.execute(await f.manager.review(row,{kind:'ADD_PARTNER'}),candidate);
  assert.deepEqual(f.writes,[['add',42,candidate]]);
});
test('failed or malformed receipt is uncertain and cannot replay against same snapshot',async()=>{
  const row=entry(), f=fixture(row);f.setFail(new AuthError('NETWORK'));
  const r=await f.manager.review(row,{kind:'CANCEL_PAIR'});await assert.rejects(f.manager.execute(r),{code:'UNCERTAIN'});
  await assert.rejects(f.manager.review(row,{kind:'CANCEL_PAIR'}),{code:'UNCERTAIN'});assert.equal(f.writes.length,1);
  f.setRow(entry({version:3}));await assert.rejects(f.manager.execute(r),{code:'CHANGED'});assert.equal(f.writes.length,1);
});
test('legacy cancellation quote is not silently treated as zero, malformed quote fails closed',()=>{
  const legacy=quote({legacy:true,late:false,freeUntil:null,currency:null,obligation:null,alreadyPaid:null,remainingDue:null,refundable:null,paymentInstructions:null});
  assert.equal(parsePairCancellation(legacy).obligation,null);
  for(const x of [null,quote({remainingDue:-1}),quote({token:'bad'}),quote({legacy:true})])assert.throws(()=>parsePairCancellation(x),{code:'UNAVAILABLE'});
});
test('JWT management transport uses expected methods and bodies, omits cookies and does not replay a PUT after 401',async()=>{
  const calls=[];let unauthorized=false;
  const json=(v,status=200)=>new Response(JSON.stringify(v),{status,headers:{'content-type':'application/json'}});
  const auth=createAuthClient({store:{get:async()=>null,set:async()=>{}},fetchImpl:async(url,init)=>{
    if(url.endsWith('/login')||url.endsWith('/refresh'))return json({accessToken:'a',refreshToken:'r',expiresIn:60000});
    if(url.endsWith('/me'))return json({id:9,email:'test@example.test',nombreCompleto:'Test'});
    calls.push({url,init});if(unauthorized)return json({},401);return new Response(null,{status:204});
  }});await auth.login('test@example.test','test-only');
  await auth.eventWithdraw(175,2);await auth.eventVisibility(175,2,true);await auth.eventReplacementSearch(42,false);
  await auth.replaceEventPartner(42,55,{nombre:'N',apellido:'P',existingUserId:88});
  assert.deepEqual(calls.map(x=>[new URL(x.url).pathname,x.init.method,JSON.parse(x.init.body)]),[
    ['/api/players/me/events/175/withdraw','POST',{version:2}],
    ['/api/players/me/events/175/contact-visibility','PUT',{version:2,shareContacts:true}],
    ['/api/players/me/tournaments/42/replacement-search','PUT',{enabled:false}],
    ['/api/tournaments/double/42/replace-partner','POST',{currentPartnerId:55,replacement:{nombre:'N',apellido:'P',existingUserId:88}}],
  ]);
  assert(calls.every(x=>x.init.credentials==='omit'&&x.init.headers.Authorization==='Bearer a'));
  unauthorized=true;await assert.rejects(auth.eventVisibility(175,2,false),{code:'REVIEW_REQUIRED'});assert.equal(calls.length,5);
});
test('all management labels have RU/ES/EN equivalents',()=>{assert.deepEqual(Object.keys(managementCopy.ru).sort(),Object.keys(managementCopy.es).sort());assert.deepEqual(Object.keys(managementCopy.ru).sort(),Object.keys(managementCopy.en).sort());});
