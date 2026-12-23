import React, { useMemo } from 'react';
import { View, Image, StyleSheet } from 'react-native';
import QRCode from 'qrcode';

interface Props {
  value: string;
  size?: number;
}

const BASE64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

function bytesToBase64(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i];
    const b = i + 1 < bytes.length ? bytes[i + 1] : 0;
    const c = i + 2 < bytes.length ? bytes[i + 2] : 0;
    const triple = (a << 16) | (b << 8) | c;
    out += BASE64_CHARS[(triple >> 18) & 63];
    out += BASE64_CHARS[(triple >> 12) & 63];
    out += i + 1 < bytes.length ? BASE64_CHARS[(triple >> 6) & 63] : '=';
    out += i + 2 < bytes.length ? BASE64_CHARS[triple & 63] : '=';
  }
  return out;
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function adler32(bytes: Uint8Array): number {
  let a = 1;
  let b = 0;
  for (let i = 0; i < bytes.length; i++) {
    a = (a + bytes[i]) % 65521;
    b = (b + a) % 65521;
  }
  return ((b << 16) | a) >>> 0;
}

function writeU32BE(arr: Uint8Array, offset: number, val: number) {
  arr[offset] = (val >>> 24) & 0xff;
  arr[offset + 1] = (val >>> 16) & 0xff;
  arr[offset + 2] = (val >>> 8) & 0xff;
  arr[offset + 3] = val & 0xff;
}

function makePngChunk(type: string, data: Uint8Array): Uint8Array {
  const chunk = new Uint8Array(12 + data.length);
  writeU32BE(chunk, 0, data.length);
  chunk[4] = type.charCodeAt(0);
  chunk[5] = type.charCodeAt(1);
  chunk[6] = type.charCodeAt(2);
  chunk[7] = type.charCodeAt(3);
  chunk.set(data, 8);
  const crcInput = chunk.subarray(4, 8 + data.length);
  writeU32BE(chunk, 8 + data.length, crc32(crcInput));
  return chunk;
}

/**
 * Pure-JS valid Grayscale PNG encoder (1 byte/pixel, uncompressed zlib blocks).
 * Renders as a single native <Image source={{ uri: 'data:image/png;base64,...' }} />
 * supported 100% natively by Android Fresco, iOS UIImage, and Web browsers.
 */
function buildQrPngDataUri(value: string, targetSize: number): string | null {
  try {
    const qr = QRCode.create(value || 'StaffFlow', { errorCorrectionLevel: 'M' });
    const modules = qr.modules.size;
    const quiet = 2;
    const totalModules = modules + quiet * 2;
    const scale = Math.max(2, Math.floor(targetSize / totalModules));
    const dim = totalModules * scale;

    // Raw scanlines: 1 filter byte (0) + dim grayscale bytes per row
    const rowLen = 1 + dim;
    const raw = new Uint8Array(rowLen * dim);
    raw.fill(255);
    for (let y = 0; y < dim; y++) {
      raw[y * rowLen] = 0; // filter type None
    }

    for (let r = 0; r < modules; r++) {
      for (let c = 0; c < modules; c++) {
        if (!qr.modules.get(r, c)) continue;
        const startY = (r + quiet) * scale;
        const startX = (c + quiet) * scale;
        for (let dy = 0; dy < scale; dy++) {
          const rowStart = (startY + dy) * rowLen + 1;
          for (let dx = 0; dx < scale; dx++) {
            raw[rowStart + startX + dx] = 15; // dark slate
          }
        }
      }
    }

    // Wrap raw scanlines in valid uncompressed zlib stream (RFC 1950)
    const maxBlock = 65535;
    const blockCount = Math.ceil(raw.length / maxBlock);
    const zlibLen = 2 + raw.length + blockCount * 5 + 4;
    const zlib = new Uint8Array(zlibLen);
    zlib[0] = 0x78;
    zlib[1] = 0x01;
    let zPos = 2;
    let rPos = 0;
    while (rPos < raw.length) {
      const len = Math.min(maxBlock, raw.length - rPos);
      const isFinal = rPos + len >= raw.length ? 1 : 0;
      zlib[zPos++] = isFinal;
      zlib[zPos++] = len & 0xff;
      zlib[zPos++] = (len >>> 8) & 0xff;
      const nlen = ~len & 0xffff;
      zlib[zPos++] = nlen & 0xff;
      zlib[zPos++] = (nlen >>> 8) & 0xff;
      zlib.set(raw.subarray(rPos, rPos + len), zPos);
      zPos += len;
      rPos += len;
    }
    writeU32BE(zlib, zPos, adler32(raw));

    // IHDR: width, height, bitDepth=8, colorType=0 (grayscale)
    const ihdrData = new Uint8Array(13);
    writeU32BE(ihdrData, 0, dim);
    writeU32BE(ihdrData, 4, dim);
    ihdrData[8] = 8;
    ihdrData[9] = 0;
    ihdrData[10] = 0;
    ihdrData[11] = 0;
    ihdrData[12] = 0;

    const sig = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
    const ihdr = makePngChunk('IHDR', ihdrData);
    const idat = makePngChunk('IDAT', zlib);
    const iend = makePngChunk('IEND', new Uint8Array(0));

    const png = new Uint8Array(sig.length + ihdr.length + idat.length + iend.length);
    let offset = 0;
    png.set(sig, offset);
    offset += sig.length;
    png.set(ihdr, offset);
    offset += ihdr.length;
    png.set(idat, offset);
    offset += idat.length;
    png.set(iend, offset);

    return `data:image/png;base64,${bytesToBase64(png)}`;
  } catch {
    return null;
  }
}

export function QrCodeMatrix({ value, size = 180 }: Props) {
  const uri = useMemo(() => buildQrPngDataUri(value, size), [value, size]);
  if (!uri) return null;

  return (
    <View style={styles.container}>
      <Image source={{ uri }} style={{ width: size, height: size }} resizeMode="contain" />
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    backgroundColor: '#FFFFFF',
    padding: 8,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    alignItems: 'center',
    justifyContent: 'center',
  },
});
