import { EmployeeProfile } from '../types/models';

/**
 * Canonical employee order from `Mau_Nhap_Tai_Khoan_Hang_Loat.xlsx`:
 * QL001 -> QL002 -> NV001 -> QL003 -> NV002 -> QL004 -> NV003 -> ... -> NV011.
 * Used as fallback order when an account doesn't have an explicit `sortOrder` field yet.
 */
const CANONICAL_CODE_ORDER: Record<string, number> = {
  QL001: 1,
  QL002: 2,
  NV001: 3,
  QL003: 4,
  NV002: 5,
  QL004: 6,
  NV003: 7,
  NV004: 8,
  NV005: 9,
  NV006: 10,
  NV007: 11,
  NV008: 12,
  NV009: 13,
  NV010: 14,
  NV011: 15,
};

function normName(name: string): string {
  return name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

const CANONICAL_NAME_ORDER: Record<string, number> = {
  'cao van nam': 1,
  'pham thi anh thu': 2,
  'nguyen trung thanh': 3,
  'pham thi ngoc diep': 4,
  'le van hao': 5,
  'tran phuoc vinh': 6,
  'dang kim phuong': 7,
  'duong thi nhu y': 8,
  'le van thai': 9,
  'bui thi thuy duong': 10,
  'tu thanh tam': 11,
  'tran phuoc nhon': 12,
  'nguyen ngoc yen vy': 13,
  'nguyen thi my quyen': 14,
  'nguyen minh triet': 15,
};

export function getEmployeeOrderRank(item: {
  employeeCode?: string;
  employeeName?: string;
  fullName?: string;
  sortOrder?: number;
}): number {
  if (typeof item.sortOrder === 'number' && item.sortOrder > 0) {
    return item.sortOrder;
  }
  const code = (item.employeeCode || '').trim().toUpperCase();
  if (code && CANONICAL_CODE_ORDER[code] !== undefined) {
    return CANONICAL_CODE_ORDER[code];
  }
  const name = normName(item.employeeName || item.fullName || '');
  if (name && CANONICAL_NAME_ORDER[name] !== undefined) {
    return CANONICAL_NAME_ORDER[name];
  }
  return 10000;
}

export function compareByExcelOrder(
  a: { employeeCode?: string; employeeName?: string; fullName?: string; sortOrder?: number },
  b: { employeeCode?: string; employeeName?: string; fullName?: string; sortOrder?: number }
): number {
  const rankA = getEmployeeOrderRank(a);
  const rankB = getEmployeeOrderRank(b);
  if (rankA !== rankB) return rankA - rankB;
  const codeA = (a.employeeCode || '').toUpperCase();
  const codeB = (b.employeeCode || '').toUpperCase();
  if (codeA !== codeB) return codeA.localeCompare(codeB);
  return (a.employeeName || a.fullName || '').localeCompare(
    b.employeeName || b.fullName || '',
    'vi'
  );
}

export function buildSortOrderMap(employees: EmployeeProfile[]): Map<string, number> {
  const map = new Map<string, number>();
  employees.forEach((e) => {
    map.set(e.id, getEmployeeOrderRank(e));
  });
  return map;
}
