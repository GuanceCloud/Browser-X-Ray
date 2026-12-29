import assert from 'node:assert/strict'
import test from 'node:test'
import { alternateTrace, findTrace, mergeTrace, protocolLabel } from '../trace.js'

const span = '0123456789abcdef'
const trace = 'abcdef0123456789'
const max = '18446744073709551615'
const padded = '0000000000000000ffffffffffffffff'
const parent = '00-' + padded + '-' + span + '-01'
const read = (fields, source = '请求头') =>
  findTrace(Object.entries(fields).map(([name, value]) => ({ name, value })), source)

test('Dual-header 64-bit W3C keeps the exact decimal RUM ID only for matching headers', () => {
  const result = read({ Traceparent: parent, 'X-GC-Trace-ID': max })
  assert.deepEqual(result, {
    traceId: max, traceSource: '请求头 x-gc-trace-id', traceProtocol: 'W3C 64-bit', traceSampled: true
  })
  assert.deepEqual(alternateTrace(result), { base: 16, value: padded })
  for (const other of [undefined, '123', '18446744073709551616']) {
    const standard = read({ traceparent: parent, 'x-gc-trace-id': other })
    assert.equal(standard.traceId, padded)
    assert.equal(standard.traceProtocol, 'W3C')
    assert.deepEqual(alternateTrace(standard), { base: 10, value: max })
  }
  const standalone = read({ 'x-gc-trace-id': max })
  assert.equal(standalone.traceId, max)
  assert.equal(standalone.traceProtocol, 'X-GC-Trace-ID')
  assert.equal(protocolLabel('Guance'), standalone.traceProtocol)
  assert.deepEqual(alternateTrace({ traceId: max, traceProtocol: 'Guance' }), alternateTrace(standalone))
  const full = read({ traceparent: '00-' + trace + span + '-' + span + '-02' })
  assert.equal(full.traceId, trace + span)
  assert.equal(full.traceSampled, false)
  assert.equal(alternateTrace(full), undefined)
})

test('DDTrace preserves unsigned 64-bit IDs and distinguishes an unknown sampling decision', () => {
  for (const [priority, sampled] of [['-1', false], ['0', false], ['1', true], ['2', true], ['bad', undefined], [undefined, undefined]]) {
    const item = read({ 'X-Datadog-Trace-Id': max, 'x-datadog-sampling-priority': priority })
    assert.equal(item.traceId, max)
    assert.equal(item.traceProtocol, 'DDTrace')
    assert.equal(item.traceSampled, sampled)
    assert.deepEqual(alternateTrace(item), { base: 16, value: 'ffffffffffffffff' })
  }
})

test('Zipkin B3 single and multi headers and Jaeger flags work with 64/128-bit IDs', () => {
  for (const [fields, id, flag] of [
    [{ b3: trace + '-' + span + '-d' }, trace, true],
    [{ b3: trace + span + '-' + span + '-0-' + span }, trace + span, false],
    [{ b3: trace + '-' + span }, trace, undefined],
    [{ 'X-B3-TraceId': trace, 'X-B3-Sampled': 'false' }, trace, false],
    [{ 'X-B3-TraceId': trace + span, 'X-B3-Flags': '1', 'X-B3-Sampled': '0' }, trace + span, true],
    [{ 'uber-trace-id': trace + ':' + span + ':0:03' }, trace, true],
    [{ 'uber-trace-id': trace + span + ':' + span + ':0:0' }, trace + span, false]
  ]) {
    const item = read(fields)
    assert.equal(item.traceId, id)
    assert.equal(item.traceSampled, flag)
    assert.equal(item.traceProtocol, fields['uber-trace-id'] ? 'Jaeger' : 'B3')
    assert.equal(alternateTrace(item)?.value, id === trace ? BigInt('0x' + trace).toString() : undefined)
  }
})

test('SW8 decodes only the trace identifier and discards all other fields', () => {
  const header = ['0', btoa('sky-trace.0123'), btoa(span), '0', ...['app', 'instance', 'path', 'host'].map(btoa)].join('-')
  const item = read({ sw8: header, Authorization: 'private' }, '响应头')
  assert.deepEqual(item, {
    traceId: 'sky-trace.0123', traceProtocol: 'SkyWalking', traceSource: '响应头 sw8', traceSampled: false
  })
  assert.equal(alternateTrace(item), undefined)
  for (const invalid of ['!', 'A', btoa('url?token=SECRET'), btoa('a'.repeat(129))]) {
    assert.equal(read({ sw8: header.replace(btoa('sky-trace.0123'), invalid) }), undefined)
  }
})

test('malformed, zero and overflowing IDs are ignored without obscuring valid alternate headers', () => {
  for (const fields of [
    { 'x-datadog-trace-id': '18446744073709551616' }, { 'x-gc-trace-id': '0' },
    { 'x-datadog-trace-id': '1e2' }, { 'x-b3-traceid': '0'.repeat(16) },
    { b3: '1' }, { b3: trace + '-' + '0'.repeat(16) }, { 'uber-trace-id': trace + ':0:0:1' },
    { traceparent: parent + '-extra' }, { traceparent: parent.replace(padded, '0'.repeat(32)) },
    { traceparent: parent.replace(span, '0'.repeat(16)) }, { traceparent: 'ff' + parent.slice(2) },
    { 'x-trace-id': 'bad value' }, { sw8: '1-invalid' }, { Authorization: parent }
  ]) assert.equal(read(fields), undefined)
  assert.equal(read({ 'x-trace-id': 'bad value', traceparent: parent }).traceId, padded)
  assert.equal(read({ 'x-trace-id': 'report-1', traceparent: parent }).traceId, 'report-1')
  assert.equal(alternateTrace(read({ 'x-trace-id': max })), undefined)
})

test('an echoed response keeps the proven request formats and sampling, never those of another trace', () => {
  const sent = read({ traceparent: parent, 'x-gc-trace-id': max })
  for (const id of [max, padded]) {
    const echo = read({ 'X-Trace-ID': id }, '响应头')
    const item = mergeTrace(sent, echo)
    assert.equal(item.traceId, max)
    assert.equal(item.traceSource, '响应头 x-trace-id')
    assert.equal(item.traceRequestSource, '请求头 x-gc-trace-id')
    assert.equal(item.traceSampled, true)
    assert.equal(alternateTrace(item).value, padded)
    assert.deepEqual(mergeTrace(item, echo), item)
  }
  const different = read({ 'x-trace-id': 'server-2' }, '响应头')
  assert.deepEqual(mergeTrace(sent, different), different)
  const dd = read({ 'x-datadog-trace-id': max, 'x-datadog-sampling-priority': '-1' })
  assert.equal(mergeTrace(dd, read({ 'x-datadog-trace-id': max }, '响应头')).traceSampled, false)
  const opaque = read({ 'x-trace-id': 'ffffffffffffffff' }, '响应头')
  assert.deepEqual(mergeTrace(dd, opaque), opaque)
})
