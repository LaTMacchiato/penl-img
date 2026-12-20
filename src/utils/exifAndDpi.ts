/**
 * Binary utilities for JPEG EXIF preservation and 72 DPI (ppp) enforcement on JPEG & PNG blobs.
 * Runs 100% locally in the browser using ArrayBuffer / DataView.
 */

// Extract APP1 (EXIF, 0xFFE1) segments from an original JPEG File
export async function extractJpegExifSegments(file: File): Promise<Uint8Array[]> {
  if (file.type !== 'image/jpeg' && !/\.(jpe?g)$/i.test(file.name)) {
    return [];
  }
  try {
    const buffer = await file.arrayBuffer();
    const view = new DataView(buffer);
    if (view.byteLength < 4 || view.getUint16(0, false) !== 0xffd8) {
      return [];
    }

    const segments: Uint8Array[] = [];
    let offset = 2;

    while (offset + 4 <= view.byteLength) {
      const marker = view.getUint16(offset, false);
      // Stop at Start Of Scan (SOS 0xFFDA) or End Of Image (EOI 0xFFD9)
      if (marker === 0xffda || marker === 0xffd9) break;
      // Standalone markers without length
      if ((marker & 0xff00) !== 0xff00) break;

      const segLength = view.getUint16(offset + 2, false);
      if (segLength < 2 || offset + 2 + segLength > view.byteLength) break;

      // Check for APP1 (0xFFE1) with "Exif\0\0" header
      if (marker === 0xffe1 && segLength >= 8) {
        const isExif =
          view.getUint8(offset + 4) === 0x45 && // 'E'
          view.getUint8(offset + 5) === 0x78 && // 'x'
          view.getUint8(offset + 6) === 0x69 && // 'i'
          view.getUint8(offset + 7) === 0x66 && // 'f'
          view.getUint8(offset + 8) === 0x00 &&
          view.getUint8(offset + 9) === 0x00;

        if (isExif) {
          segments.push(new Uint8Array(buffer.slice(offset, offset + 2 + segLength)));
        }
      }

      offset += 2 + segLength;
    }
    return segments;
  } catch {
    return [];
  }
}

// Sanitize an APP1 Exif segment:
// 1. Always normalize Orientation (0x0112) to 1 (Normal) because canvas.drawImage already bakes browser orientation into pixels.
// 2. When enforceMax72Dpi is true, cap XResolution (0x011A) and YResolution (0x011B) to 72 DPI.
function sanitizeExifSegment(segment: Uint8Array, enforceMax72Dpi: boolean): Uint8Array {
  const copy = new Uint8Array(segment);
  const view = new DataView(copy.buffer, copy.byteOffset, copy.byteLength);

  // Segment structure: [0xFF, 0xE1, lenHi, lenLo, 'E','x','i','f',0,0, TIFF_HEADER...]
  const tiffStart = 10;
  if (copy.byteLength < tiffStart + 8) return copy;

  const byteOrder = view.getUint16(tiffStart, false);
  const littleEndian = byteOrder === 0x4949; // 'II'
  if (!littleEndian && byteOrder !== 0x4d4d) return copy;

  const firstIfdOffset = view.getUint32(tiffStart + 4, littleEndian);
  const ifd0Start = tiffStart + firstIfdOffset;
  if (ifd0Start + 2 > copy.byteLength) return copy;

  const numEntries = view.getUint16(ifd0Start, littleEndian);

  for (let i = 0; i < numEntries; i++) {
    const entryOffset = ifd0Start + 2 + i * 12;
    if (entryOffset + 12 > copy.byteLength) break;

    const tag = view.getUint16(entryOffset, littleEndian);
    const type = view.getUint16(entryOffset + 2, littleEndian);

    // 0x0112 = Orientation (SHORT = type 3): reset to 1 so image viewers never double-rotate
    if (tag === 0x0112 && type === 3) {
      view.setUint16(entryOffset + 8, 1, littleEndian);
    }

    if (enforceMax72Dpi) {
      // 0x011A = XResolution, 0x011B = YResolution (RATIONAL = type 5, two uint32: numerator/denominator)
      if ((tag === 0x011a || tag === 0x011b) && type === 5) {
        const valueOffset = tiffStart + view.getUint32(entryOffset + 8, littleEndian);
        if (valueOffset + 8 <= copy.byteLength) {
          const num = view.getUint32(valueOffset, littleEndian);
          const den = view.getUint32(valueOffset + 4, littleEndian) || 1;
          const dpi = num / den;
          if (dpi > 72) {
            view.setUint32(valueOffset, 72, littleEndian);
            view.setUint32(valueOffset + 4, 1, littleEndian);
          }
        }
      }
      // 0x0128 = ResolutionUnit (SHORT = type 3): set to 2 (inches / dpi)
      if (tag === 0x0128 && type === 3) {
        view.setUint16(entryOffset + 8, 2, littleEndian);
      }
    }
  }

  return copy;
}

