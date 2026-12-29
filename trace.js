// Keep only an identifier, its provenance and the propagated sampling flag.
// In particular, an SW8 header also contains service, path and host data.
const token = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/
const traceHeaders = new Set([
  'x-trace-id', 'traceparent', 'x-gc-trace-id', 'x-datadog-trace-id', 'x-datadog-sampling-priority',
  'b3', 'x-b3-traceid', 'x-b3-sampled', 'x-b3-flags', 'uber-trace-id', 'sw8'
])

function decimal64(id) {
  return typeof id === 'string' && /^[1-9]\d{0,19}$/.test(id) && BigInt(id) <= 0xffffffffffffffffn
}

function sampled(value) {
  if (value === '1' || value === 'true' || value === 'd') return true
  if (value === '0' || value === 'false') return false
}

export function findTrace(headers = [], source) {
  const fields = new Map()
  for (const { name, value } of headers) {
    const key = name.toLowerCase()
    if (traceHeaders.has(key) && value && value.length <= 8192 && !fields.has(key)) fields.set(key, value.trim())
  }
  if (!fields.size) return
  const result = (name, traceId, traceProtocol, traceSampled) => ({
    traceId, traceSource: source + ' ' + name, traceProtocol,
    ...(typeof traceSampled === 'boolean' && { traceSampled })
  })
  const custom = fields.get('x-trace-id')
  if (custom && token.test(custom)) return result('x-trace-id', custom, 'X-Trace-ID')

  const parent = /^([0-9a-f]{2})-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})(-\S+)?$/.exec(fields.get('traceparent'))
  const gc = fields.get('x-gc-trace-id')
  if (parent && parent[1] !== 'ff' && !(parent[1] === '00' && parent[5]) &&
      !/^0+$/.test(parent[2]) && !/^0+$/.test(parent[3])) {
    const flag = Boolean(parseInt(parent[4], 16) & 1)
    // Some SDKs send both formats. Only associate them if equal.
    if (decimal64(gc) && BigInt('0x' + parent[2]) === BigInt(gc)) {
      return result('x-gc-trace-id', gc, 'W3C 64-bit', flag)
    }
    return result('traceparent', parent[2], 'W3C', flag)
  }
  if (decimal64(gc)) return result('x-gc-trace-id', gc, 'X-GC-Trace-ID')

  const dd = fields.get('x-datadog-trace-id')
  if (decimal64(dd)) {
    const priority = fields.get('x-datadog-sampling-priority')
    return result('x-datadog-trace-id', dd, 'DDTrace',
      ['-1', '0', '1', '2'].includes(priority) ? Number(priority) > 0 : undefined)
  }

  const b3 = /^([\da-f]{16}(?:[\da-f]{16})?)-([\da-f]{16})(?:-([01d])(?:-[\da-f]{16})?)?$/i.exec(fields.get('b3'))
  if (b3 && !/^0+$/.test(b3[1]) && !/^0+$/.test(b3[2])) return result('b3', b3[1], 'B3', sampled(b3[3]?.toLowerCase()))
  const multi = fields.get('x-b3-traceid')
  if (/^[\da-f]{16}(?:[\da-f]{16})?$/i.test(multi) && !/^0+$/.test(multi)) {
    const flag = fields.get('x-b3-flags') === '1' || sampled(fields.get('x-b3-sampled')?.toLowerCase())
    return result('x-b3-traceid', multi, 'B3', flag)
  }

  const jaeger = /^([\da-f]{1,32}):([\da-f]{1,16}):[\da-f]{1,16}:([\da-f]{1,2})$/i.exec(fields.get('uber-trace-id'))
  if (jaeger && !/^0+$/.test(jaeger[1]) && !/^0+$/.test(jaeger[2])) {
    return result('uber-trace-id', jaeger[1], 'Jaeger', Boolean(parseInt(jaeger[3], 16) & 1))
  }

  const sw8 = fields.get('sw8')?.split('-')
  if (sw8?.length === 8 && /^[01]$/.test(sw8[0]) && sw8[1].length <= 172 && /^\d+$/.test(sw8[3]) &&
      sw8.every(part => /^[a-zA-Z0-9+/]+={0,2}$/.test(part))) {
    try {
      const id = atob(sw8[1])
      if (token.test(id)) return result('sw8', id, 'SkyWalking', sampled(sw8[0]))
    } catch {}
  }
}

// Older snapshots stored a provider name for this header.
export const protocolLabel = name => name === 'Guance' ? 'X-GC-Trace-ID' : name

// Compute on demand. Never convert opaque IDs or truncate a 128-bit trace.
export function alternateTrace({ traceId, traceProtocol }) {
  if (['W3C 64-bit', 'X-GC-Trace-ID', 'DDTrace'].includes(protocolLabel(traceProtocol)) && decimal64(traceId)) {
    return { base: 16, value: BigInt(traceId).toString(16).padStart(traceProtocol === 'W3C 64-bit' ? 32 : 16, '0') }
  }
  if ((['B3', 'Jaeger'].includes(traceProtocol) && /^[a-f\d]{1,16}$/i.test(traceId)) ||
      (traceProtocol === 'W3C' && /^0{16}[a-f\d]{16}$/i.test(traceId))) {
    return { base: 10, value: BigInt('0x' + traceId).toString() }
  }
}

// Preserve propagation metadata when the server echoes the ID via a less
// specific header. Only W3C 64-bit proves both representations on the wire.
export function mergeTrace(request, response) {
  if (!response) return request
  if (!request) return response
  const dual = request.traceProtocol === 'W3C 64-bit'
  if (request.traceId !== response.traceId && !(dual && alternateTrace(request)?.value === response.traceId)) {
    return response
  }
  const preferSent = request.traceProtocol !== 'X-Trace-ID' &&
    (response.traceProtocol === 'X-Trace-ID' || (dual && ['X-GC-Trace-ID', 'W3C'].includes(protocolLabel(response.traceProtocol))))
  const sampled = response.traceSampled ?? request.traceSampled
  if (!preferSent && (response.traceProtocol !== request.traceProtocol || sampled === response.traceSampled)) return response
  return {
    ...(preferSent ? request : response),
    traceSource: response.traceSource,
    traceRequestSource: request.traceRequestSource ?? request.traceSource,
    ...(typeof sampled === 'boolean' && { traceSampled: sampled })
  }
}
