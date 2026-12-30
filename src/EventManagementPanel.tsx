import React, { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, StyleSheet, Text, TextInput, TouchableOpacity, View } from 'react-native';
import type { Language } from './schedule';
import type { EventEntry } from './myEvents';
import { overviewDate } from './myEvents';
import { AuthError, PlayerRequestError } from './auth';
import type { PartnerPayload } from './auth';
import { baseManagementActions, createEventManagement } from './eventManagement';
import type { ManagementAction, ManagementReview, PairCancellation } from './eventManagement';
import { buildPartnerPayload, pairRegulationUrl } from './pairBooking';
import type { PartnerCandidate } from './pairBooking';
import { hasLatinFieldError, invalidPartnerNames, latinName, playerNameCopy } from './playerNames';
import { usePlayerNames } from './usePlayerNames';
import { pairCopy } from './pairCopy';
import { managementCopy } from './eventManagementCopy';
import { formatCanchaAmount } from './canchaBooking';
import { colors as c } from './theme';
import { openAppUrl, runtimeConfig } from './runtimeConfig';

type Props = { entry: EventEntry; language: Language; manager: ReturnType<typeof createEventManagement>; profileId: number;
  searchPartners: (id: number, query: string) => Promise<PartnerCandidate[]>; onRefresh: () => void };
