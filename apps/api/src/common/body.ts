import { BadRequestException } from '@nestjs/common';

/** Lecture stricte du corps des requêtes : un champ invalide renvoie un 400 qui le nomme. */
export class Body {
  constructor(private readonly raw: unknown) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new BadRequestException('Corps JSON attendu.');
  }

  private get(name: string): unknown {
    return (this.raw as Record<string, unknown>)[name];
  }

  string(name: string, max = 2000): string {
    const v = this.get(name);
    if (typeof v !== 'string' || !v.trim()) throw new BadRequestException(`« ${name} » est obligatoire.`);
    if (v.length > max) throw new BadRequestException(`« ${name} » dépasse ${max} caractères.`);
    return v.trim();
  }

  optionalString(name: string, max = 2000): string | null {
    const v = this.get(name);
    if (v === undefined || v === null || (typeof v === 'string' && !v.trim())) return null;
    return this.string(name, max);
  }

  enum<T extends string>(name: string, values: readonly T[]): T {
    const v = this.get(name);
    if (typeof v !== 'string' || !values.includes(v as T)) {
      throw new BadRequestException(`« ${name} » doit valoir : ${values.join(', ')}.`);
    }
    return v as T;
  }

  optionalEnum<T extends string>(name: string, values: readonly T[]): T | null {
    const v = this.get(name);
    return v === undefined || v === null || v === '' ? null : this.enum(name, values);
  }

  boolean(name: string): boolean {
    const v = this.get(name);
    if (typeof v !== 'boolean') throw new BadRequestException(`« ${name} » doit être vrai ou faux.`);
    return v;
  }

  optionalNumber(name: string, min: number, max: number): number | null {
    const v = this.get(name);
    if (v === undefined || v === null || v === '') return null;
    const n = typeof v === 'number' ? v : Number(v);
    if (!Number.isFinite(n) || n < min || n > max) throw new BadRequestException(`« ${name} » doit être un nombre entre ${min} et ${max}.`);
    return n;
  }

  optionalDate(name: string): string | null {
    const v = this.get(name);
    if (v === undefined || v === null || v === '') return null;
    if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v) || Number.isNaN(Date.parse(v))) {
      throw new BadRequestException(`« ${name} » doit être une date AAAA-MM-JJ.`);
    }
    return v;
  }
}

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
