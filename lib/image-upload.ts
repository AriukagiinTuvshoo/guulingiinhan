/** Prepare mobile camera/library files for the existing private image API. */
export const IMAGE_ACCEPT = 'image/*,.jpg,.jpeg,.jpe,.jfif,.png,.webp,.heic,.heif,.gif,.bmp,.avif,.tif,.tiff';
export const PHOTO_CHANGED_EVENT = 'guulingiinhan:photo-changed';
export type PhotoChange = { endpoint: string; hasPhoto: boolean; url: string | null };
const TARGET_LIMIT = 10 * 1024 * 1024;
const RAW_LIMIT = 25 * 1024 * 1024;
const MAX_DIMENSION = 2400;
const CONVERT_MESSAGE = 'Энэ зургийг browser хөрвүүлж чадсангүй. JPG, PNG эсвэл WebP хэлбэрээр сонгоно уу.';

export function announcePhotoChange(detail: PhotoChange) {
  window.dispatchEvent(new CustomEvent<PhotoChange>(PHOTO_CHANGED_EVENT, { detail }));
}

export function detectedImageType(
  bytes: Uint8Array,
): 'image/jpeg' | 'image/png' | 'image/webp' | 'image/heic' | 'image/gif' | 'image/bmp' | 'image/avif' | 'image/tiff' | null {
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if ([137, 80, 78, 71, 13, 10, 26, 10].every((byte, i) => bytes[i] === byte)) return 'image/png';
  const text = (start: number, end: number) => String.fromCharCode(...bytes.slice(start, end));
  if (text(0, 4) === 'RIFF' && text(8, 12) === 'WEBP') return 'image/webp';
  if (text(0, 6) === 'GIF87a' || text(0, 6) === 'GIF89a') return 'image/gif';
  if (bytes[0] === 0x42 && bytes[1] === 0x4d) return 'image/bmp';
  if (
    (bytes[0] === 0x49 && bytes[1] === 0x49 && bytes[2] === 0x2a && bytes[3] === 0x00) ||
    (bytes[0] === 0x4d && bytes[1] === 0x4d && bytes[2] === 0x00 && bytes[3] === 0x2a)
  ) {
    return 'image/tiff';
  }
  if (text(4, 8) === 'ftyp') {
    const brand = text(8, 32);
    if (/avif|avis/.test(brand)) return 'image/avif';
    if (/heic|heix|hevc|hevx|mif1|msf1/.test(brand)) return 'image/heic';
  }
  return null;
}

function imageName(original: string, type: string) {
  const stem = original.replace(/\.[^.]*$/, '').trim() || 'photo';
  return `${stem}.${type === 'image/png' ? 'png' : type === 'image/webp' ? 'webp' : 'jpg'}`;
}

async function decodeToCanvas(file: File, maxDimension = MAX_DIMENSION): Promise<HTMLCanvasElement> {
  if (typeof document === 'undefined') throw new Error(CONVERT_MESSAGE);
  let width = 0;
  let height = 0;
  let draw: (ctx: CanvasRenderingContext2D, w: number, h: number) => void;
  let cleanup: () => void = () => undefined;

  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(file);
      width = bitmap.width;
      height = bitmap.height;
      draw = (ctx, w, h) => ctx.drawImage(bitmap, 0, 0, w, h);
      cleanup = () => bitmap.close();
    } catch {
      // Fallback to HTMLImageElement below.
    }
  }

  if (!width || !height) {
    const objectUrl = URL.createObjectURL(file);
    try {
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error(CONVERT_MESSAGE));
        el.src = objectUrl;
      });
      width = img.naturalWidth || img.width;
      height = img.naturalHeight || img.height;
      draw = (ctx, w, h) => ctx.drawImage(img, 0, 0, w, h);
      cleanup = () => URL.revokeObjectURL(objectUrl);
    } catch {
      URL.revokeObjectURL(objectUrl);
      throw new Error(CONVERT_MESSAGE);
    }
  }

  try {
    if (!width || !height || width * height > 40_000_000) throw new Error(CONVERT_MESSAGE);
    const scale = Math.max(width, height) > maxDimension ? maxDimension / Math.max(width, height) : 1;
    const targetW = Math.max(1, Math.round(width * scale));
    const targetH = Math.max(1, Math.round(height * scale));
    const canvas = document.createElement('canvas');
    canvas.width = targetW;
    canvas.height = targetH;
    const context = canvas.getContext('2d');
    if (!context) throw new Error(CONVERT_MESSAGE);
    context.fillStyle = '#ffffff';
    context.fillRect(0, 0, targetW, targetH);
    draw!(context, targetW, targetH);
    return canvas;
  } finally {
    cleanup();
  }
}

async function convertToJpeg(file: File, maxDimension = MAX_DIMENSION, quality = 0.9): Promise<Blob> {
  const canvas = await decodeToCanvas(file, maxDimension);
  let blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality));
  if (!blob || blob.type !== 'image/jpeg') throw new Error(CONVERT_MESSAGE);
  if (blob.size > TARGET_LIMIT) {
    blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.78));
    if (!blob || blob.type !== 'image/jpeg') throw new Error(CONVERT_MESSAGE);
  }
  return blob;
}

export async function preparePortraitUpload(file: File): Promise<File> {
  if (!file.size) throw new Error('Хоосон файл байна. Өөр зураг сонгоно уу.');
  if (file.size > RAW_LIMIT) throw new Error('Зургийн файл 25 МБ-аас хэтрэхгүй байна.');
  const type = detectedImageType(new Uint8Array(await file.slice(0, 32).arrayBuffer()));
  if (!type && !file.type.startsWith('image/')) {
    throw new Error('Зургийн файл сонгоно уу (JPG, PNG, WebP, HEIC, GIF, BMP, TIFF, AVIF).');
  }
  if ((type === 'image/jpeg' || type === 'image/png' || type === 'image/webp') && file.size <= 350 * 1024) {
    return new File([file], imageName(file.name, type), { type, lastModified: file.lastModified });
  }
  try {
    const blob = await convertToJpeg(file, 1024, 0.86);
    return new File([blob], imageName(file.name, 'image/jpeg'), { type: 'image/jpeg', lastModified: file.lastModified });
  } catch {
    return prepareImageUpload(file);
  }
}

export async function prepareImageUpload(file: File): Promise<File> {
  if (!file.size) throw new Error('Хоосон файл байна. Өөр зураг сонгоно уу.');
  if (file.size > RAW_LIMIT) throw new Error('Зургийн файл 25 МБ-аас хэтрэхгүй байна.');
  // Actual bytes are authoritative: iOS may omit MIME or use image/jpg, and
  // exported JPEGs can retain a HEIC or JFIF filename. Backend still validates/strips EXIF.
  const type = detectedImageType(new Uint8Array(await file.slice(0, 32).arrayBuffer()));
  if (!type && !file.type.startsWith('image/')) {
    throw new Error('Зургийн файл сонгоно уу (JPG, PNG, WebP, HEIC, GIF, BMP, TIFF, AVIF).');
  }
  if ((type === 'image/jpeg' || type === 'image/png' || type === 'image/webp') && file.size <= TARGET_LIMIT) {
    return new File([file], imageName(file.name, type), { type, lastModified: file.lastModified });
  }
  const blob = await convertToJpeg(file);
  if (blob.size > TARGET_LIMIT) {
    throw new Error('Хөрвүүлсэн зураг 10 МБ-аас хэтэрлээ. Жижиг хэмжээтэй зураг сонгоно уу.');
  }
  return new File([blob], imageName(file.name, 'image/jpeg'), { type: 'image/jpeg', lastModified: file.lastModified });
}
