import { Platform } from 'react-native';
import * as XLSX from 'xlsx';
import * as LegacyFileSystem from 'expo-file-system/legacy';
import * as Sharing from 'expo-sharing';
import * as DocumentPicker from 'expo-document-picker';

/**
 * Reliable cross-platform Excel (.xlsx) writer & sharer for Android, iOS, and Web.
 * Uses `expo-file-system/legacy` on Expo SDK 58 so `cacheDirectory` & `writeAsStringAsync`
 * never throw deprecation/undefined-directory runtime errors.
 */
export async function saveAndShareExcelWorkbook(
  wb: XLSX.WorkBook,
  fileName: string
): Promise<string> {
  const safeName = fileName.replace(/[^a-zA-Z0-9._-]/g, '_');

  if (Platform.OS === 'web') {
    const wbout = XLSX.write(wb, { bookType: 'xlsx', type: 'array' });
    const blob = new Blob([wbout], {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = safeName;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    return safeName;
  }

  const baseDir =
    LegacyFileSystem.cacheDirectory || LegacyFileSystem.documentDirectory;
  if (!baseDir) {
    throw new Error('Không tìm thấy thư mục lưu trữ tạm trên thiết bị.');
  }

  const fileUri = `${baseDir}${safeName}`;
  const base64 = XLSX.write(wb, { bookType: 'xlsx', type: 'base64' });

  await LegacyFileSystem.writeAsStringAsync(fileUri, base64, {
    encoding: LegacyFileSystem.EncodingType.Base64,
  });

  const canShare = await Sharing.isAvailableAsync();
  if (canShare) {
    await Sharing.shareAsync(fileUri, {
      mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      UTI: 'org.openxmlformats.spreadsheetml.sheet',
      dialogTitle: `Lưu hoặc chia sẻ ${safeName}`,
    });
  }

  return safeName;
}

/**
 * Picks an Excel (.xlsx / .xls / .csv) file from Android/iOS/Web and returns 2D string rows.
 */
export async function pickAndParseExcelFile(): Promise<{
  fileName: string;
  rows: string[][];
} | null> {
  const res = await DocumentPicker.getDocumentAsync({
    type: [
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'application/vnd.ms-excel',
      'text/csv',
      '*/*',
    ],
    copyToCacheDirectory: true,
  });

  if (res.canceled || !res.assets?.[0]) {
    return null;
  }

  const asset = res.assets[0];
  let wb: XLSX.WorkBook;

  if (Platform.OS === 'web') {
    const resp = await fetch(asset.uri);
    const buf = await resp.arrayBuffer();
    wb = XLSX.read(buf, { type: 'array' });
  } else {
    const base64 = await LegacyFileSystem.readAsStringAsync(asset.uri, {
      encoding: LegacyFileSystem.EncodingType.Base64,
    });
    wb = XLSX.read(base64, { type: 'base64' });
  }

  const sheetName = wb.SheetNames[0];
  if (!sheetName) {
    throw new Error('File Excel không có trang tính (sheet) nào.');
  }

  const firstSheet = wb.Sheets[sheetName];
  const rawRows = XLSX.utils.sheet_to_json<unknown[]>(firstSheet, {
    header: 1,
    defval: '',
    raw: false,
  });

  const rows = rawRows.map((r) =>
    Array.isArray(r) ? r.map((c) => String(c ?? '').trim()) : []
  );

  return {
    fileName: asset.name || 'data.xlsx',
    rows,
  };
}

/**
 * Reads a plain UTF-8 text file (such as Firebase .json config) safely on Android/iOS/Web.
 */
export async function readTextFileSafe(uri: string): Promise<string> {
  if (Platform.OS === 'web') {
    const resp = await fetch(uri);
    return resp.text();
  }
  return LegacyFileSystem.readAsStringAsync(uri, {
    encoding: LegacyFileSystem.EncodingType.UTF8,
  });
}
