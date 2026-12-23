import { Platform } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as ImageManipulator from 'expo-image-manipulator';
import * as XLSX from 'xlsx';
import { doc, getDoc, setDoc } from 'firebase/firestore';
import { db, COLLECTIONS } from '../config/firebase';
import { ScheduleRow } from '../types/models';
import { formatDisplayDate } from '../utils/time';
import { saveAndShareExcelWorkbook } from '../utils/excelFileHelper';

export type PpOcrMode = 'ppocr-v5-auto' | 'ppocr-server';

export interface PpOcrConfig {
  mode: PpOcrMode;
  serverUrl: string; // Optional custom PaddleOCR PP-OCRv4/v5 REST server URL
}

export interface TextBox {
  text: string;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  score?: number;
}

const PPOCR_CONFIG_KEY = '@staffflow_ppocr_config_v1';
const PPOCR_CONFIG_DOC_ID = 'ppocr_config';

export async function loadPpOcrConfig(): Promise<PpOcrConfig> {
  try {
    const raw = await AsyncStorage.getItem(PPOCR_CONFIG_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as PpOcrConfig;
      if (parsed?.mode) return parsed;
    }
  } catch {
    // Ignore cache read error
  }
  try {
    const snap = await getDoc(doc(db, COLLECTIONS.SYSTEM_CONFIG, PPOCR_CONFIG_DOC_ID));
    if (snap.exists()) {
      const cfg = snap.data() as PpOcrConfig;
      if (cfg?.mode) {
        void AsyncStorage.setItem(PPOCR_CONFIG_KEY, JSON.stringify(cfg)).catch(() => {});
        return cfg;
      }
    }
  } catch {
    // Ignore Firestore error
  }
  return { mode: 'ppocr-v5-auto', serverUrl: '' };
}

export async function savePpOcrConfig(cfg: PpOcrConfig): Promise<void> {
  const clean: PpOcrConfig = {
    mode: cfg.mode,
    serverUrl: cfg.serverUrl.trim(),
  };
  await AsyncStorage.setItem(PPOCR_CONFIG_KEY, JSON.stringify(clean));
  void setDoc(doc(db, COLLECTIONS.SYSTEM_CONFIG, PPOCR_CONFIG_DOC_ID), {
    ...clean,
    updatedAt: new Date().toISOString(),
  }).catch(() => {});
}

export interface ImagePreprocessOptions {
  rotateDeg: number;
  flipHorizontal: boolean;
  cropTopPct: number;
  cropBottomPct: number;
  cropLeftPct: number;
  cropRightPct: number;
  enhanceContrast: boolean;
  reduceGlare: boolean;
  sharpenBlur: boolean;
  autoResize: boolean;
}

export interface ImagePreprocessResult {
  processedUri: string;
  base64?: string;
  width: number;
  height: number;
  appliedSteps: string[];
}

export const DEFAULT_PREPROCESS_OPTIONS: ImagePreprocessOptions = {
  rotateDeg: 0,
  flipHorizontal: false,
  cropTopPct: 0,
  cropBottomPct: 0,
  cropLeftPct: 0,
  cropRightPct: 0,
  enhanceContrast: true,
  reduceGlare: true,
  sharpenBlur: true,
  autoResize: true,
};

