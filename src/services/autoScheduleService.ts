import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  EmployeeProfile,
  ScheduleRow,
  SeasonalRegistration,
} from '../types/models';
import { generateId } from '../utils/crypto';
import { compareByExcelOrder } from '../utils/employeeOrder';
import { parseTimeToMinutes } from '../utils/time';
import { validateScheduleRow } from './ocrService';

const PRESETS_STORAGE_KEY = '@staffflow_auto_schedule_presets_v2';

export interface AutoShiftSlot {
  id: string;
  position: string;
  timeText: string;            // e.g. "04:00 - 11:00" or "06:00 - 22:00"
  splitCount: number;          // 1, 2, or 3 people sharing this position's coverage window
  defaultEmployeeIds?: string[]; // Default employees pinned to this fixed position/shift
}

export interface FixedAssignment {
  id: string;
  employeeId: string;
  position: string;
  timeText: string; // e.g. "04:00 - 11:00" or "OFF"
  isOff: boolean;
}

export interface AutoSchedulePresets {
  slots: AutoShiftSlot[];
  fixedAssignments: FixedAssignment[];
  allowSplitShifts: boolean;
  enableRotation: boolean;
  defaultShiftTime: string;
}

export async function loadAutoSchedulePresets(): Promise<AutoSchedulePresets | null> {
  try {
    const raw = await AsyncStorage.getItem(PRESETS_STORAGE_KEY);
    if (!raw) return null;
    return JSON.parse(raw) as AutoSchedulePresets;
  } catch {
    return null;
  }
}

export async function saveAutoSchedulePresets(presets: AutoSchedulePresets): Promise<void> {
  try {
    await AsyncStorage.setItem(PRESETS_STORAGE_KEY, JSON.stringify(presets));
  } catch {
    // Non-blocking
  }
}

function normPos(p: string): string {
  return p
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toLowerCase()
    .trim();
}

