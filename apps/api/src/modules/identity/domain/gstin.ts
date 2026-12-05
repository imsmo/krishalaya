// modules/identity/domain/gstin.ts · PC-56 KYC-1b (E-1, survey F-19) · THE GSTIN CHECK DIGIT, VALIDATED LOCALLY BEFORE ANY VENDOR CALL.
//
// A GSTIN is 15 characters: 2-digit state code · the holder's 10-character PAN · entity number (1-9, A-Z) · 'Z' (default) · a CHECK
// CHARACTER. The check character is the GSTN's published mod-36 scheme (a Luhn variant over the alphabet 0-9A-Z):
//   for each of the first 14 characters, value v ∈ [0,35]; factor alternates 1, 2, 1, 2 … from the left;
//   p = v × factor; sum += ⌊p / 36⌋ + (p mod 36);  check = (36 − sum mod 36) mod 36, written back in the same alphabet.
// A GSTIN whose check character is wrong is refused by name (GSTIN_CHECKSUM_INVALID) before anything is counted or sent.

const ALPHABET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';

/** The shape the GSTN issues (state code, PAN, entity number, Z, check character). Upper-case only. */
export const GSTIN_SHAPE = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;

/** The check character for the first 14 characters of a GSTIN; null if any character is outside 0-9A-Z or the length is wrong. */
export function gstinCheckChar(first14: string): string | null {
  if (first14.length !== 14) return null;
  let sum = 0;
  for (let i = 0; i < 14; i++) {
    const v = ALPHABET.indexOf(first14[i]);
    if (v < 0) return null;
    const p = v * (i % 2 === 0 ? 1 : 2);
    sum += Math.floor(p / 36) + (p % 36);
  }
  return ALPHABET[(36 - (sum % 36)) % 36];
}

/** Normalise what a person typed (spaces dropped, upper-cased) — never logged. */
export function normaliseGstin(raw: string): string { return raw.replace(/\s+/g, '').toUpperCase(); }

/** A GSTIN in the issued shape AND with a correct check character. */
export function isValidGstin(raw: string): boolean {
  const g = normaliseGstin(raw);
  if (!GSTIN_SHAPE.test(g)) return false;
  return gstinCheckChar(g.slice(0, 14)) === g[14];
}

/** The display mask of a GSTIN — state code + last 4 visible, the embedded PAN hidden (a proprietor's GSTIN carries their PAN). */
export function maskGstin(raw: string): string {
  const g = normaliseGstin(raw);
  return `${g.slice(0, 2)}XXXXXXXXX${g.slice(-4)}`;
}