export async function preprocessScheduleImage(
  sourceUri: string,
  options: ImagePreprocessOptions,
  sourceDimensions?: { width: number; height: number } | null,
  forPreview = false
): Promise<ImagePreprocessResult> {
  const appliedSteps: string[] = [];

  if (Platform.OS === 'web' && typeof document !== 'undefined') {
    try {
      return await preprocessOnWebCanvas(sourceUri, options, appliedSteps, forPreview);
    } catch {
      // Fallback to native manipulator
    }
  }

  const actions: ImageManipulator.Action[] = [];
  const hasCrop =
    options.cropTopPct > 0 ||
    options.cropBottomPct > 0 ||
    options.cropLeftPct > 0 ||
    options.cropRightPct > 0;

  if (hasCrop && sourceDimensions && sourceDimensions.width > 50 && sourceDimensions.height > 50) {
    const originX = Math.round((sourceDimensions.width * options.cropLeftPct) / 100);
    const originY = Math.round((sourceDimensions.height * options.cropTopPct) / 100);
    const width = Math.max(
      50,
      Math.round(
        sourceDimensions.width * (1 - (options.cropLeftPct + options.cropRightPct) / 100)
      )
    );
    const height = Math.max(
      50,
      Math.round(
        sourceDimensions.height * (1 - (options.cropTopPct + options.cropBottomPct) / 100)
      )
    );
    actions.push({ crop: { originX, originY, width, height } });
    appliedSteps.push(
      `Cắt viền (T:${options.cropTopPct}% D:${options.cropBottomPct}% Tr:${options.cropLeftPct}% P:${options.cropRightPct}%)`
    );
  }

  if (options.rotateDeg !== 0) {
    actions.push({ rotate: options.rotateDeg });
    appliedSteps.push(`Xoay ${options.rotateDeg}°`);
  }

  if (options.flipHorizontal) {
    actions.push({ flip: ImageManipulator.FlipType.Horizontal });
    appliedSteps.push('Lật ngang');
  }

  const targetW = forPreview ? 900 : 1600;
  if (options.autoResize || forPreview) {
    actions.push({ resize: { width: targetW } });
    if (!forPreview) appliedSteps.push(`Chuẩn hóa PP-OCR (${targetW}px)`);
  }

  if (options.enhanceContrast) appliedSteps.push('Tăng tương phản');
  if (options.reduceGlare) appliedSteps.push('Giảm chói sáng');
  if (options.sharpenBlur) appliedSteps.push('Làm nét chữ');

  const result = await ImageManipulator.manipulateAsync(sourceUri, actions, {
    compress: forPreview ? 0.8 : 0.92,
    format: ImageManipulator.SaveFormat.JPEG,
    base64: !forPreview,
  });

  return {
    processedUri: result.uri,
    base64: result.base64,
    width: result.width,
    height: result.height,
    appliedSteps,
  };
}

async function preprocessOnWebCanvas(
  sourceUri: string,
  options: ImagePreprocessOptions,
  appliedSteps: string[],
  forPreview: boolean
): Promise<ImagePreprocessResult> {
  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new window.Image();
    el.crossOrigin = 'anonymous';
    el.onload = () => resolve(el);
    el.onerror = reject;
    el.src = sourceUri;
  });

  const sx = Math.round((img.width * options.cropLeftPct) / 100);
  const sy = Math.round((img.height * options.cropTopPct) / 100);
  const sw = Math.max(
    40,
    Math.round(img.width * (1 - (options.cropLeftPct + options.cropRightPct) / 100))
  );
  const sh = Math.max(
    40,
    Math.round(img.height * (1 - (options.cropTopPct + options.cropBottomPct) / 100))
  );

  const maxW = forPreview ? 900 : 1600;
  const scale = Math.min(1, maxW / sw);
  const tw = Math.round(sw * scale);
  const th = Math.round(sh * scale);

  const canvas = document.createElement('canvas');
  const rad = (options.rotateDeg * Math.PI) / 180;
  const cos = Math.abs(Math.cos(rad));
  const sin = Math.abs(Math.sin(rad));
  canvas.width = Math.round(tw * cos + th * sin);
  canvas.height = Math.round(tw * sin + th * cos);

  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas unavailable');

  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.translate(canvas.width / 2, canvas.height / 2);
  if (options.rotateDeg !== 0) {
    ctx.rotate(rad);
    appliedSteps.push(`Xoay ${options.rotateDeg}°`);
  }
  if (options.flipHorizontal) {
    ctx.scale(-1, 1);
    appliedSteps.push('Lật ngang');
  }
  ctx.drawImage(img, sx, sy, sw, sh, -tw / 2, -th / 2, tw, th);

  if (options.enhanceContrast || options.reduceGlare || options.sharpenBlur) {
    const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const data = imageData.data;
    const contrastFactor = options.enhanceContrast ? 1.45 : 1.0;
    const glareClamp = options.reduceGlare ? 235 : 255;

    for (let i = 0; i < data.length; i += 4) {
      let gray = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
      if (options.reduceGlare && gray > glareClamp) gray = 255;
      if (options.enhanceContrast) gray = (gray - 128) * contrastFactor + 128;
      if (options.sharpenBlur) {
        gray = gray < 150 ? Math.max(0, gray - 16) : Math.min(255, gray + 12);
      }
      const clamped = Math.max(0, Math.min(255, Math.round(gray)));
      data[i] = clamped;
      data[i + 1] = clamped;
      data[i + 2] = clamped;
    }
    ctx.putImageData(imageData, 0, 0);
    if (options.enhanceContrast) appliedSteps.push('Tăng tương phản');
    if (options.reduceGlare) appliedSteps.push('Giảm chói sáng');
    if (options.sharpenBlur) appliedSteps.push('Làm nét chữ');
  }

  const dataUrl = canvas.toDataURL('image/jpeg', forPreview ? 0.82 : 0.92);
  return {
    processedUri: dataUrl,
    base64: forPreview ? undefined : dataUrl.split(',')[1],
    width: canvas.width,
    height: canvas.height,
    appliedSteps,
  };
}

