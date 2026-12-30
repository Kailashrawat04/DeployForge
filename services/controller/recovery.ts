import { randomUUID } from 'node:crypto'
import { type DB, log, one, random } from '../../lib/common.ts'
import { audit } from '../../lib/state.ts'
import { verified } from '../../lib/image.ts'

// Caller holds the environment lock. Count spaced, direct app failures only.
// A gateway or registry outage must never start a chain of image switches.
export async function recordHealth(c: DB, e: any, healthy: boolean) {
  if (!e.auto_rollback || !e.active || e.closed || e.intent) return false
  const sample = await one(
    c,
    `UPDATE environments SET last_check=clock_timestamp(),
 bad_checks=CASE WHEN $2 THEN 0 ELSE least(bad_checks+1,3) END,
 health=CASE WHEN $2 THEN health ELSE 'degraded' END
 WHERE id=$1 AND (last_check IS NULL OR last_check<=now()-interval '3 seconds') RETURNING bad_checks`,
    [e.id, healthy]
  )
  if (healthy) return false
  if (!sample || sample.bad_checks < 3 || !e.compatible) return true
  const retained = await one(
    c,
    `SELECT old.id,old.digest,old.sha,old.revision,img.proof,img.report,img.project,img.bytes
 FROM releases live JOIN releases old ON old.env=live.env AND old.generation<live.generation
 JOIN images img ON img.project=$2 AND img.digest=old.digest AND img.sha=old.sha
 WHERE live.id=$1 AND live.actor<>'auto-recovery'
 AND old.digest<>live.digest AND old.status='ready'
 AND NOT EXISTS(SELECT 1 FROM releases WHERE env=live.env AND status IN ('queued','building','checking','switching'))
 AND NOT EXISTS(SELECT 1 FROM releases WHERE parent=live.id AND actor='auto-recovery')
 AND NOT EXISTS(SELECT 1 FROM releases b JOIN releases failed ON failed.id=b.parent
   WHERE b.actor='auto-recovery' AND b.env=live.env AND failed.digest=old.digest)
 ORDER BY old.generation DESC LIMIT 1`,
    [e.active, e.project]
  )
  if (!retained || !verified(retained)) return true
  const id = randomUUID(),
    trace = random().slice(0, 32)
  await c.query(
    `INSERT INTO releases(id,env,generation,actor,kind,parent,revision,sha,status,digest,trace)
 VALUES($1,$2,$3,'auto-recovery','rollback',$4,$5,$6,'checking',$7,$8)`,
    [id, e.id, e.desired + 1, e.active, retained.revision, retained.sha, retained.digest, trace]
  )
  await c.query('UPDATE environments SET desired=desired+1 WHERE id=$1', [e.id])
  await log(c, id, 'Automatic rollback after three failed health checks. Build skipped.')
  await audit(c, { id: 'controller', org: e.org }, 'automatic rollback', trace, id)
  return true
}
