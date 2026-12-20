// Utility to extract Files and their relative paths from DataTransferItemList (Drag & Drop folders)
export interface ExtractedFile {
  file: File;
  relativePath: string;
}

export interface DataTransferSnapshot {
  entries: { entry: FileSystemEntry; fallbackFile: File | null }[];
  directFiles: File[];
  rawFiles: File[];
  hasAnyFiles: boolean;
}

const IMAGE_EXTENSIONS = /\.(jpe?g|jfif|png|webp|avif|gif|bmp|svg|tiff?|heic|heif|hif)$/i;

export function isImageFile(file: File): boolean {
  if (file.type.startsWith('image/')) return true;
  if (
    file.type === 'image/heic' ||
    file.type === 'image/heif' ||
    file.type === 'image/heic-sequence' ||
    file.type === 'image/heif-sequence'
  ) {
    return true;
  }
  return IMAGE_EXTENSIONS.test(file.name);
}

function bytesToAscii(bytes: Uint8Array, start: number, end: number): string {
  let out = '';
  const limit = Math.min(end, bytes.length);
  for (let i = start; i < limit; i++) {
    out += String.fromCharCode(bytes[i]);
  }
  return out;
}

export async function isImageFileOrMagic(file: File): Promise<boolean> {
  if (isImageFile(file) && (file.size > 0 || file.type.startsWith('image/'))) {
    return true;
  }
  if (file.size === 0) return false;

  try {
    const buffer = await file.slice(0, 256).arrayBuffer();
    const b = new Uint8Array(buffer);
    if (b.length < 3) return false;

    // JPEG (FF D8 FF)
    if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return true;
    // PNG (89 50 4E 47)
    if (b.length >= 4 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return true;
    // WebP (RIFF....WEBP)
    if (
      b.length >= 12 &&
      bytesToAscii(b, 0, 4) === 'RIFF' &&
      bytesToAscii(b, 8, 12) === 'WEBP'
    ) {
      return true;
    }
    // GIF (GIF8)
    if (b.length >= 4 && bytesToAscii(b, 0, 4) === 'GIF8') return true;
    // BMP (BM)
    if (b[0] === 0x42 && b[1] === 0x4d) return true;
    // TIFF (II*\0 or MM\0*)
    if (
      b.length >= 4 &&
      ((b[0] === 0x49 && b[1] === 0x49 && b[2] === 0x2a && b[3] === 0x00) ||
        (b[0] === 0x4d && b[1] === 0x4d && b[2] === 0x00 && b[3] === 0x2a))
    ) {
      return true;
    }
    // HEIF / HEIC / AVIF (ftyp box)
    if (b.length >= 12 && bytesToAscii(b, 4, 8) === 'ftyp') {
      const majorBrand = bytesToAscii(b, 8, 12).replace(/\0/g, '').trim();
      const compatBrands = bytesToAscii(b, 8, Math.min(b.length, 64));
      if (
        ['heic', 'heix', 'hevc', 'hevx', 'heim', 'heis', 'mif1', 'msf1', 'avif', 'avis', 'MiHE', 'MiHB'].includes(
          majorBrand
        ) ||
        /heic|heix|hevc|mif1|msf1|avif/i.test(compatBrands)
      ) {
        return true;
      }
    }
    // SVG (UTF-8 prefix starting with <svg or <?xml ... <svg)
    const prefix = new TextDecoder('utf-8', { fatal: false }).decode(b).trimStart().toLowerCase();
    if (prefix.startsWith('<svg') || (prefix.startsWith('<?xml') && prefix.includes('<svg'))) {
      return true;
    }
  } catch {
    // ignore read errors on unreadable/virtual items
  }

  return false;
}

export function isHeicFile(file: File): boolean {
  return (
    file.type === 'image/heic' ||
    file.type === 'image/heif' ||
    file.type === 'image/heic-sequence' ||
    file.type === 'image/heif-sequence' ||
    /\.(heic|heif|hif)$/i.test(file.name)
  );
}

/**
 * MUST be called synchronously inside the `drop` event handler before any `await`,
 * because browsers clear `DataTransfer.items` and `DataTransfer.files` once the
 * event dispatch turn yields (HTML5 Drag & Drop protected mode).
 */
export function snapshotDataTransfer(dataTransfer: DataTransfer): DataTransferSnapshot {
  const entries: { entry: FileSystemEntry; fallbackFile: File | null }[] = [];
  const directFiles: File[] = [];

  if (dataTransfer.items) {
    for (let i = 0; i < dataTransfer.items.length; i++) {
      const item = dataTransfer.items[i];
      if (item.kind !== 'file') continue;

      let entry: FileSystemEntry | null = null;
      let fallbackFile: File | null = null;

      try {
        entry = item.webkitGetAsEntry ? item.webkitGetAsEntry() : null;
      } catch {
        entry = null;
      }

      try {
        fallbackFile = item.getAsFile ? item.getAsFile() : null;
      } catch {
        fallbackFile = null;
      }

      if (entry) {
        entries.push({ entry, fallbackFile: entry.isFile ? fallbackFile : null });
      } else if (fallbackFile) {
        directFiles.push(fallbackFile);
      }
    }
  }

  const rawFiles = dataTransfer.files ? Array.from(dataTransfer.files) : [];
  const hasAnyFiles = entries.length > 0 || directFiles.length > 0 || rawFiles.length > 0;

  return { entries, directFiles, rawFiles, hasAnyFiles };
}

async function traverseEntry(
  entry: FileSystemEntry,
  fallbackFile: File | null,
  pathPrefix: string,
  results: ExtractedFile[],
  onProgress?: (foundCount: number, currentName: string) => void
): Promise<void> {
  if (entry.isFile) {
    const fileEntry = entry as FileSystemFileEntry;
    let file: File | null = null;

    try {
      file = await new Promise<File>((resolve, reject) => {
        fileEntry.file(resolve, reject);
      });
    } catch {
      file = fallbackFile;
    }

    if ((!file || file.size === 0) && fallbackFile && fallbackFile.size > 0) {
      file = fallbackFile;
    }

    if (file && (await isImageFileOrMagic(file))) {
      const rel = pathPrefix ? `${pathPrefix}/${file.name}` : file.name;
      results.push({ file, relativePath: rel });
      onProgress?.(results.length, rel);
    }
  } else if (entry.isDirectory) {
    const dirEntry = entry as FileSystemDirectoryEntry;
    const reader = dirEntry.createReader();
    const children: FileSystemEntry[] = [];

    try {
      let batch: FileSystemEntry[] = [];
      do {
        batch = await new Promise<FileSystemEntry[]>((resolve, reject) => {
          reader.readEntries(resolve, reject);
        });
        children.push(...batch);
      } while (batch.length > 0);
    } catch {
      // Keep any entries read before the error; skip only the unreadable portion
    }

    const nextPrefix = pathPrefix ? `${pathPrefix}/${dirEntry.name}` : dirEntry.name;
    for (const child of children) {
      await traverseEntry(child, null, nextPrefix, results, onProgress);
    }
  }
}

export async function extractFilesFromSnapshot(
  snapshot: DataTransferSnapshot,
  onProgress?: (foundCount: number, currentName: string) => void
): Promise<ExtractedFile[]> {
  const results: ExtractedFile[] = [];

  for (const f of snapshot.directFiles) {
    if (await isImageFileOrMagic(f)) {
      results.push({ file: f, relativePath: f.name });
      onProgress?.(results.length, f.name);
    }
  }

  for (const { entry, fallbackFile } of snapshot.entries) {
    await traverseEntry(entry, fallbackFile, '', results, onProgress);
  }

  // Fallback pass using synchronously captured dataTransfer.files if entry traversal yielded nothing
  if (results.length === 0 && snapshot.rawFiles.length > 0) {
    for (const f of snapshot.rawFiles) {
      if (await isImageFileOrMagic(f)) {
        results.push({ file: f, relativePath: f.name });
        onProgress?.(results.length, f.name);
      }
    }
  }

  return results;
}

export async function extractFilesFromDataTransfer(
  items: DataTransferItemList,
  onProgress?: (foundCount: number, currentName: string) => void
): Promise<ExtractedFile[]> {
  const entries: { entry: FileSystemEntry; fallbackFile: File | null }[] = [];
  const directFiles: File[] = [];

  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    if (item.kind !== 'file') continue;
    let entry: FileSystemEntry | null = null;
    let fallbackFile: File | null = null;
    try {
      entry = item.webkitGetAsEntry ? item.webkitGetAsEntry() : null;
    } catch {
      entry = null;
    }
    try {
      fallbackFile = item.getAsFile ? item.getAsFile() : null;
    } catch {
      fallbackFile = null;
    }
    if (entry) {
      entries.push({ entry, fallbackFile: entry.isFile ? fallbackFile : null });
    } else if (fallbackFile) {
      directFiles.push(fallbackFile);
    }
  }

  return extractFilesFromSnapshot(
    { entries, directFiles, rawFiles: [], hasAnyFiles: entries.length > 0 || directFiles.length > 0 },
    onProgress
  );
}

export function formatBytes(bytes: number): string {
  if (bytes === 0) return '0 B';
  const k = 1024;
  const sizes = ['B', 'Ko', 'Mo', 'Go'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return `${parseFloat((bytes / Math.pow(k, i)).toFixed(1))} ${sizes[i]}`;
}