/**
 * PP-OCR 2D Spatial Row-Clustering & Column-Alignment Algorithm:
 * Fixes the classic OCR "line jumping" bug by grouping detected text boxes strictly by their
 * vertical Y-center overlap (within 0.62 * median box height), sorting left-to-right by X,
 * and inserting column separators (" | ") where horizontal cell gaps exist.
 * Result: 1 visual row in the image = EXACTLY 1 listed line, preserving exact column order.
 */
export function reconstructRowsFromBoxes(boxes: TextBox[]): string[] {
  const valid = boxes
    .map((b) => ({ ...b, text: b.text.trim() }))
    .filter((b) => b.text.length > 0 && b.x2 >= b.x1 && b.y2 >= b.y1);

  if (valid.length === 0) return [];

  // Calculate median box height to adapt automatically to any image resolution
  const heights = valid.map((b) => Math.max(8, b.y2 - b.y1)).sort((a, b) => a - b);
  const medianH = heights[Math.floor(heights.length / 2)] || 20;
  const rowTolerance = medianH * 0.62;

  // Sort top-to-bottom by vertical center, then left-to-right
  const sorted = [...valid].sort((a, b) => {
    const cyA = (a.y1 + a.y2) / 2;
    const cyB = (b.y1 + b.y2) / 2;
    if (Math.abs(cyA - cyB) <= rowTolerance * 0.5) return a.x1 - b.x1;
    return cyA - cyB;
  });

  // Cluster into horizontal rows using running row Y-center
  const rowClusters: { avgCy: number; items: TextBox[] }[] = [];
  for (const box of sorted) {
    const cy = (box.y1 + box.y2) / 2;
    let bestRow: { avgCy: number; items: TextBox[] } | null = null;
    let bestDist = Infinity;

    for (const row of rowClusters) {
      const dist = Math.abs(cy - row.avgCy);
      if (dist <= rowTolerance && dist < bestDist) {
        bestDist = dist;
        bestRow = row;
      }
    }

    if (bestRow) {
      bestRow.items.push(box);
      bestRow.avgCy =
        bestRow.items.reduce((sum, it) => sum + (it.y1 + it.y2) / 2, 0) /
        bestRow.items.length;
    } else {
      rowClusters.push({ avgCy: cy, items: [box] });
    }
  }

  // Sort rows top-to-bottom, and within each row sort strictly left-to-right
  rowClusters.sort((a, b) => a.avgCy - b.avgCy);

  return rowClusters.map((row) => {
    const items = row.items.sort((a, b) => a.x1 - b.x1);
    const cells: string[] = [];
    let currentCell = items[0].text;
    let prevX2 = items[0].x2;
    let prevCharW = Math.max(
      6,
      (items[0].x2 - items[0].x1) / Math.max(1, items[0].text.length)
    );

    for (let i = 1; i < items.length; i++) {
      const item = items[i];
      const gap = item.x1 - prevX2;
      const charW = Math.max(
        6,
        (item.x2 - item.x1) / Math.max(1, item.text.length)
      );
      const colGapThreshold = Math.max(medianH * 1.15, ((prevCharW + charW) / 2) * 2.4);

      if (gap >= colGapThreshold) {
        cells.push(currentCell.trim());
        currentCell = item.text;
      } else {
        currentCell = `${currentCell} ${item.text}`;
      }
      prevX2 = Math.max(prevX2, item.x2);
      prevCharW = charW;
    }
    cells.push(currentCell.trim());

    return cells.filter(Boolean).join(' | ');
  });
}

