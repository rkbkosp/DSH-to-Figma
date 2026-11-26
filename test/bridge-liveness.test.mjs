import test from 'node:test'
import assert from 'node:assert/strict'
import { LocalBridge } from '../lib/bridge.mjs'
import { connect, request } from './fixtures.mjs'

async function rig(t) {
  const bridge = await new LocalBridge({ token: 'a'.repeat(64), port: 0, timeoutMs: 60000 }).start()
  t.after(() => bridge.close())
  return bridge
}
// The sweep is driven by wall-clock time; move it forward instead of sleeping.
function clock(t) {
  const real = Date.now
  let offset = 0
  Date.now = () => real() + offset
  t.after(() => { Date.now = real })
  return ms => { offset += ms }
}
const dispatch = async (b, id) => (await (await request(b, '/poll', { connectionId: id })).json())

test('a dispatched operation keeps its document past the idle timeout', async t => {
  const b = await rig(t), id = await connect(b), advance = clock(t)
  const call = b.call(id, 'use_figma', { code: 'return 1' }, { mutation: true })
  const job = await dispatch(b, id)
  assert.ok(job.id, 'the job was dispatched')
  advance(120000)
  b.pruneIdle() // the companion cannot heartbeat while it executes the script
  assert.equal(b.list().length, 1, 'a busy document is not pruned')
  assert.equal(b.list()[0].busy, true)
  await request(b, '/result', { connectionId: id, id: job.id, ok: true, result: { value: 1 } })
  assert.deepEqual(await call, { value: 1 })
  advance(120000)
  b.pruneIdle()
  assert.equal(b.list().length, 0, 'the same document is pruned once it is idle again')
})

test('queued operations keep the document before dispatch', async t => {
  const b = await rig(t), id = await connect(b), advance = clock(t)
  const first = b.call(id, 'use_figma', { code: 'return 1' }, { mutation: true })
  const second = b.call(id, 'use_figma', { code: 'return 2' }, { mutation: true })
  advance(120000)
  b.pruneIdle()
  assert.equal(b.list().length, 1, 'a document with queued work is not pruned')
  const job = await dispatch(b, id)
  await request(b, '/result', { connectionId: id, id: job.id, ok: true, result: { value: 1 } })
  const next = await dispatch(b, id)
  await request(b, '/result', { connectionId: id, id: next.id, ok: true, result: { value: 2 } })
  assert.deepEqual(await Promise.all([first, second]), [{ value: 1 }, { value: 2 }])
})

test('an idle document is still pruned', async t => {
  const b = await rig(t), advance = clock(t)
  const id = await connect(b)
  b.pruneIdle()
  assert.equal(b.list().length, 1, 'a fresh document survives the sweep')
  advance(60000)
  b.pruneIdle()
  assert.equal(b.list().length, 0, 'an idle document is pruned')
  assert.equal((await request(b, '/heartbeat', { connectionId: id })).status, 404)
})
