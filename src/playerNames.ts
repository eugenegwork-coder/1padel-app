// LFPT-2093/2094: match the server's Latin name policy, not a transliteration.
import type { PartnerPayload, PlayerRequestError } from './auth.ts';
export function latinName(value: string): boolean {
  if (!value.trim()) return true;
  let letter = false, base = false;
  for (const char of value.normalize('NFC')) {
    if (/\p{L}/u.test(char) && /\p{Script=Latin}/u.test(char)) { letter = true; base = true; }
    else if (base && /\p{Mn}/u.test(char) && /\p{Script=Inherited}/u.test(char)) continue;
    else if (" .'’-".includes(char)) base = false;
    else return false;
  }
  return letter;
}
export const playerNameCopy = {
  ru: 'Введите имя и фамилию латиницей. Диакритика, пробелы, дефисы, точки и апострофы допустимы.',
  es: 'Escribí el nombre y apellido con letras latinas. Se permiten tildes, espacios, guiones, puntos y apóstrofos.',
  en: 'Use Latin letters for first and last names. Accents, spaces, hyphens, periods and apostrophes are allowed.',
};
export function invalidPartnerNames(partner: PartnerPayload, enabled: boolean): boolean {
  return enabled && !partner.isExistingUser && (!latinName(partner.nombre) || !latinName(partner.apellido));
}
export function hasLatinFieldError(error: PlayerRequestError, field?: 'nombre' | 'apellido'): boolean {
  return error.fieldErrors.some(item => item.code === 'NAME_LATIN' && (field ? item.field === field : ['nombre','apellido'].includes(item.field)));
}
export async function loadNamePolicy(origin: string, fetcher: typeof fetch = fetch): Promise<boolean> {
  try {
    const response = await fetcher(origin + '/api/public/player-name-policy', { cache: 'no-store', credentials: 'omit', redirect: 'manual' });
    return response.ok && (await response.json()).latinNamesEnabled === true;
  } catch { return false; }
}