let cachedAvifSupport: Promise<boolean> | null = null;

/**
 * Runtime feature detection for Canvas AVIF encoding (`toBlob('image/avif')`).
 * Browsers without AVIF encoder silently fall back to `image/png`.
 */
export function supportsAvifEncoding(): Promise<boolean> {
  if (cachedAvifSupport) return cachedAvifSupport;
  cachedAvifSupport = new Promise<boolean>((resolve) => {
    try {
      const c = document.createElement('canvas');
      c.width = 2;
      c.height = 2;
      c.toBlob(
        (blob) => {
          resolve(Boolean(blob && blob.type === 'image/avif'));
        },
        'image/avif',
        0.7
      );
    } catch {
      resolve(false);
    }
  });
  return cachedAvifSupport;
}

// Patch JPEG blob: set JFIF APP0 density to 72 DPI (if enforceMax72Dpi) and inject preserved EXIF segments (if !stripMetadata)
export async function finalizeJpegBlob(
  generatedBlob: Blob,
  originalFile: File,
  stripMetadata: boolean,
  enforceMax72Dpi: boolean
): Promise<Blob> {
  const buffer = await generatedBlob.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  const view = new DataView(buffer);

  if (view.byteLength < 4 || view.getUint16(0, false) !== 0xffd8) {
    return generatedBlob;
  }

  let insertOffset = 2;

  // Check if JFIF APP0 segment is right after SOI (0xFFD8)
  if (
    view.byteLength >= 20 &&
    view.getUint16(2, false) === 0xffe0 &&
    view.getUint8(6) === 0x4a && // 'J'
    view.getUint8(7) === 0x46 && // 'F'
    view.getUint8(8) === 0x49 && // 'I'
    view.getUint8(9) === 0x46 // 'F'
  ) {
    const app0Len = view.getUint16(4, false);
    insertOffset = 2 + 2 + app0Len;

    if (enforceMax72Dpi) {
      const units = view.getUint8(11);
      const xDensity = view.getUint16(12, false);
      const yDensity = view.getUint16(14, false);

      // Convert cm density to inch if units === 2, or cap if > 72
      const currentDpiX = units === 2 ? Math.round(xDensity * 2.54) : xDensity;
      const currentDpiY = units === 2 ? Math.round(yDensity * 2.54) : yDensity;

      if (units !== 1 || currentDpiX > 72 || currentDpiY > 72 || currentDpiX === 0) {
        view.setUint8(11, 1); // 1 = dots per inch (ppp/dpi)
        view.setUint16(12, 72, false);
        view.setUint16(14, 72, false);
      }
    }
  }

  let exifSegments: Uint8Array[] = [];
  if (!stripMetadata) {
    exifSegments = await extractJpegExifSegments(originalFile);
    exifSegments = exifSegments.map((seg) => sanitizeExifSegment(seg, enforceMax72Dpi));
  }

  if (exifSegments.length === 0 && !enforceMax72Dpi) {
    return generatedBlob;
  }

  const totalExifBytes = exifSegments.reduce((acc, s) => acc + s.byteLength, 0);
  const out = new Uint8Array(bytes.byteLength + totalExifBytes);

  out.set(bytes.subarray(0, insertOffset), 0);
  let cursor = insertOffset;
  for (const seg of exifSegments) {
    out.set(seg, cursor);
    cursor += seg.byteLength;
  }
  out.set(bytes.subarray(insertOffset), cursor);

  return new Blob([out], { type: 'image/jpeg' });
}

