import { trace, context, TraceFlags, SpanStatusCode } from '@opentelemetry/api'
// A job can outlive its HTTP request. Correlate stages with an OTel link.
export function stage(name: string, traceId: string, job: string, parentSpanId?: string) {
  const links =
    /^[a-f0-9]{32}$/.test(traceId) && parentSpanId && /^[a-f0-9]{16}$/.test(parentSpanId)
      ? [{ context: { traceId, spanId: parentSpanId, traceFlags: TraceFlags.SAMPLED } }]
      : []
  const span = trace
    .getTracer('deployforge')
    .startSpan(
      name,
      { attributes: { 'release.id': job, 'release.trace': traceId }, links },
      context.active()
    )
  const start = performance.now()
  return (failed = false) => {
    if (failed) span.setStatus({ code: SpanStatusCode.ERROR })
    span.end()
    console.info(
      JSON.stringify({
        service: name,
        at: new Date().toISOString(),
        trace: traceId,
        job,
        failed,
        durationMs: Math.round(performance.now() - start),
      })
    )
  }
}