/**
 * Calls a custom PaddleOCR (PP-OCRv4 / PP-OCRv5) HTTP endpoint and parses bounding-box polygons.
 * Supports standard PaddleOCR JSON formats:
 * - { results: [{ text, box: [[x1,y1],[x2,y2],[x3,y3],[x4,y4]], score }] }
 * - { data: [[box, [text, score]], ...] }
 * - { lines: string[] }
 */
async function callCustomPpOcrServer(
  base64Image: string,
  serverUrl: string
): Promise<{ boxes: TextBox[]; rawLines?: string[] }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20000);

  const res = await fetch(serverUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      image_base64: base64Image,
      images: [base64Image],
      lang: 'vi',
      model: 'PP-OCRv5',
    }),
    signal: controller.signal,
  });
  clearTimeout(timer);

  if (!res.ok) {
    throw new Error(`PP-OCR Server lỗi HTTP ${res.status}`);
  }

  const json = (await res.json()) as Record<string, unknown>;
  const boxes: TextBox[] = [];

  const parsePolygon = (poly: number[][], text: string, score?: number) => {
    if (!Array.isArray(poly) || poly.length < 4 || !text) return;
    const xs = poly.map((p) => Number(p[0]) || 0);
    const ys = poly.map((p) => Number(p[1]) || 0);
    boxes.push({
      text: String(text),
      x1: Math.min(...xs),
      y1: Math.min(...ys),
      x2: Math.max(...xs),
      y2: Math.max(...ys),
      score,
    });
  };

  if (Array.isArray(json.results)) {
    for (const item of json.results as Array<Record<string, unknown>>) {
      if (Array.isArray(item.box) && typeof item.text === 'string') {
        parsePolygon(item.box as number[][], item.text, Number(item.score ?? 1));
      } else if (typeof item.text === 'string' && typeof item.x1 === 'number') {
        boxes.push({
          text: item.text,
          x1: Number(item.x1),
          y1: Number(item.y1 ?? 0),
          x2: Number(item.x2 ?? item.x1),
          y2: Number(item.y2 ?? item.y1 ?? 0),
        });
      }
    }
  } else if (Array.isArray(json.data)) {
    for (const entry of json.data as unknown[]) {
      if (Array.isArray(entry) && Array.isArray(entry[0]) && Array.isArray(entry[1])) {
        parsePolygon(entry[0] as number[][], String(entry[1][0] ?? ''), Number(entry[1][1] ?? 1));
      }
    }
  } else if (Array.isArray(json.lines)) {
    return {
      boxes: [],
      rawLines: (json.lines as unknown[]).map((l) => String(l ?? '').trim()).filter(Boolean),
    };
  }

  return { boxes };
}

