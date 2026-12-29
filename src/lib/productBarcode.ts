/** Product codes are strings to preserve leading zeroes. Reject arbitrary QR payloads. */
export function isProductBarcode(value: unknown): value is string {
  return typeof value === 'string' && value.length >= 6 && value.length <= 14 && !/\D/.test(value);
}
