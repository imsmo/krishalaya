// test/helpers/tamper.ts · PC-56 FOLLOW-1e (the notify1c C2 flake) — tamper a base64url string so its DECODED BYTES always change.
//
// The old tamper replaced the LAST character of an HMAC-SHA256 MAC (43 base64url characters, 256 bits in 258): that character carries
// 4 bits of the MAC and 2 bits the decoder discards. When it was B, C or D, swapping it for A only touched the discarded bits, so the
// "tampered" token still verified (about 3 runs in 64). Every character EXCEPT the last is fully significant, so this flips the middle one
// to a different character of the same alphabet: the decoded bytes differ every time.
const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

export function tamperBase64url(s: string): string {
  if (s.length < 3) throw new Error('tamperBase64url: too short to tamper a fully significant character');
  const i = Math.floor(s.length / 2);
  const at = ALPHABET.indexOf(s[i]);
  if (at < 0) throw new Error('tamperBase64url: not base64url');
  return s.slice(0, i) + ALPHABET[(at + 1) % ALPHABET.length] + s.slice(i + 1);
}