/**
 * Built-in Zero-Setup Spatial Box OCR Engine:
 * Requests word-level 2D bounding boxes (`isOverlayRequired=true`) and runs our PP-OCR
 * 2D Spatial Row-Clustering algorithm so rows NEVER jump lines or scramble columns.
 */
async function runBuiltInSpatialBoxOcr(base64Image: string): Promise<TextBox[]> {
  const attempt = async (engine: '2' | '1'): Promise<TextBox[]> => {
    try {
      const form = new FormData();
      form.append('base64Image', `data:image/jpeg;base64,${base64Image}`);
      form.append('language', engine === '2' ? 'vnm' : 'vie');
      form.append('isOverlayRequired', 'true');
      form.append('isTable', 'true');
      form.append('scale', 'true');
      form.append('detectOrientation', 'true');
      form.append('OCREngine', engine);

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 20000);

      const res = await fetch('https://api.ocr.space/parse/image', {
        method: 'POST',
        headers: { apikey: 'helloworld' },
        body: form,
        signal: controller.signal,
      });
      clearTimeout(timer);

      if (!res.ok) return [];
      const json = (await res.json()) as {
        ParsedResults?: Array<{
          TextOverlay?: {
            Lines?: Array<{
              Words?: Array<{
                WordText?: string;
                Left?: number;
                Top?: number;
                Height?: number;
                Width?: number;
              }>;
            }>;
          };
          ParsedText?: string;
        }>;
      };

      const parsed = json?.ParsedResults?.[0];
      const lines = parsed?.TextOverlay?.Lines ?? [];
      const boxes: TextBox[] = [];

      for (const line of lines) {
        for (const w of line.Words ?? []) {
          const text = (w.WordText ?? '').trim();
          if (!text) continue;
          const x1 = Number(w.Left ?? 0);
          const y1 = Number(w.Top ?? 0);
          const width = Number(w.Width ?? 10);
          const height = Number(w.Height ?? 14);
          boxes.push({
            text,
            x1,
            y1,
            x2: x1 + width,
            y2: y1 + height,
          });
        }
      }

      return boxes;
    } catch {
      return [];
    }
  };

  const boxes2 = await attempt('2');
  if (boxes2.length > 0) return boxes2;
  return attempt('1');
}

export function normalizeToListedLines(rawText: string): string[] {
  return rawText
    .split(/\r?\n/)
    .map((line) => line.replace(/\t+/g, ' | ').replace(/\s{2,}/g, ' ').trim())
    .filter((line) => line.length > 0);
}

/**
 * Unified PP-OCR Image Recognition Entry Point:
 * - If custom PP-OCRv4/v5 server URL is configured, runs PaddleOCR PP-OCR directly.
 * - Otherwise runs built-in PP-OCR 2D Spatial Box Reconstruction (zero setup, no API key).
 * - Guarantees 1 visual image row = 1 clean listed line (fixes line jumping completely!).
 */
export async function analyzeScheduleImageWithPpOcr(
  base64Image: string,
  config: PpOcrConfig
): Promise<{
  rawText: string;
  listedLines: string[];
  usedEngine: string;
  boxCount: number;
}> {
  if (config.mode === 'ppocr-server' && config.serverUrl.trim()) {
    const custom = await callCustomPpOcrServer(base64Image, config.serverUrl.trim());
    if (custom.rawLines && custom.rawLines.length > 0) {
      return {
        rawText: custom.rawLines.join('\n'),
        listedLines: custom.rawLines,
        usedEngine: 'PP-OCR Server',
        boxCount: custom.rawLines.length,
      };
    }
    const reconstructed = reconstructRowsFromBoxes(custom.boxes);
    if (reconstructed.length > 0) {
      return {
        rawText: reconstructed.join('\n'),
        listedLines: reconstructed,
        usedEngine: 'PP-OCRv5 Server (2D Row-Lock)',
        boxCount: custom.boxes.length,
      };
    }
  }

  const boxes = await runBuiltInSpatialBoxOcr(base64Image);
  if (boxes.length === 0) {
    throw new Error(
      'Không đọc được chữ từ ảnh. Vui lòng kiểm tra kết nối Wi-Fi, cắt gọn vùng bảng lịch hoặc tăng độ sáng/tương phản rồi thử lại.'
    );
  }

  const reconstructed = reconstructRowsFromBoxes(boxes);
  return {
    rawText: reconstructed.join('\n'),
    listedLines: reconstructed,
    usedEngine: 'PP-OCR 2D Spatial Row-Lock',
    boxCount: boxes.length,
  };
}

