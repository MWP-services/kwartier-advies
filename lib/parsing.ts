import Papa from 'papaparse';
import * as XLSX from 'xlsx';
import type { IntervalRecord } from './calculations';
import { parseTimestamp } from './datetime';

export interface ColumnMapping {
  timestamp: string;
  consumptionKwh: string;
  importKwh?: string;
  exportKwh?: string;
  pvKwh?: string;
}

export interface ParseResult {
  rows: Record<string, unknown>[];
  headers: string[];
}

export function parseCsv(content: string): ParseResult {
  const parsed = Papa.parse<Record<string, unknown>>(content, {
    header: true,
    skipEmptyLines: true
  });

  if (parsed.errors.length > 0) {
    throw new Error(`CSV parsing failed: ${parsed.errors[0].message}`);
  }

  const headers = parsed.meta.fields ?? [];
  return { rows: parsed.data, headers };
}

export function parseXlsx(arrayBuffer: ArrayBuffer): ParseResult {
  const workbook = XLSX.read(arrayBuffer, { type: 'array' });
  let bestRows: Record<string, unknown>[] = [];
  let bestHeaders: string[] = [];
  let bestScore = -1;

  workbook.SheetNames.forEach((sheetName) => {
    const sheet = workbook.Sheets[sheetName];
    const rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, { defval: null });
    const headers = rows.length > 0 ? Object.keys(rows[0]) : [];
    const score = headers.length * 1000 + rows.length;

    if (score > bestScore) {
      bestRows = rows;
      bestHeaders = headers;
      bestScore = score;
    }
  });

  return { rows: bestRows, headers: bestHeaders };
}

function normalizeHeader(header: string): string {
  return header
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '');
}

const TIMESTAMP_HEADER_CANDIDATES = [
  'timestamp',
  'datetime',
  'date',
  'date time',
  'date/time',
  'tijdstip',
  'tijd',
  'datum',
  'datum tijd',
  'datum tijd tot',
  'datumtijdtot',
  'van',
  'tot',
  'date_time',
  'meter_datetime'
];

const CONSUMPTION_HEADER_CANDIDATES = [
  'consumption_kwh',
  'verbruik_kwh',
  'afname_kwh',
  'load_kwh',
  'consumption',
  'verbruik',
  'verbruik (kwh)',
  'load'
];

const IMPORT_HEADER_CANDIDATES = [
  'import_kwh', 'grid_import_kwh', 'net_import_kwh', 'afname_kwh', 'afname', 'netafname', 'netafname_kwh', 'p1_import_kwh'
];

const TOTAL_CONSUMPTION_HEADER_CANDIDATES = [
  'total_consumption_kwh', 'total_usage_kwh', 'totaalverbruik_kwh', 'totaal_verbruik_kwh', 'load_kwh', 'load'
];

const EXPORT_HEADER_CANDIDATES = [
  'export_kwh',
  'teruglevering_kwh',
  'injectie_kwh',
  'export',
  'teruglever_kwh',
  'teruglevering',
  'teruglevering (kwh)',
  'injectie'
  , 'p1_export_kwh', 'grid_export_kwh', 'net_export_kwh', 'netto_teruglevering_kwh'
];

const PV_HEADER_CANDIDATES = [
  'pv_kwh',
  'opwek_kwh',
  'productie_kwh',
  'solar_kwh',
  'pv',
  'generation_kwh',
  'opbrengst_kwh',
  'opwek',
  'productie'
  , 'pv_opwek_kwh', 'pv_generation_kwh'
];

function matchesAnyHeaderCandidate(header: string, candidates: string[]): boolean {
  const normalized = normalizeHeader(header);
  return candidates.some((candidate) => normalizeHeader(candidate) === normalized);
}

export function isLikelyPvHeader(header: string): boolean {
  return matchesAnyHeaderCandidate(header, PV_HEADER_CANDIDATES);
}

export function hasLikelyPvHeader(headers: string[]): boolean {
  return headers.some((header) => isLikelyPvHeader(header));
}

