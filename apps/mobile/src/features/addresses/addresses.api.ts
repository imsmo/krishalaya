// apps/mobile/src/features/addresses/addresses.api.ts · the buyer's delivery address book (P-09). Thin data layer
// (guide §3) over the SDK addresses resource. Reads degrade-never-die ([] on failure). Create throws so the form
// can show validation errors. Contact name/phone are PII held server-side; we only show them back to the owner.
import type { Address } from '@krishalaya/sdk-js/mobile';
import { apiClient } from '../../core/api/client';

export async function listAddresses(): Promise<Address[]> {
  try { return await apiClient().addresses.list(); } catch { return []; }
}

/** PC-56 STORE-4a · B6 (Rule Zero): the API no longer defaults an address's country to 'IN' (migration 0214) — the create sends the PERSON's
 *  own country from their profile (`users.me().countryCode`, from the data, never a literal). A profile that names no country refuses the
 *  create (the form shows its save failure) rather than guessing one. */
export async function createAddress(input: { line1: string; line2?: string; village?: string; pincode?: string; contactName?: string; contactPhone?: string; isDefault?: boolean }): Promise<Address> {
  const me = await apiClient().users.me();
  const countryCode = typeof me?.countryCode === 'string' && /^[A-Za-z]{2}$/.test(me.countryCode) ? me.countryCode.toUpperCase() : null;
  if (!countryCode) throw new Error('ADDRESS_COUNTRY_UNKNOWN');
  return apiClient().addresses.create({ ...input, countryCode });
}

export function updateAddress(id: string, patch: Partial<{ line1: string; line2: string; village: string; pincode: string; contactName: string; contactPhone: string; isDefault: boolean }>): Promise<Address> {
  return apiClient().addresses.update(id, patch); // throws so the edit form shows the outcome
}

/** Make an address the delivery default (screen 134 "Make primary"). The server flips the previous default off. */
export function setPrimaryAddress(id: string): Promise<Address> {
  return apiClient().addresses.update(id, { isDefault: true });
}

export function deleteAddress(id: string): Promise<{ ok: boolean }> {
  return apiClient().addresses.remove(id);
}