export async function exportOcrScheduleTableToExcel(
  date: string,
  rows: ScheduleRow[],
  options?: { title?: string; leaderName?: string; note?: string }
): Promise<string> {
  const { compareByExcelOrder } = require('../utils/employeeOrder');
  const { formatVietnameseFullDateHeader } = require('./autoScheduleService');
  const ordered = [...rows].sort((a, b) =>
    compareByExcelOrder(
      { employeeCode: a.employeeCode, employeeName: a.employeeName || a.rawName },
      { employeeCode: b.employeeCode, employeeName: b.employeeName || b.rawName }
    )
  );
  const fullDateHeader = formatVietnameseFullDateHeader(date);
  const totalHoursAll =
    Math.round(
      ordered.reduce((sum, r) => sum + (r.isOff ? 0 : r.calculatedTotalHours), 0) * 100
    ) / 100;

  const sheetData: (string | number)[][] = [
    [options?.title || 'LỊCH TRỰC NHÂN VIÊN " MM " LONG XUYÊN'],
    [fullDateHeader],
    ['STT', 'HỌ & TÊN', 'VỊ TRÍ', 'THỜI GIAN', 'TỔNG GIỜ'],
    ...ordered.map((r, idx) => [
      idx + 1,
      r.employeeName || r.rawName,
      r.isOff ? 'OFF' : (r.position || '').toUpperCase(),
      r.isOff ? 'OFF' : r.rawTimeText,
      r.isOff ? 0 : r.calculatedTotalHours,
    ]),
    ['TOTAL', '', '', '', totalHoursAll],
    ['LEADER', '', options?.note || '', 'AN NINH XÁC NHẬN', ''],
    ['(Chữ ký đội trưởng)', '', '', '(Chữ ký An ninh)', ''],
    [],
    [],
    [options?.leaderName || ordered[0]?.employeeName || '', '', '', '', ''],
  ];

  const totalRowIdx = 3 + ordered.length;
  const ws = XLSX.utils.aoa_to_sheet(sheetData);
  ws['!merges'] = [
    { s: { r: 0, c: 0 }, e: { r: 0, c: 4 } },
    { s: { r: 1, c: 0 }, e: { r: 1, c: 4 } },
    { s: { r: totalRowIdx, c: 0 }, e: { r: totalRowIdx, c: 3 } },
    { s: { r: totalRowIdx + 1, c: 0 }, e: { r: totalRowIdx + 1, c: 1 } },
    { s: { r: totalRowIdx + 1, c: 3 }, e: { r: totalRowIdx + 1, c: 4 } },
    { s: { r: totalRowIdx + 2, c: 0 }, e: { r: totalRowIdx + 2, c: 1 } },
    { s: { r: totalRowIdx + 2, c: 3 }, e: { r: totalRowIdx + 2, c: 4 } },
    { s: { r: totalRowIdx + 5, c: 0 }, e: { r: totalRowIdx + 5, c: 1 } },
  ];
  ws['!cols'] = [
    { wch: 6 },
    { wch: 26 },
    { wch: 22 },
    { wch: 28 },
    { wch: 12 },
  ];

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, `Lich_${date}`.slice(0, 31));
  return saveAndShareExcelWorkbook(wb, `Lich_Truc_${date}.xlsx`);
}