export function autoDetectColumns(headers: string[]): ColumnMapping | null {
  const lookup = new Map(headers.map((header) => [normalizeHeader(header), header]));
  const findHeader = (candidates: string[]): string | undefined =>
    candidates.map((candidate) => lookup.get(normalizeHeader(candidate))).find((value) => value != null);

  const timestamp = findHeader(TIMESTAMP_HEADER_CANDIDATES);
  const importKwh = findHeader(IMPORT_HEADER_CANDIDATES);
  const consumptionKwh =
    findHeader(TOTAL_CONSUMPTION_HEADER_CANDIDATES) ??
    findHeader(CONSUMPTION_HEADER_CANDIDATES) ??
    importKwh;

  if (!timestamp || !consumptionKwh) {
    return null;
  }

  return {
    timestamp,
    consumptionKwh,
    ...(importKwh ? { importKwh } : {}),
    exportKwh: findHeader(EXPORT_HEADER_CANDIDATES),
    pvKwh: findHeader(PV_HEADER_CANDIDATES)
  };
}

function parseNumericCell(value: unknown): number {
  if (typeof value === 'number') return value;
  if (typeof value !== 'string') return Number(value);

  const trimmed = value.trim();
  if (!trimmed) return Number.NaN;

  const compact = trimmed.replace(/[\s\u00a0\u202f]/g, '');
  const lastDot = compact.lastIndexOf('.');
  const lastComma = compact.lastIndexOf(',');

  // When both separators appear, the last one is the decimal separator.
  if (lastDot >= 0 && lastComma >= 0) {
    const decimalSeparator = lastDot > lastComma ? '.' : ',';
    const groupingSeparator = decimalSeparator === '.' ? ',' : '.';
    return Number(compact.split(groupingSeparator).join('').replace(decimalSeparator, '.'));
  }

  // A single separator is decimal, including when exactly three digits follow it
  // (for example 0,250 or 0.125). Repeated separators are treated as grouping.
  const separator = lastDot >= 0 ? '.' : lastComma >= 0 ? ',' : undefined;
  if (!separator) return Number(compact);

  const count = compact.split(separator).length - 1;
  if (count > 1) return Number(compact.split(separator).join(''));
  return Number(compact.replace(separator, '.'));
}

export function mapRows(rows: Record<string, unknown>[], mapping: ColumnMapping): IntervalRecord[] {
  const mapped: IntervalRecord[] = [];

  rows.forEach((row) => {
    const timestampRaw = row[mapping.timestamp];
    const consumptionRaw = row[mapping.consumptionKwh];
    const importRaw = mapping.importKwh ? row[mapping.importKwh] : undefined;
    const exportRaw = mapping.exportKwh ? row[mapping.exportKwh] : undefined;
    const pvRaw = mapping.pvKwh ? row[mapping.pvKwh] : undefined;

    const timestamp = parseTimestamp(timestampRaw);
    let consumptionKwh = parseNumericCell(consumptionRaw);
    const importKwh = importRaw == null ? Number.NaN : parseNumericCell(importRaw);
    const exportKwh = exportRaw == null ? Number.NaN : parseNumericCell(exportRaw);
    const pvKwh = pvRaw == null ? Number.NaN : parseNumericCell(pvRaw);

    // If the detected consumption column is the P1 import column, derive total
    // load from the measured grid balance and PV production.
    if (mapping.importKwh === mapping.consumptionKwh && !Number.isNaN(pvKwh)) {
      consumptionKwh = (Number.isNaN(importKwh) ? 0 : importKwh) + pvKwh - (Number.isNaN(exportKwh) ? 0 : exportKwh);
    }

    if (Number.isNaN(timestamp.getTime()) || Number.isNaN(consumptionKwh)) {
      return;
    }

    mapped.push({
      timestamp: timestamp.toISOString(),
      consumptionKwh,
      ...(Number.isNaN(importKwh) ? {} : { importKwh }),
      exportKwh: Number.isNaN(exportKwh) ? undefined : exportKwh,
      pvKwh: Number.isNaN(pvKwh) ? undefined : pvKwh
    });
  });

  return mapped.sort((a, b) => a.timestamp.localeCompare(b.timestamp));
}
