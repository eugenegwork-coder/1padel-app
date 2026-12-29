// LFPT-0902: личная серверная проекция. Не преобразуем её в PublicTournament:
// ID заявки, версия, история и допустимые действия имеют самостоятельный смысл.
import { AuthError, registrationStatuses } from './auth.ts';
import type { Registration } from './auth.ts';
import { eventDate, tournamentTypes } from './schedule.ts';
import type { Language, TournamentType } from './schedule.ts';
import { parseOwnCanchaPrices } from './canchaBooking.ts';
import type { SavedCanchaPrice } from './canchaBooking.ts';

export const eventActions = ['WITHDRAW', 'CANCEL_PAIR', 'CHANGE_CONTACT_VISIBILITY', 'SEARCH_REPLACEMENT'] as const;
export const participationStatuses = ['NOT_REQUIRED', 'PENDING', 'CONFIRMED', 'DECLINED'] as const;
export const paymentStatuses = ['PENDING', 'PROCESSING', 'PAID', 'FAILED', 'REFUNDED', 'CANCELLED'] as const;
const modes = ['INDIVIDUAL', 'SOLO', 'PAIR'] as const;
const participationActions = ['CONFIRM', 'DECLINE'] as const;
const actors = ['PLAYER', 'OWNER', 'SYSTEM', 'UNKNOWN'] as const;
const scopes = ['PARTICIPANT', 'PAIR'] as const;
const reasons = ['PARTICIPANT_WITHDRAWAL', 'PAIR_WITHDRAWAL', 'ORGANIZER_REMOVAL', 'PLAYER_DEACTIVATED', 'PARTICIPANT_REPLACED', 'LEGACY_UNKNOWN'] as const;

export type EventAction = typeof eventActions[number];
export type ParticipationStatus = typeof participationStatuses[number];
export type PaymentStatus = typeof paymentStatuses[number];
export type OverviewEvent = {
  id: number; name: string; type: TournamentType; status: string;
  modality: 'INDIVIDUAL' | 'DOBLES'; gender: 'MASCULINO' | 'FEMENINO' | 'MIXTO'; level: string | null;
  startsAt: string; clubName: string | null;
};
export type Cancellation = {
  eventId: string; tournamentId: number; registrationId: number; version: number; cancelledAt: string | null;
  initiator: typeof actors[number]; scope: typeof scopes[number]; reasonCode: typeof reasons[number]; organizerComment: string | null;
};
export type Participation = {
  requestId: string; playerName: string; status: ParticipationStatus; delegated: boolean;
  availableActions: typeof participationActions[number][];
};
export type EventEntry = {
  event: OverviewEvent; registrationId: number; version: number; registrationStatus: typeof registrationStatuses[number];
  mode: typeof modes[number] | null; partnerName: string | null; queuedAt: string | null; queuePosition: number | null;
  participationStatus: ParticipationStatus; participation: Participation[];
  replacementNeeded: boolean; replacementSearch: boolean; shareContacts: boolean;
  paymentStatus: PaymentStatus | null; availableActions: EventAction[]; cancellations: Cancellation[];
  cancellationDeadlinePassed: boolean | null;
};
export type EventOverview = { upcoming: EventEntry[]; history: EventEntry[] };

