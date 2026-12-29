import React, { useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { useAuth } from './AuthContext';
import { AuthError } from './auth';
import type { Registration } from './auth';
import { eventDate, eventPrice } from './schedule';
import type { Language } from './schedule';
import { authErrorText } from './LoginScreen';
import { messages } from './copy';
import { colors } from './theme';
import { isIndividualEvent } from './individualBooking';
import { priceText } from './canchaBooking';
import type { SavedCanchaPrice } from './canchaBooking';
import { bookingCopy } from './bookingCopy';
import { myEventsCopy } from './myEventsCopy';
import { allowsIndividualCancellation, currentEventPriceFor, hasWebsiteActions, loadMyEvents, overviewDate, savedPriceFor } from './myEvents';
import type { DashboardData, EventEntry } from './myEvents';
import { openAppUrl, runtimeConfig } from './runtimeConfig';
import CancelBookingPanel from './CancelBookingPanel';
import EventManagementPanel from './EventManagementPanel';
import { createEventManagement } from './eventManagement';

export default function MyEventsScreen({ language, onBrowse }: { language: Language; onBrowse: () => void }) {
  const auth = useAuth();
  const t = myEventsCopy[language];
  const [result, setResult] = useState<{ owner: number; data: DashboardData } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [history, setHistory] = useState(false);
  const [revision, setRevision] = useState(0);
  const [logoutError, setLogoutError] = useState(false);
  const [linkError, setLinkError] = useState(false);
  const [cancelling, setCancelling] = useState<string | null>(null);
  const owner = auth.profile?.id;
  const manager = useMemo(() => createEventManagement(auth.client), [auth.client, owner]);
  // Даже до первого эффекта после смены профиля не показываем карточки прошлого аккаунта.
  const data = result?.owner === owner ? result?.data : null;
  useEffect(() => {
    let alive = true;
    setLoading(true); setError(null); setResult(null); setCancelling(null);
    if (owner === undefined) return;
    void loadMyEvents(auth.client).then(value => { if (alive) setResult({ owner, data: value }); })
      .catch(issue => { if (alive) setError(issue instanceof AuthError ? issue.code : 'UNAVAILABLE'); })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [auth.client, owner, revision]);
  const modernRows = data?.source === 'overview' ? (history ? data.overview.history : data.overview.upcoming) : [];
  const legacyRows = data?.source === 'legacy' ? data.registrations.filter(item => {
    const past = item.status === null || Date.parse(item.event.startsAt) < Date.now() || !item.active || ['CANCELLED', 'SOLO_EXPIRED', 'PARTICIPATED'].includes(item.status) || ['FINALIZADO', 'CANCELADO', 'CERRADO'].includes(item.event.status);
    return history === past;
  }).sort((a, b) => (history ? -1 : 1) * (Date.parse(a.event.startsAt) - Date.parse(b.event.startsAt))) : [];
  function refresh() { setCancelling(null); setRevision(value => value + 1); }
  async function logout() { try { await auth.logout(); } catch { setLogoutError(true); } }
  async function open(url: string) { setLinkError(false); try { await openAppUrl(url); } catch { setLinkError(true); } }
  const dashboardUrl = runtimeConfig.apiBaseUrl + '/players/dashboard';
  const activeTab = modernRows.length + legacyRows.length;
  return <ScrollView contentContainerStyle={styles.content}>
    <View style={styles.top}><View style={{ flex: 1 }}><Text accessibilityRole="header" style={styles.title}>{t.title}</Text><Text style={styles.subtitle}>{t.subtitle}</Text></View>
      <TouchableOpacity accessibilityRole="button" onPress={() => void logout()} style={styles.smallButton}><Text style={styles.link}>{t.logout}</Text></TouchableOpacity></View>
    <View style={styles.profile}><View style={styles.avatar}><Text style={styles.initial}>{auth.profile?.name.slice(0, 1).toUpperCase()}</Text></View><View style={{ flex: 1 }}><Text style={styles.name}>{auth.profile?.name}</Text><Text style={styles.subtitle}>{auth.profile?.email}</Text></View></View>
    {logoutError && <Text accessibilityRole="alert" style={styles.error}>{t.logoutError}</Text>}
    {linkError && <Text accessibilityRole="alert" style={styles.error}>{t.openError}</Text>}
    <View style={styles.segment}>{[false, true].map(value => <TouchableOpacity key={String(value)} accessibilityRole="tab" accessibilityState={{ selected: history === value }} onPress={() => { setCancelling(null); setHistory(value); }} style={[styles.segmentTab, history === value && styles.selected]}><Text style={styles.link}>{value ? t.history : t.upcoming}</Text></TouchableOpacity>)}</View>
    <TouchableOpacity accessibilityRole="button" disabled={loading} onPress={refresh} style={styles.refresh}><Text style={styles.link}>{t.refresh} ↻</Text></TouchableOpacity>
    {loading || (!data && !error) ? <View style={styles.empty}><ActivityIndicator color={colors.orange} /><Text style={styles.subtitle}>{t.loading}</Text></View> :
      error ? <View style={styles.empty}><Text accessibilityRole="alert" style={styles.error}>{error === 'EVENT_OVERVIEW_INVALID' || error === 'UNAVAILABLE' ? t.overviewError : authErrorText(language, error)}</Text><SiteLink title={t.dashboard} onPress={() => void open(dashboardUrl)} /></View> :
      <>
        {data?.source === 'legacy' && <View style={styles.notice}><Text style={styles.subtitle}>{t.legacy}</Text><SiteLink title={t.dashboard} onPress={() => void open(dashboardUrl)} /></View>}
        {activeTab === 0 && <View style={styles.empty}><Text style={styles.name}>{t.empty}</Text><Text style={styles.subtitle}>{t.emptyHint}</Text><TouchableOpacity accessibilityRole="button" onPress={onBrowse} style={styles.open}><Text style={styles.link}>{t.browse} ›</Text></TouchableOpacity></View>}
        {data?.source === 'overview' && modernRows.map(entry => {
          const key = (history ? 'history:' : 'upcoming:') + entry.registrationId + ':' + entry.version;
          const canCancel = allowsIndividualCancellation(entry, history);
          return <OverviewCard key={key} entry={entry} historical={history} language={language}
            saved={savedPriceFor(entry, data.savedPrices)} currentPrice={history ? undefined : currentEventPriceFor(entry, data.legacyPrices)}
            onOpen={() => void open(runtimeConfig.apiBaseUrl + '/torneo/' + entry.event.id)}
            onManage={() => void open(dashboardUrl)}
            management={!history && owner !== undefined ? <EventManagementPanel entry={entry} language={language} manager={manager} profileId={owner} searchPartners={auth.pairBooking.searchPartners} onRefresh={refresh} onSite={() => void open(dashboardUrl)} /> : null}
            cancellation={canCancel ? cancelling === key ? <CancelBookingPanel tournamentId={entry.event.id} booking={auth.booking} language={language}
              expectedCycle={{ registrationId: entry.registrationId, version: entry.version }} onClose={() => setCancelling(null)} onCancelled={refresh} />
              : <CancelLink language={language} onPress={() => setCancelling(key)} /> : null} />;
        })}
        {data?.source === 'legacy' && legacyRows.map(item => {
          const key = 'legacy:' + item.registrationId;
          const canCancel = !history && item.active && ['CONFIRMED', 'WAITLIST'].includes(item.status ?? '') && isIndividualEvent(item.event);
          const saved = !history && item.active && item.status !== null && item.event.type === 'CANCHA_ABIERTA' ? data.savedPrices.find(price => price.eventId === item.event.id) : undefined;
          return <LegacyCard key={key} item={item} language={language} saved={saved} onOpen={() => void open(item.event.websiteUrl)}
            cancellation={canCancel ? cancelling === key ? <CancelBookingPanel tournamentId={item.event.id} booking={auth.booking} language={language} onClose={() => setCancelling(null)} onCancelled={refresh} />
              : <CancelLink language={language} onPress={() => setCancelling(key)} /> : null} />;
        })}
      </>}
  </ScrollView>;
}

function SiteLink({ title, onPress }: { title: string; onPress: () => void }) {
  return <TouchableOpacity accessibilityRole="link" onPress={onPress} style={styles.open}><Text style={styles.link}>{title} ↗</Text></TouchableOpacity>;
}
function CancelLink({ language, onPress }: { language: Language; onPress: () => void }) {
  return <TouchableOpacity accessibilityRole="button" onPress={onPress} style={styles.cancelLink}><Text style={[styles.link, styles.cancelLinkText]}>{bookingCopy[language].cancelAction}</Text></TouchableOpacity>;
}
function SavedPrice({ saved, language }: { saved: SavedCanchaPrice; language: Language }) {
  const bt = bookingCopy[language];
  return <View style={{ flex: 1 }}><Text style={styles.label}>{bt.savedPrice}</Text><Text style={styles.price}>{priceText(saved.price, language)}</Text>
    <Text style={styles.subtitle}>{saved.price.tariffCode === 'THREE_HOURS' ? bt.threeHours : saved.price.tariffCode === 'FIVE_HOURS' ? bt.fiveHours : bt.savedPrice}{saved.price.earlyBooking ? ` · ${bt.earlyPrice} −${saved.price.discountPercentage}%` : ''}</Text>
    {saved.preliminary && <Text style={styles.subtitle}>{bt.preliminaryPrice}</Text>}</View>;
}
function LegacyCard({ item, language, saved, onOpen, cancellation }: { item: Registration; language: Language; saved?: SavedCanchaPrice; onOpen: () => void; cancellation: React.ReactNode }) {
  const t = myEventsCopy[language], bt = bookingCopy[language];
  return <View style={styles.card}>
    {item.status !== null && <Text style={[styles.status, ['WAITLIST', 'WAITLIST_INVITED'].includes(item.status) && styles.wait]}>{t[item.active ? item.status : 'CANCELLED'] ?? item.status}</Text>}
    <Text style={styles.eventTitle}>{messages[language][item.event.type]}</Text>
    <Text style={styles.date}>{eventDate(item.event.startsAt, item.event.timeZone, language)}</Text><Text style={styles.subtitle}>{item.event.club.name}</Text>
    {item.waitlistPosition != null && item.active && <Text style={styles.subtitle}>{t.waitPosition}: {item.waitlistPosition}</Text>}
    <View style={styles.bottom}>{saved ? <SavedPrice saved={saved} language={language} /> : <Text style={styles.price}>{item.event.type === 'CANCHA_ABIERTA' ? bt.priceOnSite : eventPrice(item.event, language)}</Text>}
      <SiteLink title={t.open} onPress={onOpen} /></View>{cancellation}
  </View>;
}
function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return <View style={styles.factRow}><Text style={styles.label}>{label}</Text><Text style={styles.factValue}>{children}</Text></View>;
}
function OverviewCard({ entry, historical, language, saved, currentPrice, onOpen, onManage, cancellation, management }: {
  entry: EventEntry; historical: boolean; language: Language; saved?: SavedCanchaPrice; currentPrice?: Registration['event']; onOpen: () => void; onManage: () => void; cancellation: React.ReactNode; management: React.ReactNode;
}) {
  const t = myEventsCopy[language], bt = bookingCopy[language], event = entry.event;
  const pending = !historical && entry.participation.some(request => request.availableActions.length > 0);
  const wait = entry.registrationStatus === 'WAITLIST' || entry.registrationStatus.startsWith('SOLO_');
  const cancelled = entry.registrationStatus === 'CANCELLED';
  const statusText = t[entry.registrationStatus] ?? entry.registrationStatus;
  const modeText = entry.mode === 'PAIR' ? t.pair : entry.mode === 'SOLO' ? t.solo : entry.mode === 'INDIVIDUAL' ? t.individual : null;
  return <View style={styles.card}>
    <View style={styles.badges}><Text style={[styles.status, wait && styles.wait, cancelled && styles.cancelled]}>{wait && entry.registrationStatus.startsWith('SOLO_') ? t.WAITLIST + ' · ' : ''}{statusText}</Text>
      {pending && <Text style={[styles.status, styles.wait]}>{t.answerNeeded}</Text>}</View>
    <Text style={styles.eventTitle}>{event.name}</Text>
    <Text style={styles.subtitle}>{messages[language][event.type]} · {messages[language][event.gender]}{event.level ? ' · ' + (event.level === 'TODOS' ? messages[language].allLevels : event.level.replaceAll('_', '/')) : ''}</Text>
    <Text style={styles.date}>{overviewDate(event.startsAt, language)}</Text>{event.clubName && <Text style={styles.subtitle}>{event.clubName}</Text>}
    {(modeText || entry.partnerName || entry.queuePosition !== null || entry.queuedAt) && <View style={styles.facts}>
      {modeText && <Fact label={messages[language].entry}>{modeText}</Fact>}
      {entry.partnerName && <Fact label={t.partner}>{entry.partnerName}</Fact>}
      {entry.queuePosition !== null && <Fact label={t.waitPosition}>{entry.queuePosition}</Fact>}
      {entry.queuedAt && <Fact label={t.queueTime}>{overviewDate(entry.queuedAt, language)}</Fact>}
    </View>}
    {!historical && entry.replacementNeeded && <View style={styles.notice}><Text style={styles.name}>{t.replacementNeeded}</Text>{entry.registrationStatus === 'CONFIRMED' && <Text style={styles.subtitle}>{t.placeRetained}</Text>}
      {entry.replacementSearch && <Text style={styles.subtitle}>{t.replacementSearch}</Text>}</View>}
    {!historical && entry.shareContacts && (entry.replacementNeeded || entry.registrationStatus === 'SOLO_SEARCH') && <Text style={styles.subtitle}>{t.shareContacts}</Text>}
    {(!historical || entry.paymentStatus !== null) && <View style={styles.facts}><Fact label={t.payment}>{entry.paymentStatus ? t['pay_' + entry.paymentStatus] : t.paymentUnknown}</Fact></View>}
    {(entry.participation.length > 0 || entry.participationStatus !== 'NOT_REQUIRED') && <View style={styles.facts}>
      <Text style={styles.sectionTitle}>{t.participation}</Text>
      {entry.participation.length ? entry.participation.map(request => <Fact key={request.requestId} label={request.playerName + (request.delegated ? ' · ' + t.delegated : '')}>{t['part_' + request.status]}</Fact>)
        : <Text style={styles.factValue}>{t['part_' + entry.participationStatus]}</Text>}
    </View>}
    {historical && entry.cancellations.length > 0 && <View style={styles.facts}>
      <Text style={styles.sectionTitle}>{t.cancellationHistory}</Text>
      {entry.cancellations.map(record => <View key={record.eventId} style={styles.historyItem}>
        <Text style={styles.factValue}>{t['reason_' + record.reasonCode]}</Text>
        <Text style={styles.subtitle}>{record.cancelledAt ? overviewDate(record.cancelledAt, language) : t.unknownDate}</Text>
        <Text style={styles.subtitle}>{t.initiator}: {t['actor_' + record.initiator]} · {t.scope}: {t['scope_' + record.scope]}</Text>
        {record.organizerComment && <View><Text style={styles.label}>{t.comment}</Text><Text style={styles.factValue}>{record.organizerComment}</Text></View>}
      </View>)}
    </View>}
    <View style={styles.bottom}>{saved ? <SavedPrice saved={saved} language={language} /> : currentPrice ? <View style={{ flex: 1 }}><Text style={styles.label}>{t.eventPrice}</Text><Text style={styles.price}>{eventPrice(currentPrice, language)}</Text></View> :
      !historical ? <Text style={styles.subtitle}>{bt.priceOnSite}</Text> : <View style={{ flex: 1 }} />}
      <SiteLink title={t.open} onPress={onOpen} /></View>
    {!historical && entry.cancellationDeadlinePassed && <Text style={styles.subtitle}>{t.deadlinePassed}</Text>}
    {management}
    {hasWebsiteActions(entry, historical) && <View style={styles.manage}><SiteLink title={t.manageSite} onPress={onManage} /></View>}
    {cancellation}
  </View>;
}
const styles = StyleSheet.create({
  content: { padding: 20, paddingBottom: 30, width: '100%', maxWidth: 640, alignSelf: 'center' },
  top: { flexDirection: 'row', gap: 8, alignItems: 'flex-start' }, title: { fontSize: 27, lineHeight: 34, letterSpacing: -0.7, color: colors.ink, fontWeight: '800' },
  subtitle: { color: colors.muted, fontSize: 13, lineHeight: 20, marginTop: 5 }, smallButton: { paddingVertical: 10, minHeight: 44 }, link: { color: colors.green, fontWeight: '700', fontSize: 12 },
  profile: { flexDirection: 'row', alignItems: 'center', gap: 12, backgroundColor: colors.white, borderRadius: 16, padding: 16, marginTop: 20, borderColor: colors.line, borderWidth: 1 },
  avatar: { width: 42, height: 42, borderRadius: 21, backgroundColor: colors.greenPale, justifyContent: 'center', alignItems: 'center' }, initial: { fontSize: 20, fontWeight: '800', color: colors.ink },
  name: { color: colors.ink, fontSize: 16, fontWeight: '700' }, segment: { flexDirection: 'row', padding: 4, backgroundColor: colors.line, borderRadius: 12, marginTop: 22 },
  segmentTab: { flex: 1, minHeight: 40, justifyContent: 'center', alignItems: 'center', borderRadius: 9 }, selected: { backgroundColor: colors.white }, refresh: { alignSelf: 'flex-end', minHeight: 44, justifyContent: 'center' },
  empty: { alignItems: 'center', padding: 24, gap: 8 }, error: { color: '#A13F31', fontSize: 13, lineHeight: 20 },
  card: { borderRadius: 18, padding: 18, borderColor: colors.line, borderWidth: 1, backgroundColor: colors.white, marginBottom: 12 }, status: { color: colors.green, fontSize: 11, fontWeight: '800', alignSelf: 'flex-start', backgroundColor: colors.greenPale, borderRadius: 7, paddingHorizontal: 8, paddingVertical: 5 }, wait: { backgroundColor: colors.pale, color: '#98512F' },
  eventTitle: { color: colors.ink, fontSize: 21, lineHeight: 28, fontWeight: '800', marginTop: 12 }, date: { color: colors.ink, fontWeight: '600', fontSize: 14, marginTop: 8 },
  bottom: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginTop: 10 }, price: { color: colors.ink, fontSize: 13, fontWeight: '700' }, open: { minHeight: 44, justifyContent: 'center', paddingVertical: 8 },
  badges: { flexDirection: 'row', flexWrap: 'wrap', gap: 7 }, cancelled: { backgroundColor: colors.pale, color: '#A13F31' },
  facts: { marginTop: 13, paddingTop: 11, borderTopWidth: 1, borderColor: colors.line, gap: 7 },
  factRow: { flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-between', gap: 12 },
  label: { color: colors.muted, fontSize: 12, lineHeight: 18, flexShrink: 1 },
  factValue: { color: colors.ink, fontSize: 13, lineHeight: 19, fontWeight: '600', flexShrink: 1 },
  sectionTitle: { color: colors.ink, fontSize: 14, fontWeight: '800', lineHeight: 20 },
  notice: { marginTop: 10, marginBottom: 7, backgroundColor: colors.amberPale, borderRadius: 12, padding: 12, gap: 3 },
  historyItem: { padding: 10, backgroundColor: colors.background, borderRadius: 11, gap: 3 },
  manage: { marginTop: 8, borderTopWidth: 1, borderColor: colors.line, paddingTop: 10 },
  cancelLink: { minHeight: 36, justifyContent: 'center', marginTop: 2 }, cancelLinkText: { color: '#A13F31' },
});

