/**
 * Transformation d'une ligne de fichier SIB en champs Jatigi.
 * Tout est déclaratif : brancher un nouveau SIB revient à écrire un DatasetMapping, pas du code.
 */
import { parse } from 'csv-parse/sync';

export type Dataset = 'customers' | 'accounts' | 'arrears';
export const DATASETS: Dataset[] = ['customers', 'accounts', 'arrears'];

export type Transform = 'trim' | 'upper' | 'lower' | 'date_dmy' | 'date_iso' | 'decimal_fr' | 'decimal' | 'integer' | 'phone' | 'email';

export interface FieldRule {
  /** Nom de la colonne dans le fichier source. */
  column: string;
  required?: boolean;
  transforms?: Transform[];
  /** Table de correspondance des codes SIB vers les valeurs Jatigi (ex. P → PERSON). */
  values?: Record<string, string>;
  /** Valeur utilisée quand la colonne est vide. */
  default?: string;
}

export interface DatasetMapping {
  delimiter: string;
  encoding: 'utf8' | 'latin1';
  /** Indicatif pays ajouté aux numéros nationaux (223 pour le Mali). */
  defaultDialCode?: string;
  fields: Record<string, FieldRule>;
}

export interface ConnectorDefinition {
  id: string;
  label: string;
  datasets: Partial<Record<Dataset, DatasetMapping>>;
}

export type MappedRow = Record<string, string | null>;

export interface ParsedFile {
  rows: { line: number; value: MappedRow }[];
  errors: { line: number; message: string }[];
  total: number;
}

export class FileFormatError extends Error {}

const NBSP = /[\s  ]/g;

function isRealDate(y: number, m: number, d: number): boolean {
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

export function applyTransform(value: string, t: Transform, mapping: Pick<DatasetMapping, 'defaultDialCode'>): string {
  switch (t) {
    case 'trim':
      return value.trim();
    case 'upper':
      return value.toUpperCase();
    case 'lower':
      return value.toLowerCase();
    case 'date_dmy': {
      const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(value);
      if (!m || !isRealDate(+m[3], +m[2], +m[1])) throw new Error(`date invalide « ${value} » (attendu JJ/MM/AAAA)`);
      return `${m[3]}-${m[2]}-${m[1]}`;
    }
    case 'date_iso': {
      const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
      if (!m || !isRealDate(+m[1], +m[2], +m[3])) throw new Error(`date invalide « ${value} » (attendu AAAA-MM-JJ)`);
      return value;
    }
    case 'decimal_fr': {
      const v = value.replace(NBSP, '').replace(',', '.');
      if (!/^-?\d+(\.\d+)?$/.test(v)) throw new Error(`montant invalide « ${value} »`);
      return v;
    }
    case 'integer':
      if (!/^\d+$/.test(value)) throw new Error(`nombre entier invalide « ${value} »`);
      return value;
    case 'decimal':
      if (!/^-?\d+(\.\d+)?$/.test(value)) throw new Error(`montant invalide « ${value} »`);
      return value;
    case 'phone': {
      let digits = value.replace(/[\s.\-()]/g, '');
      if (digits.startsWith('00')) digits = '+' + digits.slice(2);
      if (digits.startsWith('+')) {
        if (!/^\+\d{8,15}$/.test(digits)) throw new Error(`téléphone invalide « ${value} »`);
        return digits;
      }
      const code = mapping.defaultDialCode;
      if (code && digits.startsWith(code) && digits.length === code.length + 8) return '+' + digits;
      if (code && /^\d{8}$/.test(digits)) return `+${code}${digits}`;
      throw new Error(`téléphone invalide « ${value} »`);
    }
    case 'email':
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) throw new Error(`e-mail invalide « ${value} »`);
      return value.toLowerCase();
  }
}

/** Applique les règles d'un DatasetMapping à une ligne brute. Retourne la valeur ou la liste des erreurs. */
export function mapRecord(raw: Record<string, string>, mapping: DatasetMapping): { value?: MappedRow; errors: string[] } {
  const value: MappedRow = {};
  const errors: string[] = [];
  for (const [field, rule] of Object.entries(mapping.fields)) {
    let v: string | null = (raw[rule.column] ?? '').trim();
    if (v === '') v = rule.default ?? null;
    if (v === null) {
      if (rule.required) errors.push(`${rule.column} : valeur obligatoire manquante`);
      value[field] = null;
      continue;
    }
    try {
      for (const t of rule.transforms ?? []) v = applyTransform(v, t, mapping);
      if (rule.values) {
        const mapped: string | undefined = rule.values[v];
        if (mapped === undefined) throw new Error(`code inconnu « ${v} » (attendu : ${Object.keys(rule.values).join(', ')})`);
        v = mapped;
      }
      value[field] = v;
    } catch (e) {
      errors.push(`${rule.column} : ${(e as Error).message}`);
    }
  }
  return errors.length ? { errors } : { value, errors };
}

/** Lit un fichier délimité complet. Une erreur de structure (colonnes manquantes) bloque tout le fichier. */
export function parseFile(content: Buffer, mapping: DatasetMapping): ParsedFile {
  const text = content.toString(mapping.encoding);
  let records: Record<string, string>[];
  try {
    records = parse(text, {
      delimiter: mapping.delimiter,
      columns: (header: string[]) => header.map((h) => h.trim()),
      bom: true,
      skip_empty_lines: true,
      relax_quotes: true,
    });
  } catch (e) {
    throw new FileFormatError(`Fichier illisible : ${(e as Error).message}`);
  }
  const headerText = text.replace(/^﻿/, '').split(/\r?\n/, 1)[0] ?? '';
  const headers = new Set(headerText.split(mapping.delimiter).map((h) => h.trim().replace(/^"|"$/g, '')));
  const missing = Object.values(mapping.fields)
    .map((r) => r.column)
    .filter((c) => !headers.has(c));
  if (missing.length) throw new FileFormatError(`Colonnes absentes du fichier : ${missing.join(', ')}`);

  const result: ParsedFile = { rows: [], errors: [], total: records.length };
  records.forEach((raw, i) => {
    const line = i + 2; // ligne 1 = en-tête
    const { value, errors } = mapRecord(raw, mapping);
    if (value) result.rows.push({ line, value });
    else result.errors.push({ line, message: errors.join(' ; ') });
  });
  return result;
}