function invalid(): never { throw new AuthError('EVENT_OVERVIEW_INVALID'); }
function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return invalid();
  return value as Record<string, unknown>;
}
function integer(value: unknown, min = 0): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min) return invalid();
  return value;
}
function string(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) return invalid();
  return value;
}
function nullableString(value: unknown): string | null {
  if (value === null) return null;
  if (typeof value !== 'string') return invalid();
  return value;
}
function bool(value: unknown): boolean { return typeof value === 'boolean' ? value : invalid(); }
function oneOf<T extends string>(value: unknown, values: readonly T[]): T {
  if (typeof value !== 'string' || !(values as readonly string[]).includes(value)) return invalid();
  return value as T;
}
function array<T>(value: unknown, parse: (entry: unknown) => T): T[] {
  if (!Array.isArray(value)) return invalid();
  return value.map(parse);
}
function unique<T>(values: T[]): T[] { if (new Set(values).size !== values.length) return invalid(); return values; }
function uuid(value: unknown): string {
  const s = string(value);
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s)) return invalid();
  return s;
}
// Сервер отдаёт OffsetDateTime для начала и LocalDateTime (без зоны) для очереди/отмены.
function date(value: unknown, offset: boolean): string {
  const s = string(value);
  const local = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?$/;
  const match = s.match(/(?:Z|[+-]\d{2}:\d{2})$/);
  if (offset && !match || !offset && match || !local.test(match ? s.slice(0, -match[0].length) : s) ||
      !Number.isFinite(Date.parse(offset ? s : s + 'Z'))) return invalid();
  return s;
}
function nullableDate(value: unknown): string | null { return value === null ? null : date(value, false); }
function parseEvent(value: unknown): OverviewEvent {
  const row = object(value);
  return { id: integer(row.id, 1), name: string(row.name), type: oneOf(row.type, tournamentTypes),
    status: oneOf(row.status, ['BORRADOR', 'PUBLICADO', 'REGISTRO_ABIERTO', 'CERRADO', 'FINALIZADO', 'CANCELADO']),
    modality: oneOf(row.modality, ['INDIVIDUAL', 'DOBLES']), gender: oneOf(row.gender, ['MASCULINO', 'FEMENINO', 'MIXTO']),
    level: nullableString(row.level), startsAt: date(row.startsAt, true), clubName: nullableString(row.clubName) };
}
function parseCancellation(value: unknown, eventId: number): Cancellation {
  const row = object(value), tournamentId = integer(row.tournamentId, 1);
  if (tournamentId !== eventId) return invalid();
  return { eventId: uuid(row.eventId), tournamentId, registrationId: integer(row.registrationId, 1), version: integer(row.version),
    cancelledAt: nullableDate(row.cancelledAt), initiator: oneOf(row.initiator, actors), scope: oneOf(row.scope, scopes),
    reasonCode: oneOf(row.reasonCode, reasons), organizerComment: nullableString(row.organizerComment) };
}
function parseParticipation(value: unknown): Participation {
  const row = object(value);
  return { requestId: uuid(row.requestId), playerName: string(row.playerName), status: oneOf(row.status, participationStatuses),
    delegated: bool(row.delegated), availableActions: unique(array(row.availableActions, action => oneOf(action, participationActions))) };
}
function parseEntry(value: unknown, historical: boolean): EventEntry {
  const row = object(value), event = parseEvent(row.event);
  const participation = array(row.participation, parseParticipation);
  unique(participation.map(request => request.requestId));
  const cancellations = array(row.cancellations, cancellation => parseCancellation(cancellation, event.id));
  unique(cancellations.map(cancellation => cancellation.eventId));
  const actions = unique(array(row.availableActions, action => oneOf(action, eventActions)));
  const status = oneOf(row.registrationStatus, registrationStatuses);
  const mode = row.mode === null ? null : oneOf(row.mode, modes);
  // В истории сервер может создать карточку отменённого цикла с той же парой registrationId/version.
  // Действия истории никогда не являются доступными для новой заявки.
  if (!historical && (status === 'CANCELLED' || mode === null || cancellations.length)) return invalid();
  return { event, registrationId: integer(row.registrationId, 1), version: integer(row.version), registrationStatus: status, mode,
    partnerName: nullableString(row.partnerName), queuedAt: nullableDate(row.queuedAt),
    queuePosition: row.queuePosition === null ? null : integer(row.queuePosition, 1),
    participationStatus: oneOf(row.participationStatus, participationStatuses),
    participation: historical ? participation.map(request => ({ ...request, availableActions: [] })) : participation,
    replacementNeeded: bool(row.replacementNeeded), replacementSearch: bool(row.replacementSearch), shareContacts: bool(row.shareContacts),
    paymentStatus: row.paymentStatus === null ? null : oneOf(row.paymentStatus, paymentStatuses),
    availableActions: historical ? [] : actions, cancellations,
    // Поле добавлено после первой версии OpenAPI. Старый ответ не означает, что срок истёк/не истёк.
    cancellationDeadlinePassed: row.cancellationDeadlinePassed === undefined ? null : bool(row.cancellationDeadlinePassed) };
}
export function parseEventOverview(value: unknown): EventOverview {
  const row = object(value);
  const upcoming = array(row.upcoming, entry => parseEntry(entry, false));
  const history = array(row.history, entry => parseEntry(entry, true));
  unique(upcoming.map(entry => entry.registrationId));
  unique(history.map(entry => entry.registrationId));
  return { upcoming, history };
}

type Transport = { eventOverview: () => Promise<unknown>; registrations: () => Promise<Registration[]>;
  ownCanchaPrices: () => Promise<unknown>; sessionVersion: () => number };
export type DashboardData = { source: 'overview'; overview: EventOverview; legacyPrices: Registration[]; savedPrices: SavedCanchaPrice[] }
  | { source: 'legacy'; registrations: Registration[]; savedPrices: SavedCanchaPrice[] };