// Inject or cap pHYs chunk in PNG to 72 DPI (2835 pixels per meter)
export async function enforce72DpiOnPngBlob(pngBlob: Blob): Promise<Blob> {
  const buffer = await pngBlob.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  const view = new DataView(buffer);

  // Verify PNG signature + IHDR chunk (8 + 25 = 33 bytes)
  if (bytes.byteLength < 33 || view.getUint32(0, false) !== 0x89504e47) {
    return pngBlob;
  }

  // 72 DPI = 72 / 0.0254 = 2835 pixels per meter
  const ppm72 = 2835;

  // Build 21-byte pHYs chunk: Length(4)=9, Type(4)='pHYs', Data(9)=[X(4), Y(4), Unit(1)=1], CRC(4)
  const physChunk = new Uint8Array(21);
  const pView = new DataView(physChunk.buffer);
  pView.setUint32(0, 9, false); // Data length = 9
  physChunk[4] = 0x70; // 'p'
  physChunk[5] = 0x48; // 'H'
  physChunk[6] = 0x59; // 'Y'
  physChunk[7] = 0x73; // 's'
  pView.setUint32(8, ppm72, false);
  pView.setUint32(12, ppm72, false);
  physChunk[16] = 1; // unit = meter

  const crc = crc32(physChunk.subarray(4, 17));
  pView.setUint32(17, crc, false);

  // Insert right after IHDR chunk (offset 33)
  const out = new Uint8Array(bytes.byteLength + 21);
  out.set(bytes.subarray(0, 33), 0);
  out.set(physChunk, 33);
  out.set(bytes.subarray(33), 54);

  return new Blob([out], { type: 'image/png' });
}