function Btn({ title, onPress, disabled = false, danger = false, primary = false }: { title: string; onPress: () => void; disabled?: boolean; danger?: boolean; primary?: boolean }) {
  return <TouchableOpacity accessibilityRole="button" accessibilityState={{ disabled }} disabled={disabled} onPress={onPress}
    style={[s.button, primary && s.primary, danger && s.danger, disabled && { opacity: 0.45 }]}><Text style={[s.buttonText, primary && { color: c.white }, danger && { color: '#A13F31' }]}>{title}</Text></TouchableOpacity>;
}
function Line({ label, value }: { label: string; value: string }) {
  return <View style={s.line}><Text style={s.muted}>{label}</Text><Text style={s.value}>{value}</Text></View>;
}
function Quote({ quote, language }: { quote: PairCancellation; language: Language }) {
  const t = managementCopy[language], p = pairCopy[language];
  if (quote.legacy) return <Text style={s.body}>{t.legacy}</Text>;
  const money = (amount: number | null) => formatCanchaAmount(amount!, quote.currency!, language);
  return <View style={s.notice}>
    {quote.late && <Text style={s.warning}>{t.late}</Text>}
    <Line label={p.freeUntil} value={overviewDate(quote.freeUntil!, language)} />
    <Line label={t.obligation} value={money(quote.obligation)} /><Line label={t.paid} value={money(quote.alreadyPaid)} />
    <Line label={t.due} value={money(quote.remainingDue)} /><Line label={t.refund} value={money(quote.refundable)} />
    {(quote.refundable ?? 0) > 0 && <Text style={s.body}>{t.refundHint}</Text>}
    {(quote.remainingDue ?? 0) > 0 && <Text selectable style={s.body}>{quote.paymentInstructions || quote.organizerContact || t.contactOrganizer}</Text>}
  </View>;
}
export default function EventManagementPanel({ entry, language, manager, profileId, searchPartners, onRefresh }: Props) {
  const t = managementCopy[language], p = pairCopy[language];
  const [open, setOpen] = useState(false), [checking, setChecking] = useState(false), [working, setWorking] = useState(false);
  const latinEnabled = usePlayerNames(open);
  const nameHint = playerNameCopy[language];
  const [nameError, setNameError] = useState<PlayerRequestError | null>(null);
  const [extra, setExtra] = useState<ManagementAction[]>([]), [partnerError, setPartnerError] = useState(false), [error, setError] = useState<string | null>(null);
  const [review, setReview] = useState<ManagementReview | null>(null);
  const [receipt, setReceipt] = useState<PairCancellation | null>(null), [done, setDone] = useState(false);
  const [tab, setTab] = useState<'existing' | 'new'>('existing');
  const [query, setQuery] = useState(''), [results, setResults] = useState<PartnerCandidate[]>([]), [searched, setSearched] = useState(false);
  const [selected, setSelected] = useState<PartnerCandidate | null>(null), [candidate, setCandidate] = useState<PartnerPayload | null>(null);
  const [firstName, setFirstName] = useState(''), [lastName, setLastName] = useState(''), [whatsapp, setWhatsapp] = useState('');
  const alive = useRef(true), running = useRef(false), sequence = useRef(0);
  useEffect(() => { alive.current = true; return () => { alive.current = false; sequence.current++; }; }, []);
  const actions = [...baseManagementActions(entry), ...extra];
  const pair = entry.event.modality === 'DOBLES';
  if (!pair && actions.length === 0) return null;
  const partnerFlow = review?.action.kind === 'ADD_PARTNER' || review?.action.kind === 'REPLACE_PARTNER';
  function showError(issue: unknown) {
    if (!alive.current) return;
    setError(issue instanceof AuthError && (issue.code === 'CHANGED' || issue.code === 'PAIR_TERMS_CHANGED' || issue.code === 'REVIEW_REQUIRED') ? t.changed :
      issue instanceof AuthError && issue.code === 'UNCERTAIN' ? t.uncertain : issue instanceof AuthError && issue.code === 'RATE_LIMIT' ? t.rateLimit : issue instanceof PlayerRequestError && issue.detail ? issue.detail : t.error);
  }
  async function expand() {
    setOpen(true); setChecking(true); setPartnerError(false); setError(null);
    const token = ++sequence.current;
    try { const next = await manager.partnerActions(entry); if (alive.current && sequence.current === token) setExtra(next); }
    catch { if (alive.current && sequence.current === token) setPartnerError(true); }
    finally { if (alive.current && sequence.current === token) setChecking(false); }
  }
  function clearReview() { setReview(null); setCandidate(null); setSelected(null); setResults([]); setSearched(false); setQuery(''); setFirstName(''); setLastName(''); setWhatsapp(''); setTab('existing'); setError(null); setNameError(null); }
  async function prepare(action: ManagementAction) {
    if (running.current) return; running.current = true; setWorking(true); clearReview();
    try { const next = await manager.review(entry, action); if (alive.current) setReview(next); }
    catch (e) { showError(e); }
    finally { running.current = false; if (alive.current) setWorking(false); }
  }
  async function search() {
    if (running.current || query.trim().length < 2) return; running.current = true; setWorking(true); setError(null); setSelected(null);
    try { const next = await searchPartners(entry.event.id, query); if (alive.current) { setResults(next.filter(x => x.id !== profileId && x.id !== review?.registration?.partnerId)); setSearched(true); } }
    catch { if (alive.current) setError(p.searchError); }
    finally { running.current = false; if (alive.current) setWorking(false); }
  }
  function reviewCandidate() {
    const next = buildPartnerPayload(tab, tab === 'existing' ? selected : null, { firstName, lastName, whatsapp, telegram: '' });
    if (next && invalidPartnerNames(next, latinEnabled)) { setError(nameHint); return; }
    if (!next || next.nombre.length > 100 || next.apellido.length > 100 || !next.isExistingUser && (!/^[+0-9 ()-]{8,19}$/.test(next.telefono) || next.telefono.replace(/\D/g, '').length < 8)) { setError(t.candidateError); return; }
    setError(null); setNameError(null); setCandidate(next);
  }
  async function submit() {
    if (!review || running.current) return; running.current = true; setWorking(true); setError(null);
    try { const result = await manager.execute(review, candidate ?? undefined); if (alive.current) { setReceipt(result); setDone(true); setReview(null); setCandidate(null); } }
    catch (e) {
      if (alive.current && e instanceof PlayerRequestError && hasLatinFieldError(e)) { setNameError(e); setError(null); setCandidate(null); }
      else { showError(e); setReview(null); setCandidate(null); }
    }
    finally { running.current = false; if (alive.current) setWorking(false); }
  }
  function actionLabel(action: ManagementAction) {
    if (action.kind === 'CONFIRM' || action.kind === 'DECLINE') return t[action.kind] + ' · ' + (entry.participation.find(r => r.requestId === action.requestId)?.playerName ?? '');
    if (action.kind === 'CHANGE_CONTACT_VISIBILITY') return t[action.kind] + ': ' + (entry.shareContacts ? '✓' : '—');
    if (action.kind === 'SEARCH_REPLACEMENT') return t[action.kind] + ': ' + (entry.replacementSearch ? '✓' : '—');
    return t[action.kind];
  }
  function prompt() {
    switch (review?.action.kind) {
      case 'WITHDRAW': return entry.mode === 'PAIR' ? t.leavePair : t.leaveSolo;
      case 'CANCEL_PAIR': return t.cancelPair;
      case 'CHANGE_CONTACT_VISIBILITY': return entry.shareContacts ? t.shareOff : t.shareOn;
      case 'SEARCH_REPLACEMENT': return entry.replacementSearch ? t.searchOff : t.searchOn;
      case 'CONFIRM': return t.confirmParticipation;
      case 'DECLINE': return t.declineParticipation;
      case 'REPLACE_PARTNER': return t.replace;
      case 'ADD_PARTNER': return t.add;
    }
  }
  return <View style={s.panel}>
    {!open ? <Btn title={t.manage} onPress={() => void expand()} /> : <>
      <Text accessibilityRole="header" style={s.header}>{t.manage}</Text>
      {checking || working ? <View style={s.line}><ActivityIndicator color={c.green}/><Text style={s.muted}>{t.checking}</Text></View> : null}
      {done ? <View style={s.notice}><Text style={s.header}>{t.done}</Text>{receipt && <Quote quote={receipt} language={language}/>}<Btn title={t.refresh} onPress={onRefresh} primary /></View> :
      review ? <>
        <Text style={s.header}>{actionLabel(review.action)}</Text><Text style={s.body}>{prompt()}</Text>
        {review.participation && <View><Line label={t.name} value={review.participation.playerName}/>{review.participation.delegated && <Text style={s.body}>{t.guest}</Text>}</View>}
        {review.action.kind === 'CANCEL_PAIR' && review.quote && <Quote quote={review.quote} language={language}/>}
        {partnerFlow && !candidate && <>
          <View style={s.row}><Btn title={t.existing} disabled={working} primary={tab === 'existing'} onPress={() => { setTab('existing'); setSelected(null); }} /><Btn title={t.new} disabled={working} primary={tab === 'new'} onPress={() => { setTab('new'); setSelected(null); }}/></View>
          {tab === 'existing' ? <>
            <TextInput accessibilityLabel={p.searchLabel} placeholder={p.searchPlaceholder} value={query} onChangeText={value => {setQuery(value);setSelected(null);setResults([]);setSearched(false);}} style={s.input} editable={!working}/>
            <Btn title={t.search} disabled={working || query.trim().length < 2} onPress={() => void search()}/>
            {searched && !results.length && <Text style={s.body}>{p.noResults}</Text>}
            {results.map(result => <Btn key={result.id} title={result.nombreCompleto + (selected?.id === result.id ? ' ✓' : '')} primary={selected?.id === result.id} disabled={working} onPress={() => setSelected(result)}/>)}
          </> : <>
            {latinEnabled && <Text style={s.muted}>{nameHint}</Text>}
            <TextInput accessibilityLabel={p.firstName} placeholder={p.firstName} value={firstName} onChangeText={value => { setFirstName(value); setNameError(null); setError(null); }} maxLength={100} style={s.input} editable={!working}/>
            {((latinEnabled && !latinName(firstName)) || nameError && hasLatinFieldError(nameError, 'nombre')) && <Text accessibilityRole="alert" style={s.warning}>{nameHint}</Text>}
            <TextInput accessibilityLabel={p.lastName} placeholder={p.lastName} value={lastName} onChangeText={value => { setLastName(value); setNameError(null); setError(null); }} maxLength={100} style={s.input} editable={!working}/>
            {((latinEnabled && !latinName(lastName)) || nameError && hasLatinFieldError(nameError, 'apellido')) && <Text accessibilityRole="alert" style={s.warning}>{nameHint}</Text>}
            <TextInput accessibilityLabel={p.whatsapp} placeholder="+54…" value={whatsapp} onChangeText={setWhatsapp} maxLength={19} keyboardType="phone-pad" style={s.input} editable={!working}/>
            <Text style={s.muted}>{p.requiredFields}</Text>
          </>}
          <Btn title={t.next} disabled={working || (tab === 'new' && latinEnabled && (!latinName(firstName) || !latinName(lastName)))} onPress={reviewCandidate} primary/>
        </>}
        {partnerFlow && candidate && <>
          <Line label={p.partner} value={candidate.nombre + ' ' + candidate.apellido}/>
          {review.action.kind === 'ADD_PARTNER' && (review.terms ? <View style={s.notice}>
            <Text style={s.header}>{t.terms}</Text>
            <Line label={p.price} value={formatCanchaAmount(review.terms.pricePerPlayer, review.terms.currency, language)}/>
            <Line label={p.pairPrice} value={formatCanchaAmount(review.terms.pairPrice, review.terms.currency, language)}/>
            <Line label={p.freeUntil} value={overviewDate(review.terms.freeUntil, language)}/>
            <Line label={p.lateObligation} value={formatCanchaAmount(review.terms.lateObligation, review.terms.currency, language)}/>
            <Text style={s.body}>{p.replacementRule}</Text><Text style={s.body}>{p.arrival}</Text><Text style={s.body}>{p.confirmTermsHint}</Text>
            {pairRegulationUrl(review.terms, runtimeConfig.apiBaseUrl) && <Btn title={p.regulation} onPress={() => void openAppUrl(pairRegulationUrl(review.terms!, runtimeConfig.apiBaseUrl)!).catch(showError)} />}
          </View> : <Text style={s.body}>{t.noOffer}</Text>)}
          <Btn title={t.back} disabled={working} onPress={() => setCandidate(null)}/>
        </>}
        {(!partnerFlow || candidate) && <Btn title={partnerFlow ? t.consentPartner : t.confirm} disabled={working} primary={!['WITHDRAW','CANCEL_PAIR','DECLINE'].includes(review.action.kind)} danger={['WITHDRAW','CANCEL_PAIR','DECLINE'].includes(review.action.kind)} onPress={() => void submit()}/>}
        <Btn title={t.close} disabled={working} onPress={clearReview}/>
      </> : <>
        {actions.map(action => <Btn key={JSON.stringify(action)} title={actionLabel(action)} disabled={working || checking || !!error} danger={['WITHDRAW','CANCEL_PAIR','DECLINE'].includes(action.kind)} onPress={() => void prepare(action)}/>)}
        {!checking && !actions.length && !partnerError && <Text style={s.body}>{t.noActions}</Text>}
        {partnerError && <Text style={s.warning}>{t.partnerUnavailable}</Text>}
        {!checking && <Btn title={t.close} disabled={working} onPress={() => {setOpen(false); setExtra([]); setError(null);}}/>}
      </>}
      {error && <View><Text accessibilityRole="alert" style={s.warning}>{error}</Text><Btn title={t.refresh} disabled={working} onPress={onRefresh}/></View>}
    </>}
  </View>;
}
const s = StyleSheet.create({
  panel: { marginTop: 12, borderTopWidth: 1, borderColor: c.line, paddingTop: 12, gap: 8 },
  header: { fontSize: 15, lineHeight: 21, fontWeight: '800', color: c.ink }, body: { fontSize: 13, lineHeight: 20, color: c.ink },
  muted: { fontSize: 12, lineHeight: 18, color: c.muted, flexShrink: 1 }, value: { fontSize: 13, lineHeight: 19, fontWeight: '700', color: c.ink, flexShrink: 1, textAlign: 'right' },
  warning: { fontSize: 13, lineHeight: 20, color: '#A13F31', fontWeight: '600' }, notice: { backgroundColor: c.background, padding: 12, borderRadius: 12, gap: 8 },
  line: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 12 }, row: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  button: { minHeight: 44, borderRadius: 10, borderWidth: 1, borderColor: c.line, paddingHorizontal: 12, paddingVertical: 10, alignItems: 'center', justifyContent: 'center' },
  primary: { backgroundColor: c.green, borderColor: c.green }, danger: { borderColor: '#E4B5AE', backgroundColor: c.white }, buttonText: { color: c.green, fontSize: 13, fontWeight: '700', textAlign: 'center' },
  input: { borderWidth: 1, borderColor: c.line, borderRadius: 10, padding: 12, minHeight: 44, color: c.ink, backgroundColor: c.white, fontSize: 14 },
});
