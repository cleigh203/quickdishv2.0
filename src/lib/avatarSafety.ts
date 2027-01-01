export const MAX_AVATAR_BYTES = 5 * 1024 * 1024;
export const AVATAR_ACCEPT = 'image/jpeg,image/png,image/webp';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function avatarObjectPath(owner: string, nonce = crypto.randomUUID()): string {
  if (!UUID.test(owner) || !UUID.test(nonce)) throw new Error('Invalid avatar owner or object id');
  return owner.toLowerCase() + '/' + nonce.toLowerCase() + '.jpg';
}
export async function validateAvatarSource(file: Blob) {
  if (!file.size || file.size > MAX_AVATAR_BYTES) throw new Error('Choose an image up to 5 MB.');
  const b = new Uint8Array(await file.slice(0, 12).arrayBuffer());
  const matches = (offset: number, signature: number[]) => signature.every((value, i) => b[offset + i] === value);
  const mime = matches(0, [255,216,255]) ? 'image/jpeg' : matches(0, [137,80,78,71,13,10,26,10]) ? 'image/png' : matches(0,[82,73,70,70]) && matches(8,[87,69,66,80]) ? 'image/webp' : null;
  if (!mime || (file.type && file.type !== mime)) throw new Error('Choose a valid JPEG, PNG or WebP image.');
  return mime;
}
// Decode and re-encode the image; never upload original metadata, filename, or appended payload.
export async function sanitizeAvatar(file: Blob): Promise<Blob> {
  await validateAvatarSource(file);
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    const width = image.naturalWidth, height = image.naturalHeight;
    if (!width || !height || width * height > 24_000_000) throw new Error('Choose a smaller image.');
    const factor = Math.min(1, 768 / Math.max(width, height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(width * factor)); canvas.height = Math.max(1, Math.round(height * factor));
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Image processing unavailable.');
    context.fillStyle = '#ffffff'; context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    const result = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.85));
    if (!result || result.type !== 'image/jpeg' || !result.size || result.size > MAX_AVATAR_BYTES) throw new Error('Could not prepare image.');
    return result;
  } finally { URL.revokeObjectURL(url); }
}
