import { AuthError, PlayerRequestError } from './auth.ts';
import type { Registration } from './auth.ts';
import type { PublicTournament } from './schedule.ts';
import { isTariffCode, parseCanchaView, parseCanchaReview, parseSavedCanchaPrice, reviewExpiresAt } from './canchaBooking.ts';
import type { CanchaView, CanchaReview, SavedCanchaPrice, TariffCode } from './canchaBooking.ts';

export type BookingSnapshot = { event: PublicTournament; registration: Registration | null; hasContact: boolean; cancha?: CanchaView | null; cancellationVersion?: number; cancellationRegistrationId?: number };
export type BookingReceipt = { status: 'CONFIRMED' | 'WAITLIST'; waitlistPosition: number | null; existing: boolean; registrationPrice?: SavedCanchaPrice };
export class BookingError extends AuthError {
  snapshot?: BookingSnapshot;
  constructor(code: string, snapshot?: BookingSnapshot) { super(code); this.snapshot = snapshot; }
}
export type BookingTransport = {
  sessionVersion?: () => number;
  details: (id: number) => Promise<PublicTournament>;
  registrations: () => Promise<Registration[]>;
  contactStatus: () => Promise<unknown>;
  saveContact: (value: { telefono?: string; telegramUsername?: string }) => Promise<unknown>;
  registerIndividual: (id: number) => Promise<unknown>;
  cancelIndividual: (id: number, version: number) => Promise<unknown>;
  myRegistration: (id: number) => Promise<unknown>;
  bookingPrices: (id: number) => Promise<unknown>;
  reviewCancha: (id: number, code: TariffCode) => Promise<unknown>;
  confirmCancha: (id: number, token: string) => Promise<unknown>;
};
export function isIndividualEvent(event: PublicTournament) {
  return event.modality === 'INDIVIDUAL' && ['KING_OF_COURT', 'AMERICANO', 'PADEL_CLINIC', 'CANCHA_ABIERTA'].includes(event.type);
}
export function cancellationDeadline(event: PublicTournament) {
  return event.cancellationDeadline ?? new Date(Date.parse(event.startsAt) - 86400000).toISOString();
}
// Отслеживаем и цену, и важные признаки заявки, а не только количество мест.
export function bookingQuote(event: PublicTournament) {
  return JSON.stringify([event.id, event.name, event.type, event.modality, event.gender, event.level, event.status,
    event.registrationOpen, event.price, event.currency, event.startsAt, event.timeZone, event.club.id, event.club.name, event.club.address, event.duration, event.description,
    cancellationDeadline(event), event.available > 0]);
}
// Отмена — отдельная проверка от записи: кроме данных мероприятия, значим и собственный статус
// регистрации игрока (WAITLIST ↔ CONFIRMED, смена позиции в листе ожидания) между проверкой и подтверждением.
export function cancellationQuote(snapshot: Pick<BookingSnapshot, 'event' | 'registration' | 'cancellationVersion' | 'cancellationRegistrationId'>) {
  return JSON.stringify([bookingQuote(snapshot.event), snapshot.registration?.status ?? null, snapshot.registration?.waitlistPosition ?? null, snapshot.cancellationRegistrationId ?? null, snapshot.cancellationVersion ?? null]);
}
export function parseBookingReceipt(value: unknown, existing = false): BookingReceipt {
  const row = value as Record<string, unknown> | null;
  if (!row || typeof row !== 'object' || Array.isArray(row) || row.success !== true || !['CONFIRMED', 'WAITLIST'].includes(String(row.status))) throw new BookingError('UNCERTAIN');
  if (row.waitlistPosition != null && (!Number.isSafeInteger(row.waitlistPosition) || Number(row.waitlistPosition) < 1)) throw new BookingError('UNCERTAIN');
  return { status: row.status as BookingReceipt['status'], waitlistPosition: row.waitlistPosition as number | null ?? null, existing };
}
function parseCancellationReceipt(value: unknown) {
  const row = value as Record<string, unknown> | null;
  if (!row || typeof row !== 'object' || Array.isArray(row) || row.success !== true) throw new BookingError('UNCERTAIN');
}
export function createIndividualBooking(transport: BookingTransport) {
  const sessionVersion = transport.sessionVersion?.();
  function checkAccount() {
    if (transport.sessionVersion?.() !== sessionVersion) throw new AuthError('CANCELLED');
  }
  const pending = new Set<number>();
  const uncertain = new Set<number>();
  const cancellationUncertain = new Set<number>();
  const reviews = new Map<number, { review: CanchaReview; eventQuote: string }>();
  function knownRejection(error: unknown) {
    return error instanceof PlayerRequestError || error instanceof AuthError &&
      ['REVIEW_REQUIRED', 'RATE_LIMIT', 'FORBIDDEN', 'SESSION_EXPIRED', 'CANCELLED', 'PLAYER_REQUIRED', 'CHANGED', 'CANCHA_UNAVAILABLE'].includes(error.code);
  }
  async function load(id: number): Promise<BookingSnapshot> {
    checkAccount();
    if (!Number.isSafeInteger(id) || id < 1) throw new BookingError('UNAVAILABLE');
    const [event, registrations, contact] = await Promise.all([transport.details(id), transport.registrations(), transport.contactStatus()]);
    checkAccount();
    if (event.id !== id || !contact || typeof contact !== 'object' || typeof (contact as { hasContact?: unknown }).hasContact !== 'boolean') throw new BookingError('UNAVAILABLE');
    const registration = registrations.find(row => row.event.id === id && row.active && row.status !== null) ?? null;
    const snapshot: BookingSnapshot = { event, registration, hasContact: (contact as { hasContact: boolean }).hasContact };
    if (event.type === 'CANCHA_ABIERTA' && isIndividualEvent(event)) {
      try { snapshot.cancha = parseCanchaView(await transport.bookingPrices(id), id); }
      catch (error) {
        if (error instanceof AuthError && ['CANCELLED', 'SESSION_EXPIRED', 'PLAYER_REQUIRED'].includes(error.code)) throw error;
        snapshot.cancha = null; // Ошибка/старый сервер не равнозначны отсутствию опубликованных тарифов.
      }
    }
    checkAccount();
    return snapshot;
  }
  async function loadCancellation(id: number): Promise<BookingSnapshot> {
    const snapshot = await load(id);
    if (snapshot.registration && isIndividualEvent(snapshot.event)) {
      try {
        const value = await transport.myRegistration(id) as Record<string, unknown> | null;
        checkAccount();
        if (value?.registered === true && value.isDoubleRegistration !== true && value.status === snapshot.registration.status &&
            (value.waitlistPosition ?? null) === snapshot.registration.waitlistPosition &&
            Number.isSafeInteger(value.registrationId) && Number(value.registrationId) > 0 &&
            Number.isSafeInteger(value.cancellationVersion) && Number(value.cancellationVersion) >= 0) {
          snapshot.cancellationVersion = Number(value.cancellationVersion);
          snapshot.cancellationRegistrationId = Number(value.registrationId);
        }
      } catch (error) {
        checkAccount();
        if (error instanceof AuthError && ['CANCELLED', 'SESSION_EXPIRED', 'PLAYER_REQUIRED'].includes(error.code)) throw error;
      }
    }
    checkAccount();
    return snapshot;
  }
  function guard(snapshot: BookingSnapshot) {
    if (!isIndividualEvent(snapshot.event)) throw new BookingError('NOT_INDIVIDUAL', snapshot);
    if (!snapshot.event.registrationOpen || snapshot.event.status !== 'REGISTRO_ABIERTO' || Date.parse(snapshot.event.startsAt) <= Date.now()) throw new BookingError('CLOSED', snapshot);
    if (!snapshot.hasContact) throw new BookingError('NEED_CONTACT', snapshot);
  }
  function existing(snapshot: BookingSnapshot): BookingReceipt | null {
    if (!snapshot.registration) return null;
    const { status, waitlistPosition } = snapshot.registration;
    if (status !== 'CONFIRMED' && status !== 'WAITLIST') throw new BookingError('EXISTING', snapshot);
    const registrationPrice = snapshot.cancha?.registrationPrices[0];
    return { status, waitlistPosition, existing: true, ...(registrationPrice ? { registrationPrice } : {}) };
  }
  return {
    load, loadCancellation,
    discardCanchaReview: (id: number) => { reviews.delete(id); },
    isUncertain: (id: number) => uncertain.has(id) || cancellationUncertain.has(id),
    async reconcile(id: number) {
      reviews.delete(id);
      const snapshot = await load(id);
      const receipt = existing(snapshot);
      if (receipt) uncertain.delete(id);
      // Отсутствие записи после тайм-аута ещё не доказывает, что первый POST не завершится.
      return { snapshot, receipt, uncertain: uncertain.has(id) };
    },
    // Отмена — зеркало reconcile(): там "запись нашлась" снимает неопределённость,
    // здесь, наоборот, снимает её именно отсутствие активной записи.
    async reconcileCancellation(id: number) {
      const snapshot = await loadCancellation(id);
      const active = !!snapshot.registration && ['CONFIRMED', 'WAITLIST'].includes(snapshot.registration.status ?? '');
      if (!active) cancellationUncertain.delete(id);
      return { snapshot, cancelled: !active, uncertain: cancellationUncertain.has(id) };
    },
    async saveContact(value: { telefono?: string; telegramUsername?: string }) {
      checkAccount();
      const telefono = value.telefono?.trim(); const telegramUsername = value.telegramUsername?.trim();
      if ((!telefono || !/^\+?[0-9\s\-()]{8,20}$/.test(telefono)) && (!telegramUsername || !/^@?[A-Za-z][A-Za-z0-9_]{4,31}$/.test(telegramUsername))) throw new BookingError('NEED_CONTACT');
      // Не отправляем второе заполненное, но некорректное поле на сервер.
      if (telefono && !/^\+?[0-9\s\-()]{8,20}$/.test(telefono) || telegramUsername && !/^@?[A-Za-z][A-Za-z0-9_]{4,31}$/.test(telegramUsername)) throw new BookingError('NEED_CONTACT');
      const reply = await transport.saveContact({ ...(telefono ? { telefono } : {}), ...(telegramUsername ? { telegramUsername } : {}) });
      if (!reply || typeof reply !== 'object' || (reply as { success?: unknown }).success !== true) throw new BookingError('UNAVAILABLE');
    },
    async join(id: number, quote: string): Promise<BookingReceipt> {
      if (pending.has(id)) throw new BookingError('BUSY');
      if (uncertain.has(id) || cancellationUncertain.has(id)) throw new BookingError('UNCERTAIN');
      pending.add(id);
      try {
        const snapshot = await load(id);
        if (!isIndividualEvent(snapshot.event)) throw new BookingError('NOT_INDIVIDUAL', snapshot);
        const receipt = existing(snapshot);
        if (receipt) return receipt;
        guard(snapshot);
        if (bookingQuote(snapshot.event) !== quote) throw new BookingError('CHANGED', snapshot);
        if (snapshot.event.type === 'CANCHA_ABIERTA' && (!snapshot.cancha || snapshot.cancha.configured)) throw new BookingError('CANCHA_UNAVAILABLE', snapshot);
        checkAccount();
        try { return parseBookingReceipt(await transport.registerIndividual(id)); }
        catch (error) {
          if (knownRejection(error)) throw error;
          uncertain.add(id); throw new BookingError('UNCERTAIN');
        }
      } finally { pending.delete(id); }
    },
    async prepareCancha(id: number, code: TariffCode, quote: string): Promise<CanchaReview> {
      if (pending.has(id)) throw new BookingError('BUSY');
      if (uncertain.has(id) || cancellationUncertain.has(id)) throw new BookingError('UNCERTAIN');
      pending.add(id); reviews.delete(id);
      try {
        const snapshot = await load(id);
        guard(snapshot);
        if (snapshot.registration) throw new BookingError('EXISTING', snapshot);
        if (bookingQuote(snapshot.event) !== quote) throw new BookingError('CHANGED', snapshot);
        if (snapshot.event.type !== 'CANCHA_ABIERTA' || !snapshot.cancha?.configured || !snapshot.cancha.enabled ||
            !isTariffCode(code) || !snapshot.cancha.tariffs.some(price => price.tariffCode === code)) throw new BookingError('CANCHA_UNAVAILABLE', snapshot);
        checkAccount();
        const review = parseCanchaReview(await transport.reviewCancha(id, code), code);
        checkAccount();
        if (reviewExpiresAt(review) <= Date.now()) throw new BookingError('CHANGED', snapshot);
        // Храним независимую копию, чтобы экран не мог изменить принятые условия.
        reviews.set(id, { review: { ...review, price: { ...review.price } }, eventQuote: quote });
        return review;
      } finally { pending.delete(id); }
    },
    async confirmCancha(id: number, review: CanchaReview): Promise<BookingReceipt> {
      if (pending.has(id)) throw new BookingError('BUSY');
      if (uncertain.has(id) || cancellationUncertain.has(id)) throw new BookingError('UNCERTAIN');
      const stored = reviews.get(id);
      reviews.delete(id); // Одно подтверждение на один просмотр, даже если сервер отклонил его.
      if (!stored || JSON.stringify(stored.review) !== JSON.stringify(review) || reviewExpiresAt(stored.review) <= Date.now()) throw new BookingError('CHANGED');
      pending.add(id);
      try {
        const snapshot = await load(id);
        const receipt = existing(snapshot);
        if (receipt) return receipt;
        guard(snapshot);
        const current = snapshot.cancha?.tariffs.find(price => price.tariffCode === stored.review.price.tariffCode);
        if (snapshot.event.type !== 'CANCHA_ABIERTA' || !snapshot.cancha?.configured || !snapshot.cancha.enabled || !current ||
            bookingQuote(snapshot.event) !== stored.eventQuote || JSON.stringify(current) !== JSON.stringify(stored.review.price) ||
            reviewExpiresAt(stored.review) <= Date.now()) throw new BookingError('CHANGED', snapshot);
        checkAccount();
        let raw: unknown;
        try { raw = await transport.confirmCancha(id, stored.review.token); }
        catch (error) { if (knownRejection(error)) throw error; uncertain.add(id); throw new BookingError('UNCERTAIN'); }
        try {
          const result = parseBookingReceipt(raw);
          const registrationPrice = parseSavedCanchaPrice((raw as Record<string, unknown>).registrationPrice);
          if (registrationPrice.eventId !== id || JSON.stringify(registrationPrice.price) !== JSON.stringify(stored.review.price) || result.status !== stored.review.status) throw new BookingError('UNCERTAIN');
          return { ...result, registrationPrice };
        } catch {
          // Некорректный успешный ответ не является доказательством отказа.
          uncertain.add(id); throw new BookingError('UNCERTAIN');
        }
      } finally { pending.delete(id); }
    },
    async cancel(id: number, quote: string): Promise<void> {
      if (pending.has(id)) throw new BookingError('BUSY');
      if (uncertain.has(id) || cancellationUncertain.has(id)) throw new BookingError('UNCERTAIN');
      pending.add(id);
      try {
        const snapshot = await loadCancellation(id);
        if (!isIndividualEvent(snapshot.event)) throw new BookingError('NOT_INDIVIDUAL', snapshot);
        if (!snapshot.registration || !['CONFIRMED', 'WAITLIST'].includes(snapshot.registration.status ?? '')) throw new BookingError('NO_REGISTRATION', snapshot);
        if (Date.now() >= Date.parse(cancellationDeadline(snapshot.event))) throw new BookingError('DEADLINE_PASSED', snapshot);
        if (snapshot.cancellationVersion === undefined || snapshot.cancellationRegistrationId === undefined) throw new BookingError('CANCEL_VERSION_UNAVAILABLE', snapshot);
        if (cancellationQuote(snapshot) !== quote) throw new BookingError('CHANGED', snapshot);
        checkAccount();
        try { parseCancellationReceipt(await transport.cancelIndividual(id, snapshot.cancellationVersion)); }
        catch (error) {
          if (knownRejection(error)) throw error;
          cancellationUncertain.add(id); throw new BookingError('UNCERTAIN');
        }
      } finally { pending.delete(id); }
    },
  };
}

