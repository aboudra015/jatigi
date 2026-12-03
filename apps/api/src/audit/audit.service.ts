import { Injectable } from '@nestjs/common';
import { PoolClient } from 'pg';

/** Écrit dans le journal d'audit, dans la transaction de l'opération auditée. */
@Injectable()
export class AuditService {
  async record(
    client: PoolClient,
    entry: { institutionId: string; actor: string; action: string; entity: string; entityId?: string; details?: object },
  ): Promise<void> {
    await client.query(
      `INSERT INTO audit_log (institution_id, actor, action, entity, entity_id, details)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [entry.institutionId, entry.actor, entry.action, entry.entity, entry.entityId ?? null, JSON.stringify(entry.details ?? {})],
    );
  }
}