function crc32(buf: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

export interface ExifGpsData {
  latitude: number;
  longitude: number;
  latitudeFormatted: string;
  longitudeFormatted: string;
  altitudeMeters?: number;
}

export interface ExifInfo {
  format: 'JPEG' | 'PNG' | 'WebP' | 'SVG' | 'Autre';
  hasExif: boolean;
  make?: string;
  model?: string;
  lensModel?: string;
  software?: string;
  dateTime?: string;
  artist?: string;
  copyright?: string;
  orientation?: number;
  orientationLabel?: string;
  dpiX?: number;
  dpiY?: number;
  exposureTime?: string;
  fNumber?: string;
  iso?: number;
  focalLength?: string;
  gps?: ExifGpsData;
}

const ORIENTATION_LABELS: Record<number, string> = {
  1: 'Normale (0°)',
  2: 'Miroir horizontal',
  3: 'Rotation 180°',
  4: 'Miroir vertical',
  5: 'Miroir H + 270°',
  6: 'Rotation 90° horaire',
  7: 'Miroir H + 90°',
  8: 'Rotation 270° horaire',
};

function readAsciiString(view: DataView, offset: number, length: number): string {
  let out = '';
  const end = Math.min(offset + length, view.byteLength);
  for (let i = offset; i < end; i++) {
    const ch = view.getUint8(i);
    if (ch === 0) break;
    out += String.fromCharCode(ch);
  }
  return out.trim();
}

function formatDms(deg: number, posRef: string, negRef: string): string {
  const ref = deg >= 0 ? posRef : negRef;
  const abs = Math.abs(deg);
  const d = Math.floor(abs);
  const minFloat = (abs - d) * 60;
  const m = Math.floor(minFloat);
  const s = ((minFloat - m) * 60).toFixed(1);
  return `${d}° ${m}' ${s}" ${ref}`;
}

function readTiffValue(
  view: DataView,
  tiffStart: number,
  entryOffset: number,
  type: number,
  count: number,
  littleEndian: boolean
): string | number | number[] | undefined {
  const typeSize =
    type === 1 || type === 2 || type === 7 ? 1 : type === 3 ? 2 : type === 4 || type === 9 ? 4 : type === 5 || type === 10 ? 8 : 0;
  if (typeSize === 0 || count === 0) return undefined;

  const byteLen = typeSize * count;
  const valueOffset = byteLen <= 4 ? entryOffset + 8 : tiffStart + view.getUint32(entryOffset + 8, littleEndian);
  if (valueOffset < 0 || valueOffset + byteLen > view.byteLength) return undefined;

  if (type === 2) {
    return readAsciiString(view, valueOffset, count);
  }
  if (type === 3) {
    return view.getUint16(valueOffset, littleEndian);
  }
  if (type === 4) {
    return view.getUint32(valueOffset, littleEndian);
  }
  if (type === 5) {
    const values: number[] = [];
    for (let i = 0; i < count; i++) {
      const base = valueOffset + i * 8;
      const num = view.getUint32(base, littleEndian);
      const den = view.getUint32(base + 4, littleEndian) || 1;
      values.push(num / den);
    }
    return count === 1 ? values[0] : values;
  }
  return undefined;
}

/**
 * Pure client-side binary metadata & GPS parser (JPEG APP0/APP1 EXIF & PNG pHYs).
 * Runs 100% locally in browser memory using DataView.
 */
export async function parseImageExif(file: Blob): Promise<ExifInfo> {
  const type = file.type || '';
  const name = 'name' in file && typeof (file as File).name === 'string' ? (file as File).name : '';

  if (type === 'image/svg+xml' || /\.svg$/i.test(name)) {
    return { format: 'SVG', hasExif: false };
  }
  if (type === 'image/webp' || /\.webp$/i.test(name)) {
    return { format: 'WebP', hasExif: false };
  }

  try {
    const buffer = await file.slice(0, 512 * 1024).arrayBuffer();
    const view = new DataView(buffer);
    if (view.byteLength < 8) return { format: 'Autre', hasExif: false };

    // PNG pHYs chunk
    if (view.getUint32(0, false) === 0x89504e47) {
      const info: ExifInfo = { format: 'PNG', hasExif: false };
      let offset = 8;
      while (offset + 12 <= view.byteLength) {
        const len = view.getUint32(offset, false);
        const chunkType = readAsciiString(view, offset + 4, 4);
        if (chunkType === 'pHYs' && len === 9 && offset + 17 <= view.byteLength) {
          const ppmX = view.getUint32(offset + 8, false);
          const ppmY = view.getUint32(offset + 12, false);
          const unit = view.getUint8(offset + 16);
          if (unit === 1 && ppmX > 0) {
            info.dpiX = Math.round(ppmX * 0.0254);
            info.dpiY = Math.round(ppmY * 0.0254);
          }
          break;
        }
        if (chunkType === 'IDAT' || chunkType === 'IEND') break;
        offset += 12 + len;
      }
      return info;
    }

    // JPEG APP0 / APP1
    if (view.getUint16(0, false) !== 0xffd8) {
      return { format: 'Autre', hasExif: false };
    }

    const info: ExifInfo = { format: 'JPEG', hasExif: false };
    let offset = 2;

    while (offset + 4 <= view.byteLength) {
      const marker = view.getUint16(offset, false);
      if (marker === 0xffda || marker === 0xffd9) break;
      if ((marker & 0xff00) !== 0xff00) break;

      const segLen = view.getUint16(offset + 2, false);
      if (segLen < 2 || offset + 2 + segLen > view.byteLength) break;

      // APP0 JFIF DPI fallback
      if (marker === 0xffe0 && segLen >= 14 && readAsciiString(view, offset + 4, 4) === 'JFIF') {
        const units = view.getUint8(offset + 11);
        const xDensity = view.getUint16(offset + 12, false);
        const yDensity = view.getUint16(offset + 14, false);
        if (units === 1 && xDensity > 0) {
          info.dpiX = xDensity;
          info.dpiY = yDensity || xDensity;
        } else if (units === 2 && xDensity > 0) {
          info.dpiX = Math.round(xDensity * 2.54);
          info.dpiY = Math.round((yDensity || xDensity) * 2.54);
        }
      }

      // APP1 EXIF
      if (marker === 0xffe1 && segLen >= 16 && readAsciiString(view, offset + 4, 4) === 'Exif') {
        const tiffStart = offset + 10;
        const byteOrder = view.getUint16(tiffStart, false);
        const littleEndian = byteOrder === 0x4949;
        if (littleEndian || byteOrder === 0x4d4d) {
          info.hasExif = true;
          const ifd0Offset = tiffStart + view.getUint32(tiffStart + 4, littleEndian);
          let exifIfdOffset = 0;
          let gpsIfdOffset = 0;
          let resUnit = 2;
          let rawXRes: number | undefined;
          let rawYRes: number | undefined;

          if (ifd0Offset + 2 <= view.byteLength) {
            const count = view.getUint16(ifd0Offset, littleEndian);
            for (let i = 0; i < count; i++) {
              const eOff = ifd0Offset + 2 + i * 12;
              if (eOff + 12 > view.byteLength) break;
              const tag = view.getUint16(eOff, littleEndian);
              const t = view.getUint16(eOff + 2, littleEndian);
              const c = view.getUint32(eOff + 4, littleEndian);
              const val = readTiffValue(view, tiffStart, eOff, t, c, littleEndian);

              if (tag === 0x010f && typeof val === 'string') info.make = val;
              else if (tag === 0x0110 && typeof val === 'string') info.model = val;
              else if (tag === 0x0112 && typeof val === 'number') {
                info.orientation = val;
                info.orientationLabel = ORIENTATION_LABELS[val] || `${val}`;
              } else if (tag === 0x011a && typeof val === 'number') rawXRes = val;
              else if (tag === 0x011b && typeof val === 'number') rawYRes = val;
              else if (tag === 0x0128 && typeof val === 'number') resUnit = val;
              else if (tag === 0x0131 && typeof val === 'string') info.software = val;
              else if (tag === 0x0132 && typeof val === 'string') info.dateTime = val;
              else if (tag === 0x013b && typeof val === 'string') info.artist = val;
              else if (tag === 0x8298 && typeof val === 'string') info.copyright = val;
              else if (tag === 0x8769 && typeof val === 'number') exifIfdOffset = tiffStart + val;
              else if (tag === 0x8825 && typeof val === 'number') gpsIfdOffset = tiffStart + val;
            }
          }

          if (rawXRes && rawXRes > 0) {
            info.dpiX = resUnit === 3 ? Math.round(rawXRes * 2.54) : Math.round(rawXRes);
            info.dpiY = rawYRes
              ? resUnit === 3
                ? Math.round(rawYRes * 2.54)
                : Math.round(rawYRes)
              : info.dpiX;
          }

          if (exifIfdOffset > 0 && exifIfdOffset + 2 <= view.byteLength) {
            const count = view.getUint16(exifIfdOffset, littleEndian);
            for (let i = 0; i < count; i++) {
              const eOff = exifIfdOffset + 2 + i * 12;
              if (eOff + 12 > view.byteLength) break;
              const tag = view.getUint16(eOff, littleEndian);
              const t = view.getUint16(eOff + 2, littleEndian);
              const c = view.getUint32(eOff + 4, littleEndian);
              const val = readTiffValue(view, tiffStart, eOff, t, c, littleEndian);

              if (tag === 0x829a && typeof val === 'number' && val > 0) {
                info.exposureTime = val < 1 ? `1/${Math.round(1 / val)}s` : `${val.toFixed(1)}s`;
              } else if (tag === 0x829d && typeof val === 'number' && val > 0) {
                info.fNumber = `f/${val.toFixed(1)}`;
              } else if (tag === 0x8827 && typeof val === 'number') {
                info.iso = val;
              } else if (tag === 0x9003 && typeof val === 'string') {
                info.dateTime = val;
              } else if (tag === 0x920a && typeof val === 'number' && val > 0) {
                info.focalLength = `${Math.round(val * 10) / 10} mm`;
              } else if (tag === 0xa434 && typeof val === 'string') {
                info.lensModel = val;
              }
            }
          }

          if (gpsIfdOffset > 0 && gpsIfdOffset + 2 <= view.byteLength) {
            const count = view.getUint16(gpsIfdOffset, littleEndian);
            let latRef = 'N';
            let lonRef = 'E';
            let altRef = 0;
            let latVals: number[] | undefined;
            let lonVals: number[] | undefined;
            let altVal: number | undefined;

            for (let i = 0; i < count; i++) {
              const eOff = gpsIfdOffset + 2 + i * 12;
              if (eOff + 12 > view.byteLength) break;
              const tag = view.getUint16(eOff, littleEndian);
              const t = view.getUint16(eOff + 2, littleEndian);
              const c = view.getUint32(eOff + 4, littleEndian);
              const val = readTiffValue(view, tiffStart, eOff, t, c, littleEndian);

              if (tag === 0x0001 && typeof val === 'string') latRef = val.toUpperCase();
              else if (tag === 0x0002 && Array.isArray(val) && val.length >= 3) latVals = val;
              else if (tag === 0x0003 && typeof val === 'string') lonRef = val.toUpperCase();
              else if (tag === 0x0004 && Array.isArray(val) && val.length >= 3) lonVals = val;
              else if (tag === 0x0005 && typeof val === 'number') altRef = val;
              else if (tag === 0x0006 && typeof val === 'number') altVal = val;
            }

            if (latVals && lonVals) {
              const latAbs = latVals[0] + latVals[1] / 60 + latVals[2] / 3600;
              const lonAbs = lonVals[0] + lonVals[1] / 60 + lonVals[2] / 3600;
              if (Number.isFinite(latAbs) && Number.isFinite(lonAbs)) {
                const latitude = latRef === 'S' ? -latAbs : latAbs;
                const longitude = lonRef === 'W' ? -lonAbs : lonAbs;
                info.gps = {
                  latitude,
                  longitude,
                  latitudeFormatted: formatDms(latitude, 'N', 'S'),
                  longitudeFormatted: formatDms(longitude, 'E', 'W'),
                  altitudeMeters:
                    altVal !== undefined && Number.isFinite(altVal)
                      ? Math.round((altRef === 1 ? -altVal : altVal) * 10) / 10
                      : undefined,
                };
              }
            }
          }
        }
        break;
      }

      offset += 2 + segLen;
    }

    return info;
  } catch {
    return { format: 'Autre', hasExif: false };
  }
}
