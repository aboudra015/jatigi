import { Injectable } from '@nestjs/common';
import { DbService } from '../db/db.service';

export interface Institution {
  id: string;
  code: string;
  name: string;
  kind: string;
  country: string;
  sib_type: string | null;
}

@Injectable()
export class InstitutionsService {
  constructor(private readonly db: DbService) {}

  async findByCode(code: string): Promise<Institution | undefined> {
    const rows = await this.db.query<Institution>(
      'SELECT id, code, name, kind, country, sib_type FROM institutions WHERE code = $1',
      [code],
    );
    return rows[0];
  }
}
