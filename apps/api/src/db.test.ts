import { test } from 'node:test'
import assert from 'node:assert/strict'

// pg.Pool does not connect until the first query: any URL is fine here.
process.env['DATABASE_URL'] ??= 'postgres://unused@127.0.0.1:1/unused'
const { pool } = await import('./db.js')

test('an idle connection error is logged, not an unhandled error event that ends the process', () => {
  const logged: unknown[][] = []
  const orig = console.error
  console.error = (...a: unknown[]) => { logged.push(a) }
  try {
    // EventEmitter.emit throws the error when no 'error' listener is attached.
    assert.doesNotThrow(() => pool.emit('error', new Error('terminating connection due to administrator command')))
  } finally {
    console.error = orig
  }
  assert.equal(logged.length, 1)
  assert.match(String(logged[0]![1]), /administrator command/)
})
