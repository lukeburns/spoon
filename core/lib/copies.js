'use strict'
// A member of a group sends it one copy for each of our addresses in it, but the
// kernel hands a group's packet to every program that joined: passing each copy on
// would deliver it once per address. So the n-th copy of a packet is passed on only
// if no other address has already had n. (Counting, not "seen before": the same
// bytes may honestly be sent twice, and a copy to one address may be lost.)
class Copies {
  constructor (limits, now) {
    this.limits = limits
    this.now = now
    this.seen = new Map() // the packet -> { since, passed, by: Map(our address -> copies) }
  }

  // -> whether this copy, which came to our `address`, is a new packet
  fresh (buf, address) {
    const now = this.now()
    for (const [key, e] of this.seen) { // oldest first
      if (now - e.since < this.limits.COPIES_MS && this.seen.size < this.limits.MAX_COPIES) break
      this.seen.delete(key)
    }
    const key = buf.toString('latin1')
    let e = this.seen.get(key)
    if (!e) this.seen.set(key, (e = { since: now, passed: 0, by: new Map() }))
    const n = (e.by.get(address) || 0) + 1
    e.by.set(address, n)
    if (n <= e.passed) return false
    e.passed = n
    return true
  }
}

module.exports = { Copies }
