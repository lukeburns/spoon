// examples/find.js prints what anyone in a group says.
const test = require('brittle')
const { clean, first, MAX_SEEN } = require('../examples/find')

test('find.js prints names without control characters, and remembers a bounded number of peers', (t) => {
  t.is(clean('ben\x1b[2J\x07\r\nx'), 'ben[2Jx', 'nothing that moves the cursor or rings')
  t.is(clean('ab‮cd\u0085'), 'abcd', 'nor reverses the line')
  t.is(clean(42), '42')
  t.is(clean('x'.repeat(500)).length, 64)
  const seen = new Set()
  for (let i = 0; i < 1000; i++) first(seen, 'p' + i)
  t.is(seen.size, MAX_SEEN)
  t.is(first(seen, 'p999'), false, 'the newest are remembered')
  t.is(first(seen, 'p0'), true, 'the oldest forgotten')
})
