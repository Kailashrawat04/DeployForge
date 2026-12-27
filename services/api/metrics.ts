import { Gauge } from 'prom-client'
import { db, one } from '../../lib/common.ts'
// Private aggregate series. Do not make tenant or deployment IDs Prometheus labels.
const stats = new Gauge({
  name: 'forge_release',
  help: 'Release control plane totals and current values',
  labelNames: ['measure'],
  async collect() {
    try {
      const row = await one(
        db,
        `SELECT
  count(*) FILTER(WHERE status='queued') queued,
  coalesce(max(extract(epoch FROM (now()-created))) FILTER(WHERE status='queued'),0) queue_age_seconds,
  count(*) FILTER(WHERE status='building' AND lease<now()) expired_leases,
  count(*) FILTER(WHERE status='failed') failures,
  count(*) FILTER(WHERE status='superseded') stale,
  (SELECT coalesce(sum(bytes),0) FROM images) image_bytes,
  (SELECT count(*) FROM environments WHERE health='degraded') degraded,
  (SELECT count(*) FROM audit WHERE action='promotion rejected') rejected,
  coalesce(max(extract(epoch FROM (finished-created))) FILTER(WHERE kind='rollback' AND status='ready' AND finished>now()-interval '1 hour'),0) rollback_max_seconds
 FROM releases`
      )
      for (const [measure, n] of Object.entries(row)) stats.set({ measure }, Number(n))
      stats.set({ measure: 'database_up' }, 1)
    } catch {
      stats.set({ measure: 'database_up' }, 0)
    }
  },
})