export function extractEmployeePositions(emp: EmployeeProfile): string[] {
  return (emp.position || '')
    .split(/[,;/]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

export function formatVietnameseFullDateHeader(yyyyMmDd: string): string {
  const [y, m, d] = yyyyMmDd.split('-').map(Number);
  const dt = new Date(Date.UTC(y || 2026, (m || 1) - 1, d || 1));
  const weekdays = [
    'CHỦ NHẬT',
    'THỨ HAI',
    'THỨ BA',
    'THỨ TƯ',
    'THỨ NĂM',
    'THỨ SÁU',
    'THỨ BẢY',
  ];
  const wd = weekdays[dt.getUTCDay()] || 'NGÀY';
  return `${wd}, NGÀY ${String(d || 1).padStart(2, '0')} THÁNG ${String(m || 1).padStart(2, '0')} NĂM ${y || 2026}`;
}

function minutesToHHmm(totalMins: number): string {
  const wrapped = ((totalMins % 1440) + 1440) % 1440;
  const h = Math.floor(wrapped / 60);
  const m = wrapped % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

interface TimeInterval {
  startM: number;
  endM: number; // May exceed 1440 for overnight
  minutes: number;
}

function parseSingleInterval(timeText: string): TimeInterval | null {
  const match = timeText.trim().match(/(\d{1,2}[:hH]\d{2})\s*[-–—~to]+\s*(\d{1,2}[:hH]\d{2})/i);
  if (!match) return null;
  const s = parseTimeToMinutes(match[1]);
  const e = parseTimeToMinutes(match[2]);
  if (s === null || e === null) return null;
  const endM = e <= s ? e + 1440 : e;
  return { startM: s, endM, minutes: endM - s };
}

function intervalsOverlap(a: TimeInterval, b: TimeInterval): boolean {
  return a.startM < b.endM && b.startM < a.endM;
}

/**
 * Splits a coverage window (e.g. "06:00 - 22:00") into `splitCount` balanced sub-shifts.
 */
export function splitTimeRangeEvenly(rawTime: string, splitCount: number): string[] {
  const count = Math.max(1, Math.min(4, Math.round(splitCount || 1)));
  if (count === 1) return [rawTime.trim()];

  const iv = parseSingleInterval(rawTime);
  if (!iv) return Array.from({ length: count }, () => rawTime.trim());

  const totalDur = iv.minutes;
  const rawStep = totalDur / count;
  const step = totalDur >= 180 ? Math.round(rawStep / 30) * 30 : Math.round(rawStep / 15) * 15;

  const segments: string[] = [];
  let cursor = iv.startM;
  for (let i = 0; i < count; i++) {
    const nextCursor = i === count - 1 ? iv.startM + totalDur : cursor + step;
    segments.push(`${minutesToHHmm(cursor)} - ${minutesToHHmm(nextCursor)}`);
    cursor = nextCursor;
  }
  return segments;
}

export function buildDefaultShiftSlots(employees: EmployeeProfile[]): AutoShiftSlot[] {
  const seen = new Map<string, string>();
  employees
    .filter((e) => e.role !== 'manager')
    .forEach((e) => {
      extractEmployeePositions(e).forEach((pos) => {
        const key = normPos(pos);
        if (key && !seen.has(key)) seen.set(key, pos);
      });
    });

  const positions = Array.from(seen.values());
  if (positions.length === 0) {
    return [
      { id: 'slot_1', position: 'FRESH', timeText: '04:00 - 11:00', splitCount: 1, defaultEmployeeIds: [] },
      { id: 'slot_2', position: 'DELI', timeText: '04:00 - 12:00', splitCount: 1, defaultEmployeeIds: [] },
      { id: 'slot_3', position: 'BÃI XE', timeText: '06:00 - 22:00', splitCount: 2, defaultEmployeeIds: [] },
    ];
  }

  return positions.map((pos, idx) => ({
    id: `slot_${idx + 1}`,
    position: pos.toUpperCase(),
    timeText: '06:00 - 22:00',
    splitCount: 2,
    defaultEmployeeIds: [],
  }));
}

function rotateArray<T>(arr: T[], offset: number): T[] {
  if (arr.length <= 1) return arr;
  const shift = ((offset % arr.length) + arr.length) % arr.length;
  return [...arr.slice(shift), ...arr.slice(0, shift)];
}

/**
 * Advanced Auto-Scheduler v2:
 * - Fixed positions with default employees (e.g. FRESH 04:00-11:00, DELI 04:00-12:00)
 * - Fixed assignments (employee + position + time / OFF)
 * - Daily shift rotation (xoay ca) based on date seed
 * - Split shifts (ca gãy) when needed to guarantee 100% coverage of all positions/hours
 * - Only leaves a slot uncovered when NO active employee can cover it without overlap or exceeding max daily hours (12h)
 */
export function autoGenerateDailySchedule(params: {
  date: string;
  employees: EmployeeProfile[];
  seasonalRegs: SeasonalRegistration[];
  slots: AutoShiftSlot[];
  fixedAssignments?: FixedAssignment[];
  defaultShiftTime?: string;
  allowSplitShifts?: boolean;
  enableRotation?: boolean;
}): { rows: ScheduleRow[]; uncoveredNotes: string[] } {
  const allowSplitShifts = params.allowSplitShifts !== false;
  const enableRotation = params.enableRotation !== false;
  const MAX_DAILY_MINUTES = 12 * 60; // 12h cap for split shifts

  const activeEmps = params.employees
    .filter((e) => e.status !== 'locked')
    .sort(compareByExcelOrder);

  const daySeed = Number(params.date.replace(/\D/g, '')) || 1;
  const regByEmpId = new Map(params.seasonalRegs.map((r) => [r.employeeId, r]));

  interface AssignedSegment {
    position: string;
    timeText: string;
    interval: TimeInterval | null;
  }

  const empSegments = new Map<string, AssignedSegment[]>();
  const offEmpIds = new Set<string>();

  const getEmpTotalMinutes = (empId: string): number =>
    (empSegments.get(empId) ?? []).reduce((sum, seg) => sum + (seg.interval?.minutes ?? 0), 0);

  const canTakeSegment = (
    empId: string,
    timeText: string,
    allowSecondShift: boolean
  ): boolean => {
    if (offEmpIds.has(empId)) return false;
    const existing = empSegments.get(empId) ?? [];
    if (existing.length === 0) return true;
    if (!allowSecondShift) return false;
    if (existing.length >= 2) return false; // Max 2 segments (ca gãy) per day

    const nextIv = parseSingleInterval(timeText);
    if (!nextIv) return false;
    for (const seg of existing) {
      if (!seg.interval) return false;
      if (intervalsOverlap(seg.interval, nextIv)) return false;
    }
    return getEmpTotalMinutes(empId) + nextIv.minutes <= MAX_DAILY_MINUTES;
  };

  const assignSegment = (empId: string, position: string, timeText: string) => {
    const existing = empSegments.get(empId) ?? [];
    existing.push({
      position: position.trim().toUpperCase() || 'TRỰC CA',
      timeText: timeText.trim(),
      interval: parseSingleInterval(timeText),
    });
    // Sort chronological order for clean split-shift display
    existing.sort((a, b) => (a.interval?.startM ?? 0) - (b.interval?.startM ?? 0));
    empSegments.set(empId, existing);
  };

  // Expand each slot into individual sub-shifts based on splitCount
  const subShifts: Array<{
    position: string;
    timeText: string;
    defaultEmployeeIds: string[];
    filled: boolean;
  }> = [];

  for (const slot of params.slots) {
    const posClean = slot.position.trim().toUpperCase() || 'TRỰC CA';
    const pieces = splitTimeRangeEvenly(slot.timeText, slot.splitCount);
    pieces.forEach((p) => {
      subShifts.push({
        position: posClean,
        timeText: p,
        defaultEmployeeIds: slot.defaultEmployeeIds ?? [],
        filled: false,
      });
    });
  }

  // Phase 0A: Explicit Fixed Assignments pinned by Manager
  for (const fix of params.fixedAssignments ?? []) {
    if (!fix.employeeId) continue;
    if (fix.isOff) {
      offEmpIds.add(fix.employeeId);
      empSegments.delete(fix.employeeId);
      continue;
    }
    assignSegment(fix.employeeId, fix.position || 'CỐ ĐỊNH', fix.timeText);
    const matchSub = subShifts.find(
      (s) => !s.filled && normPos(s.position) === normPos(fix.position)
    );
    if (matchSub) matchSub.filled = true;
  }

  // Phase 0B: Default Employees pinned directly on Fixed Position Slots (e.g. FRESH 04:00-11:00)
  for (const sub of subShifts) {
    if (sub.filled || sub.defaultEmployeeIds.length === 0) continue;
    const rotatedDefaults = enableRotation
      ? rotateArray(sub.defaultEmployeeIds, daySeed)
      : sub.defaultEmployeeIds;
    const chosenId = rotatedDefaults.find((id) =>
      activeEmps.some((e) => e.id === id) && canTakeSegment(id, sub.timeText, false)
    );
    if (chosenId) {
      assignSegment(chosenId, sub.position, sub.timeText);
      sub.filled = true;
    }
  }

  // Phase 1: Seasonal Employees strictly using their registered availability
  for (const emp of activeEmps.filter((e) => e.isSeasonal)) {
    if (offEmpIds.has(emp.id) || (empSegments.get(emp.id)?.length ?? 0) > 0) continue;
    const reg = regByEmpId.get(emp.id);
    if (!reg || reg.isOff || !reg.timeText.trim() || reg.timeText.toUpperCase() === 'OFF') {
      offEmpIds.add(emp.id);
      continue;
    }
    const empPosNorms = new Set(extractEmployeePositions(emp).map(normPos));
    const matchedSub =
      subShifts.find(
        (s) => !s.filled && (emp.role === 'manager' || empPosNorms.has(normPos(s.position)))
      ) || subShifts.find((s) => !s.filled);
    if (matchedSub) {
      matchedSub.filled = true;
      assignSegment(emp.id, matchedSub.position, reg.timeText);
    } else {
      assignSegment(
        emp.id,
        extractEmployeePositions(emp)[0] || emp.position || 'THỜI VỤ',
        reg.timeText
      );
    }
  }

  // Phase 2: Regular Employees matched to allowed positions (with daily shift rotation)
  const regularStaffBase = activeEmps.filter((e) => !e.isSeasonal && e.role !== 'manager');
  const regularStaff = enableRotation
    ? rotateArray(regularStaffBase, daySeed)
    : regularStaffBase;

  for (const sub of subShifts) {
    if (sub.filled) continue;
    const targetNorm = normPos(sub.position);
    const candidate = regularStaff.find(
      (e) =>
        canTakeSegment(e.id, sub.timeText, false) &&
        extractEmployeePositions(e).some((p) => normPos(p) === targetNorm)
    );
    if (candidate) {
      assignSegment(candidate.id, sub.position, sub.timeText);
      sub.filled = true;
    }
  }

  // Phase 3: Managers can cover ANY remaining uncovered sub-shift (with daily rotation)
  const managersBase = activeEmps.filter((e) => !e.isSeasonal && e.role === 'manager');
  const managers = enableRotation ? rotateArray(managersBase, daySeed) : managersBase;

  for (const sub of subShifts) {
    if (sub.filled) continue;
    const mgr = managers.find((m) => canTakeSegment(m.id, sub.timeText, false));
    if (mgr) {
      assignSegment(mgr.id, sub.position, sub.timeText);
      sub.filled = true;
    }
  }

  // Phase 4: Any still-unassigned regular staff covers remaining open positions (cross-position rotation)
  for (const sub of subShifts) {
    if (sub.filled) continue;
    const candidate = regularStaff.find((e) => canTakeSegment(e.id, sub.timeText, false));
    if (candidate) {
      assignSegment(candidate.id, sub.position, sub.timeText);
      sub.filled = true;
    }
  }

  // Phase 5: Split-Shift (Ca gãy) guaranteed coverage — only leave uncovered if truly nobody can cover without overlap
  if (allowSplitShifts) {
    const allEligibleForSplit = [...regularStaff, ...managers];
    for (const sub of subShifts) {
      if (sub.filled) continue;
      const targetNorm = normPos(sub.position);
      // Prefer employee who knows the position and has the fewest total minutes so far
      const candidates = allEligibleForSplit
        .filter((e) => canTakeSegment(e.id, sub.timeText, true))
        .sort((a, b) => {
          const aMatch = extractEmployeePositions(a).some((p) => normPos(p) === targetNorm) ? 0 : 1;
          const bMatch = extractEmployeePositions(b).some((p) => normPos(p) === targetNorm) ? 0 : 1;
          if (aMatch !== bMatch) return aMatch - bMatch;
          return getEmpTotalMinutes(a.id) - getEmpTotalMinutes(b.id);
        });

      if (candidates.length > 0) {
        assignSegment(candidates[0].id, sub.position, sub.timeText);
        sub.filled = true;
      }
    }
  }

  // Phase 6: Remaining unassigned staff marked OFF (or default shift if provided)
  const fallback = params.defaultShiftTime?.trim();
  for (const emp of activeEmps) {
    if (offEmpIds.has(emp.id) || (empSegments.get(emp.id)?.length ?? 0) > 0) continue;
    if (fallback && fallback.toUpperCase() !== 'OFF') {
      const primaryPos = (extractEmployeePositions(emp)[0] || emp.position || 'TRỰC CA').toUpperCase();
      assignSegment(emp.id, primaryPos, fallback);
    } else {
      offEmpIds.add(emp.id);
    }
  }

  const uncoveredNotes = subShifts
    .filter((s) => !s.filled)
    .map((s) => `THIẾU VỊ TRÍ ${s.position}: (${s.timeText})`);

  const rows = activeEmps.map((emp, idx) => {
    const segs = empSegments.get(emp.id) ?? [];
    const isOff = offEmpIds.has(emp.id) || segs.length === 0;
    const uniquePositions = Array.from(new Set(segs.map((s) => s.position)));
    const combinedPosition = isOff ? 'OFF' : uniquePositions.join(' / ');
    const combinedTimeText = isOff ? 'OFF' : segs.map((s) => s.timeText).join(' & ');

    return validateScheduleRow(
      {
        id: generateId('row'),
        scheduleId: params.date,
        date: params.date,
        stt: idx + 1,
        rawName: emp.fullName,
        employeeId: emp.id,
        employeeCode: emp.employeeCode,
        employeeName: emp.fullName,
        position: combinedPosition,
        rawTimeText: combinedTimeText,
        ocrTotalHours: null,
        isOff,
        matchedConfidence: 'exact',
      },
      activeEmps
    );
  });

  return { rows, uncoveredNotes };
}
