// LFPT-0902/0713/0760: use the same player-side endpoints as the website.
import { AuthError } from './auth.ts';
import type { PartnerPayload, ReplacementPayload } from './auth.ts';
import { parseEventOverview } from './myEvents.ts';
import type { EventEntry } from './myEvents.ts';
import { parsePairTerms } from './pairBooking.ts';
import type { PairTermsOffer } from './pairBooking.ts';

export type ManagementAction =
  | { kind: 'WITHDRAW' | 'CANCEL_PAIR' | 'CHANGE_CONTACT_VISIBILITY' | 'SEARCH_REPLACEMENT' | 'ADD_PARTNER' | 'REPLACE_PARTNER' }
  | { kind: 'CONFIRM' | 'DECLINE'; requestId: string };
type Registration = { registrationId: number; version: number; status: string; partnerId: number | null; canReplacePartner: boolean; replacementNeeded: boolean; isDoubleRegistration: boolean };
type Review = { requestId: string; tournamentId: number; playerName: string; status: string; delegated: boolean; canRespond: boolean; canDecline: boolean; expired: boolean; outdated: boolean };
export type PairCancellation = { token: string; legacy: boolean; late: boolean; canLeave: boolean; canReplace: boolean; freeUntil: string | null; currency: string | null; obligation: number | null; alreadyPaid: number | null; remainingDue: number | null; refundable: number | null; paymentInstructions: string | null; organizerContact: string | null };
export type ManagementReview = { epoch: number; entry: EventEntry; action: ManagementAction; registration: Registration | null; quote: PairCancellation | null; terms: PairTermsOffer | null; participation: Review | null };
type Transport = {
  sessionVersion(): number; eventOverview(): Promise<unknown>; myRegistration(id: number): Promise<unknown>;
  pairTerms(id: number): Promise<unknown>; pairCancellationQuote(id: number): Promise<unknown>;
  pairCancellationConfirm(id: number, token: string): Promise<unknown>;
  eventWithdraw(id: number, version: number): Promise<unknown>; eventVisibility(id: number, version: number, value: boolean): Promise<unknown>;
  eventReplacementSearch(id: number, value: boolean): Promise<unknown>;
  participationReview(id: string): Promise<unknown>; participationAnswer(id: string, decision: 'CONFIRM' | 'DECLINE'): Promise<unknown>;
  addPartner(id: number, partner: PartnerPayload): Promise<unknown>;
  replaceEventPartner(id: number, currentPartnerId: number, partner: ReplacementPayload): Promise<unknown>;
};
const changed = (): never => { throw new AuthError('CHANGED'); };
const invalid = (): never => { throw new AuthError('UNAVAILABLE'); };
const object = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : invalid();
const bool = (v: unknown): boolean => typeof v === 'boolean' ? v : invalid();
const int = (v: unknown, min = 1): number => typeof v === 'number' && Number.isSafeInteger(v) && v >= min ? v : invalid();
const string = (v: unknown): string => typeof v === 'string' && v.trim() ? v : invalid();
const nullable = (v: unknown): string | null => v === null ? null : typeof v === 'string' ? v : invalid();
const amount = (v: unknown): number => typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : invalid();
function parseRegistration(value: unknown, entry: EventEntry): Registration {
  const r = object(value);
  if (r.registered !== true || int(r.registrationId) !== entry.registrationId || int(r.cancellationVersion, 0) !== entry.version || r.status !== entry.registrationStatus) return changed();
  return { registrationId: int(r.registrationId), version: int(r.cancellationVersion, 0), status: string(r.status),
    partnerId: r.partnerId === null ? null : int(r.partnerId), canReplacePartner: bool(r.canReplacePartner), replacementNeeded: bool(r.replacementNeeded),
    isDoubleRegistration: r.isDoubleRegistration === null ? false : bool(r.isDoubleRegistration) };
}
export function parsePairCancellation(value: unknown): PairCancellation {
  const r = object(value), token = string(r.token), legacy = bool(r.legacy);
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(token)) return invalid();
  const common = { token, legacy, late: bool(r.late), canLeave: bool(r.canLeave), canReplace: bool(r.canReplace) };
  if (legacy) {
    if ([r.freeUntil,r.currency,r.obligation,r.alreadyPaid,r.remainingDue,r.refundable].some(v => v !== null)) return invalid();
    return { ...common, freeUntil: null, currency: null, obligation: null, alreadyPaid: null, remainingDue: null, refundable: null, paymentInstructions: nullable(r.paymentInstructions), organizerContact: nullable(r.organizerContact) };
  }
  const freeUntil = string(r.freeUntil), currency = string(r.currency);
  if (!/(?:Z|[+-]\d{2}:\d{2})$/.test(freeUntil) || !Number.isFinite(Date.parse(freeUntil)) || !/^[A-Z]{3,5}$/.test(currency)) return invalid();
  return { ...common, freeUntil, currency, obligation: amount(r.obligation), alreadyPaid: amount(r.alreadyPaid), remainingDue: amount(r.remainingDue), refundable: amount(r.refundable), paymentInstructions: nullable(r.paymentInstructions), organizerContact: nullable(r.organizerContact) };
}
function parseReview(value: unknown, entry: EventEntry, requestId: string): Review {
  const r = object(value);
  if (r.requestId !== requestId || r.tournamentId !== entry.event.id) return changed();
  const status = string(r.status);
  if (!['NOT_REQUIRED','PENDING','CONFIRMED','DECLINED'].includes(status)) return invalid();
  return { requestId, tournamentId: int(r.tournamentId), playerName: string(r.playerName), status, delegated: bool(r.delegated), canRespond: bool(r.canRespond), canDecline: bool(r.canDecline), expired: bool(r.expired), outdated: bool(r.outdated) };
}
function pairEvent(entry: EventEntry) { return entry.event.modality === 'DOBLES' && ['AMERICANO_TEAMS','AMERICANO'].includes(entry.event.type); }
function canAdd(entry: EventEntry, reg: Registration) {
  return pairEvent(entry) && !reg.partnerId && (['SOLO_SEARCH','SOLO_ADD_LATER'].includes(reg.status) ||
    reg.status === 'WAITLIST' && !reg.isDoubleRegistration || reg.status === 'CONFIRMED' && reg.isDoubleRegistration && reg.replacementNeeded && entry.replacementNeeded);
}
function canReplace(entry: EventEntry, reg: Registration) { return pairEvent(entry) && reg.canReplacePartner && reg.partnerId !== null; }
export function baseManagementActions(entry: EventEntry, historical = false): ManagementAction[] {
  if (historical) return [];
  const out: ManagementAction[] = [];
  const ownDecline = entry.participation.some(r => !r.delegated && r.availableActions.includes('DECLINE'));
  for (const a of entry.availableActions) {
    if (a === 'WITHDRAW' && (entry.mode === 'INDIVIDUAL' || ownDecline)) continue;
    out.push({ kind: a });
  }
  for (const r of entry.participation) for (const kind of r.availableActions) out.push({ kind, requestId: r.requestId });
  return out;
}
function sameEntry(a: EventEntry, b: EventEntry) {
  return JSON.stringify(a) === JSON.stringify(b);
}
function sameAction(a: ManagementAction, b: ManagementAction) { return JSON.stringify(a) === JSON.stringify(b); }
export function createEventManagement(transport: Transport) {
  let busy = false;
  // An indeterminate write must not be repeated against the same snapshot.
  const uncertain = new Map<number, { epoch: number; entry: EventEntry }>();
  function check(epoch: number) { if (transport.sessionVersion() !== epoch) throw new AuthError('CANCELLED'); }
  async function current(entry: EventEntry, epoch: number) {
    check(epoch);
    const fresh = parseEventOverview(await transport.eventOverview()).upcoming.find(row => row.registrationId === entry.registrationId);
    check(epoch);
    if (!fresh || !sameEntry(entry, fresh)) return changed();
    return fresh;
  }
  async function getRegistration(entry: EventEntry, epoch: number) {
    const reg = parseRegistration(await transport.myRegistration(entry.event.id), entry); check(epoch); return reg;
  }
  async function partnerActions(entry: EventEntry): Promise<ManagementAction[]> {
    if (!pairEvent(entry)) return [];
    const epoch = transport.sessionVersion();
    await current(entry, epoch);
    const reg = await getRegistration(entry, epoch);
    return [...(canAdd(entry, reg) ? [{ kind: 'ADD_PARTNER' } as const] : []), ...(canReplace(entry, reg) ? [{ kind: 'REPLACE_PARTNER' } as const] : [])];
  }
  async function review(entry: EventEntry, action: ManagementAction, epoch = transport.sessionVersion()): Promise<ManagementReview> {
    await current(entry, epoch);
    const pending = uncertain.get(entry.registrationId);
    if (pending && pending.epoch === epoch && sameEntry(pending.entry, entry)) throw new AuthError('UNCERTAIN');
    const result: ManagementReview = { epoch, entry, action, registration: null, quote: null, terms: null, participation: null };
    if (action.kind === 'ADD_PARTNER' || action.kind === 'REPLACE_PARTNER') {
      const reg = await getRegistration(entry, epoch);
      if (!(action.kind === 'ADD_PARTNER' ? canAdd(entry, reg) : canReplace(entry, reg))) return changed();
      result.registration = reg;
      if (action.kind === 'ADD_PARTNER') {
        result.terms = parsePairTerms(await transport.pairTerms(entry.event.id)); check(epoch);
        if (result.terms && (Date.parse(result.terms.startsAt) !== Date.parse(entry.event.startsAt) || result.terms.eventName !== entry.event.name)) return changed();
      }
      return result;
    }
    if (!baseManagementActions(entry).some(a => sameAction(a, action))) return changed();
    if (action.kind === 'CANCEL_PAIR' || action.kind === 'WITHDRAW' && entry.mode === 'PAIR') {
      result.quote = parsePairCancellation(await transport.pairCancellationQuote(entry.event.id)); check(epoch);
      if (action.kind === 'WITHDRAW' && !result.quote.canLeave) return changed();
    }
    if (action.kind === 'CONFIRM' || action.kind === 'DECLINE') {
      const r = parseReview(await transport.participationReview(action.requestId), entry, action.requestId); check(epoch);
      const listed = entry.participation.find(p => p.requestId === action.requestId);
      if (!listed || listed.playerName !== r.playerName || listed.delegated !== r.delegated || listed.status !== r.status || r.expired || r.outdated ||
          !(action.kind === 'CONFIRM' ? r.canRespond : r.canDecline)) return changed();
      result.participation = r;
    }
    return result;
  }
  async function execute(approved: ManagementReview, candidate?: PartnerPayload): Promise<PairCancellation | null> {
    if (busy) throw new AuthError('BUSY');
    busy = true; let sent = false;
    const { entry, action, epoch } = approved;
    try {
      const fresh = await review(entry, action, epoch);
      if (JSON.stringify(fresh) !== JSON.stringify(approved)) return changed();
      check(epoch);
      const eventId = entry.event.id;
      let response: unknown;
      async function send(call: () => Promise<unknown>) { check(epoch); sent = true; const value = await call(); check(epoch); return value; }
      if (action.kind === 'ADD_PARTNER' || action.kind === 'REPLACE_PARTNER') {
        if (!candidate || !candidate.nombre.trim() || !candidate.apellido.trim() || candidate.nombre.length > 100 || candidate.apellido.length > 100) return invalid();
        if (candidate.isExistingUser) {
          if (!Number.isSafeInteger(candidate.existingUserId) || candidate.existingUserId < 1 || candidate.existingUserId === fresh.registration?.partnerId) return invalid();
        } else if (!/^[+0-9 ()-]{8,19}$/.test(candidate.telefono) || candidate.telefono.replace(/\D/g, '').length < 8) return invalid();
        if (action.kind === 'ADD_PARTNER') {
          const payload = { ...candidate }; delete payload.pairTermsToken;
          if (fresh.terms) payload.pairTermsToken = fresh.terms.token;
          response = await send(() => transport.addPartner(eventId, payload));
          const r = object(response); if (r.success !== true || !['CONFIRMED','WAITLIST'].includes(String(r.status))) return invalid();
          return null;
        }
        const replacement: ReplacementPayload = { nombre: candidate.nombre, apellido: candidate.apellido,
          ...(candidate.isExistingUser ? { existingUserId: candidate.existingUserId } : { telefono: candidate.telefono }) };
        const partnerId = fresh.registration?.partnerId; if (!partnerId) return changed();
        response = await send(() => transport.replaceEventPartner(eventId, partnerId, replacement));
      } else if (action.kind === 'CANCEL_PAIR') {
        if (!fresh.quote) return changed();
        const token = fresh.quote.token;
        return parsePairCancellation(await send(() => transport.pairCancellationConfirm(eventId, token)));
      } else if (action.kind === 'WITHDRAW') response = await send(() => transport.eventWithdraw(entry.registrationId, entry.version));
      else if (action.kind === 'CHANGE_CONTACT_VISIBILITY') response = await send(() => transport.eventVisibility(entry.registrationId, entry.version, !entry.shareContacts));
      else if (action.kind === 'SEARCH_REPLACEMENT') response = await send(() => transport.eventReplacementSearch(eventId, !entry.replacementSearch));
      else if (action.kind === 'CONFIRM' || action.kind === 'DECLINE') {
        const r = parseReview(await send(() => transport.participationAnswer(action.requestId, action.kind)), entry, action.requestId);
        if (r.status !== (action.kind === 'CONFIRM' ? 'CONFIRMED' : 'DECLINED')) return invalid();
        return null;
      } else return invalid();
      if (response !== null) return invalid();
      return null;
    } catch (error) {
      if (sent && !(error instanceof AuthError && ['CHANGED','FORBIDDEN','REJECTED','RATE_LIMIT','PAIR_TERMS_CHANGED','CANCELLED','PLAYER_REQUIRED'].includes(error.code))) {
        uncertain.set(entry.registrationId, { epoch, entry }); throw new AuthError('UNCERTAIN');
      }
      throw error;
    } finally { busy = false; }
  }
  return { partnerActions, review, execute };
}
