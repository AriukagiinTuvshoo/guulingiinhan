export type MemoryFile = { type: string; size: number; name?: string };

const ALLOWED_IMAGE_EXT = /\.(jpe?g|jpe|jfif|png|webp|heic|heif|gif|bmp|avif|tiff?)$/i;
const RAW_FILE_LIMIT = 25 * 1024 * 1024;

export function memoryDraftError(title: string, visibility: string, files: MemoryFile[]): string | null {
  if (!title.trim()) return 'Дурсамжийн гарчгийг бөглөнө үү.';
  if (!['private', 'family', 'public'].includes(visibility)) return 'Харагдах хүрээг сонгоно уу.';
  if (files.length > 20) return 'Нэг удаад 20 хүртэл зураг сонгоно уу.';
  if (files.some((file) => !file.type.startsWith('image/') && !(file.name && ALLOWED_IMAGE_EXT.test(file.name)))) {
    return 'Зургийн файл сонгоно уу.';
  }
  if (files.some((file) => file.size > RAW_FILE_LIMIT)) return 'Нэг зураг 25 МБ-аас ихгүй байх ёстой.';
  return null;
}
