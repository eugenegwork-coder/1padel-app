// LFPT-1947: доверяем только опубликованной серверной цене и сохранённому снимку.
import { AuthError } from './auth.ts';
import type { Language } from './schedule.ts';

export type TariffCode = 'THREE_HOURS' | 'FIVE_HOURS';
export type CanchaPrice = {
  tariffCode: TariffCode | 'STANDARD'; durationMinutes: number; standardAmount: number; currency: string;
  discountPercentage: number; discountAmount: number; finalAmount: number; configurationRevision: number;
  earlyBooking: boolean; offerDeadline: string | null;
};
export type SavedCanchaPrice = { eventId: number; registrationId: number; version: number; price: CanchaPrice; preliminary: boolean };
export type CanchaView = { configured: boolean; enabled: boolean; familyHint: boolean; tariffs: CanchaPrice[]; registrationPrices: SavedCanchaPrice[] };
export type CanchaReview = { token: string; expiresAt: string; price: CanchaPrice; status: 'CONFIRMED' | 'WAITLIST' };

function invalid(): never { throw new AuthError('CANCHA_UNAVAILABLE'); }
function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return invalid();
  return value as Record<string, unknown>;
}
function integer(value: unknown, min = 0): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min) return invalid();
  return value;
}
function amount(value: unknown, max = 99999999.99): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > max) return invalid();
  return value;
}
function boolean(value: unknown): boolean { if (typeof value !== 'boolean') return invalid(); return value; }
function instant(value: unknown): string {
  if (typeof value !== 'string' || !Number.isFinite(Date.parse(value)) || !/(?:Z|[+-]\d\d:\d\d)$/.test(value)) return invalid();
  return value;
}
export function isTariffCode(value: unknown): value is TariffCode { return value === 'THREE_HOURS' || value === 'FIVE_HOURS'; }
export function parseCanchaPrice(value: unknown): CanchaPrice {
  const row = record(value);
  const tariffCode = row.tariffCode;
  if (!isTariffCode(tariffCode) && tariffCode !== 'STANDARD') return invalid();
  const durationMinutes = integer(row.durationMinutes);
  if (tariffCode === 'THREE_HOURS' && durationMinutes !== 180 || tariffCode === 'FIVE_HOURS' && durationMinutes !== 300) return invalid();
  if (typeof row.currency !== 'string' || !/^[A-Z]{3}$/.test(row.currency)) return invalid();
  const standardAmount = amount(row.standardAmount), discountAmount = amount(row.discountAmount), finalAmount = amount(row.finalAmount);
  const discountPercentage = amount(row.discountPercentage, 100), configurationRevision = integer(row.configurationRevision);
  const earlyBooking = boolean(row.earlyBooking), offerDeadline = row.offerDeadline === null ? null : instant(row.offerDeadline);
  // Проверка согласованности контракта, не вычисление цены для пользователя.
  if (Math.abs(standardAmount - discountAmount - finalAmount) > 0.005 ||
      (!earlyBooking && (discountAmount !== 0 || discountPercentage !== 0)) ||
      (earlyBooking && (!offerDeadline || configurationRevision === 0)) ||
      (tariffCode === 'STANDARD' ? configurationRevision !== 0 : configurationRevision < 1)) return invalid();
  return { tariffCode, durationMinutes, standardAmount, currency: row.currency, discountPercentage, discountAmount, finalAmount, configurationRevision, earlyBooking, offerDeadline };
}
export function parseSavedCanchaPrice(value: unknown): SavedCanchaPrice {
  const row = record(value);
  return { eventId: integer(row.eventId, 1), registrationId: integer(row.registrationId, 1), version: integer(row.version), price: parseCanchaPrice(row.price), preliminary: boolean(row.preliminary) };
}
export function parseOwnCanchaPrices(value: unknown): SavedCanchaPrice[] {
  if (!Array.isArray(value)) return invalid();
  const prices = value.map(parseSavedCanchaPrice);
  if (new Set(prices.map(row => row.eventId)).size !== prices.length) return invalid();
  return prices;
}
export function parseCanchaView(value: unknown, eventId: number): CanchaView {
  const row = record(value);
  const configured = boolean(row.configured), enabled = boolean(row.enabled), familyHint = boolean(row.familyHint);
  if (!Array.isArray(row.tariffs)) return invalid();
  const tariffs = row.tariffs.map(parseCanchaPrice), registrationPrices = parseOwnCanchaPrices(row.registrationPrices);
  if (tariffs.some(price => !isTariffCode(price.tariffCode)) || new Set(tariffs.map(price => price.tariffCode)).size !== tariffs.length ||
      registrationPrices.some(price => price.eventId !== eventId) || (enabled && (!configured || !tariffs.length)) ||
      (!configured && tariffs.length !== 0)) return invalid();
  return { configured, enabled, familyHint, tariffs, registrationPrices };
}
export function parseCanchaReview(value: unknown, code: TariffCode): CanchaReview {
  const row = record(value), price = parseCanchaPrice(row.price);
  if (typeof row.token !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(row.token) ||
      price.tariffCode !== code || (row.status !== 'CONFIRMED' && row.status !== 'WAITLIST')) return invalid();
  return { token: row.token, expiresAt: instant(row.expiresAt), price, status: row.status };
}
export function reviewExpiresAt(review: CanchaReview) {
  return Math.min(Date.parse(review.expiresAt), review.price.earlyBooking && review.price.offerDeadline ? Date.parse(review.price.offerDeadline) : Infinity);
}
export function formatCanchaAmount(amount: number, currency: string, language: Language) {
  return new Intl.NumberFormat(language, { style: 'currency', currency, currencyDisplay: 'code', minimumFractionDigits: 0, maximumFractionDigits: 2 }).format(amount);
}
export function priceText(price: CanchaPrice, language: Language) { return formatCanchaAmount(price.finalAmount, price.currency, language); }