export async function loadMyEvents(transport: Transport): Promise<DashboardData> {
  const epoch = transport.sessionVersion();
  const check = () => { if (transport.sessionVersion() !== epoch) throw new AuthError('CANCELLED'); };
  const optional = async <T>(load: () => Promise<T>, fallback: T): Promise<T> => {
    try { const data = await load(); check(); return data; }
    catch (error) {
      check();
      if (error instanceof AuthError && ['ACCOUNT_UNAVAILABLE', 'PLAYER_REQUIRED', 'SESSION_EXPIRED', 'CANCELLED'].includes(error.code)) throw error;
      return fallback;
    }
  };
  let overview: EventOverview;
  try { overview = parseEventOverview(await transport.eventOverview()); check(); }
  catch (error) {
    check();
    // Только явно отсутствующий маршрут старой версии, не ошибка сети, авторизации или контракта.
    if (!(error instanceof AuthError) || error.code !== 'EVENT_OVERVIEW_UNSUPPORTED') throw error;
    const registrations = await transport.registrations(); check();
    const savedPrices = registrations.some(item => item.active && item.status !== null && item.event.type === 'CANCHA_ABIERTA')
      ? await optional(async () => parseOwnCanchaPrices(await transport.ownCanchaPrices()), []) : [];
    return { source: 'legacy', registrations, savedPrices };
  }
  // Старое чтение используется только для информационной текущей цены мероприятия, не статусов/прав.
  const [legacyPrices, savedPrices] = await Promise.all([
    overview.upcoming.some(item => item.event.type !== 'CANCHA_ABIERTA')
      ? optional(() => transport.registrations(), []) : Promise.resolve([]),
    [...overview.upcoming, ...overview.history].some(item => item.event.type === 'CANCHA_ABIERTA' && item.registrationStatus !== 'CANCELLED')
      ? optional(async () => parseOwnCanchaPrices(await transport.ownCanchaPrices()), []) : Promise.resolve([]),
  ]);
  check();
  return { source: 'overview', overview, legacyPrices, savedPrices };
}
export function savedPriceFor(entry: EventEntry, prices: SavedCanchaPrice[]): SavedCanchaPrice | undefined {
  if (entry.event.type !== 'CANCHA_ABIERTA' || entry.registrationStatus === 'CANCELLED') return undefined;
  return prices.find(price => price.eventId === entry.event.id && price.registrationId === entry.registrationId && price.version === entry.version);
}
export function currentEventPriceFor(entry: EventEntry, registrations: Registration[]): Registration['event'] | undefined {
  if (entry.event.type === 'CANCHA_ABIERTA') return undefined;
  return registrations.find(row => row.active && row.status !== null && row.event.id === entry.event.id &&
    Date.parse(row.event.startsAt) === Date.parse(entry.event.startsAt) && row.event.type === entry.event.type)?.event;
}
export function allowsIndividualCancellation(entry: EventEntry, historical: boolean): boolean {
  return !historical && entry.mode === 'INDIVIDUAL' && entry.event.modality === 'INDIVIDUAL' &&
    ['KING_OF_COURT', 'AMERICANO', 'PADEL_CLINIC', 'CANCHA_ABIERTA'].includes(entry.event.type) &&
    ['CONFIRMED', 'WAITLIST'].includes(entry.registrationStatus) && !entry.cancellationDeadlinePassed &&
    entry.availableActions.includes('WITHDRAW');
}
export function matchesCancellationCycle(entry: Pick<EventEntry, 'registrationId' | 'version'>, snapshot: { cancellationRegistrationId?: number; cancellationVersion?: number }): boolean {
  return entry.registrationId === snapshot.cancellationRegistrationId && entry.version === snapshot.cancellationVersion;
}
export function hasWebsiteActions(entry: EventEntry, historical: boolean): boolean {
  if (historical) return false;
  return entry.availableActions.some(action => action !== 'WITHDRAW' || !allowsIndividualCancellation(entry, false)) ||
    entry.event.modality === 'DOBLES' || entry.participation.some(request => request.availableActions.length > 0);
}
// Показываем именно локальное время события из offset, а не текущую зону устройства.
// Для LocalDateTime сохраняем исходное время без вымышленной зоны.
export function overviewDate(value: string, language: Language): string {
  return eventDate(value.replace(/(?:Z|[+-]\d{2}:\d{2})$/, '') + 'Z', 'UTC', language);
}
