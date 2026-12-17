const test = require('brittle')
const { Filter } = require('../lib/filter')
const { parse } = require('../lib/packet')
const { defaults } = require('../lib/limits')
const { ip6, udp, tcp, icmp } = require('./helpers')

const ME = '2001:2b::1'
const B = '2001:2b::b'
const C = '2001:2b::c'
const D = '2001:2b::d'
const GROUP = 'ff15::77'

function make (over = {}) {
  const clock = { t: 1000 }
  const f = new Filter({ ...defaults, ...over }, () => clock.t)
  return { f, clock, in: (pkt) => f.admit(parse(pkt)), out: (pkt) => f.sent(parse(pkt)) }
}

test('nothing new gets in by default', (t) => {
  const x = make()
  t.is(x.in(tcp(B, ME, 5000, 8080)), 'port not open')
  t.is(x.in(udp(B, ME, 5000, 53)), 'port not open')
  t.is(x.in(ip6(B, ME, 132, Buffer.alloc(20))), 'unreadable')
  t.is(x.in(ip6(B, ME, 44, Buffer.alloc(20))), 'unreadable', 'a fragment')
  t.is(x.in(ip6(B, ME, 59, Buffer.alloc(0))), 'unreadable', 'no next header')
})

test('replies to what this machine started get in, from that peer and port only', (t) => {
  const x = make()
  x.out(tcp(ME, B, 5000, 80))
  t.is(x.in(tcp(B, ME, 80, 5000)), null)
  t.is(x.in(tcp(C, ME, 80, 5000)), 'port not open', 'another peer')
  t.is(x.in(tcp(B, ME, 81, 5000)), 'port not open', 'another remote port')
  t.is(x.in(tcp(B, ME, 80, 5001)), 'port not open', 'another local port')
  t.is(x.in(udp(B, ME, 80, 5000)), 'port not open', 'another protocol')
  x.out(udp(ME, B, 6000, 53))
  t.is(x.in(udp(B, ME, 53, 6000)), null)
})

test('a conversation is forgotten when it has been quiet, and kept while it is not', (t) => {
  const x = make({ UDP_FLOW_MS: 100, TCP_FLOW_MS: 1000 })
  x.out(udp(ME, B, 6000, 53))
  x.out(tcp(ME, B, 5000, 80))
  x.clock.t += 90
  t.is(x.in(udp(B, ME, 53, 6000)), null, 'still inside the time; this reply renews it')
  x.clock.t += 90
  t.is(x.in(udp(B, ME, 53, 6000)), null)
  x.clock.t += 101
  t.is(x.in(udp(B, ME, 53, 6000)), 'port not open')
  t.is(x.in(tcp(B, ME, 80, 5000)), null, 'TCP is given longer')
  x.clock.t += 1001
  x.f.sweep()
  t.is(x.f.flows.size, 0, 'sweeping removes what has expired')
})

test('ping: requests get in, replies only to a request this machine sent', (t) => {
  const x = make()
  t.is(x.in(icmp(B, ME, 128, 9)), null)
  t.is(x.in(icmp(B, ME, 129, 9)), 'not a reply to anything sent')
  x.out(icmp(ME, B, 128, 9))
  t.is(x.in(icmp(B, ME, 129, 9)), null)
  t.is(x.in(icmp(C, ME, 129, 9)), 'not a reply to anything sent')
  t.is(x.in(icmp(B, ME, 129, 10)), 'not a reply to anything sent')
  const closed = make({ ALLOW_INBOUND_PING: 0 })
  t.is(closed.in(icmp(B, ME, 128, 9)), 'ping not allowed')
})

test('ICMP errors get in; other control messages do not', (t) => {
  const x = make()
  for (const type of [1, 2, 3, 4]) t.is(x.in(icmp(B, ME, type)), null, 'error type ' + type)
  for (const type of [130, 133, 134, 135, 136, 137, 143]) t.is(x.in(icmp(B, ME, type)), 'control message not allowed', 'type ' + type)
  t.is(make({ ALLOW_INBOUND_ICMP_ERRORS: 0 }).in(icmp(B, ME, 1)), 'control message not allowed')
})

test('an opened port lets new conversations in until it is closed', (t) => {
  const x = make()
  x.f.open('tcp', 8080)
  t.is(x.in(tcp(B, ME, 5000, 8080)), null)
  t.is(x.in(udp(B, ME, 5000, 8080)), 'port not open', 'the other protocol stays closed')
  t.alike(x.f.state().open, [{ proto: 'tcp', port: 8080 }])
  x.f.close('tcp', 8080)
  t.is(x.in(tcp(B, ME, 5000, 8080)), 'port not open')
  t.exception(() => x.f.open('sctp', 1), /tcp or udp/)
  t.exception(() => x.f.open('tcp', 0), /port/)
  t.exception(() => x.f.open('tcp', 70000), /port/)
  t.exception(() => x.f.open('tcp', '80; rm'), /port/)
  x.f.open('udp', '4242')
  t.alike(x.f.state().open, [{ proto: 'udp', port: 4242 }], 'a port given as text is a number')
})

test('to a group: pings get in; datagrams only to a port this machine sends to the group on, or an opened one', (t) => {
  const x = make()
  const group = (pkt) => x.f.admit(parse(pkt), true, [], ME)
  t.is(group(icmp(B, GROUP, 128, 1)), null)
  t.is(group(tcp(B, GROUP, 5000, 80)), 'not for a group')
  t.is(group(icmp(B, GROUP, 134)), 'control message not allowed')
  t.is(group(udp(B, GROUP, 5000, 4242)), 'port not open', 'joined is not enough: closed unless opened')
  x.f.sent(parse(udp(ME, GROUP, 6000, 4242)), true)
  t.is(group(udp(B, GROUP, 5000, 4242)), null, 'this machine speaks on that port in that group')
  t.is(group(udp(C, GROUP, 7000, 4242)), null, 'from any member, any port')
  t.is(group(udp(B, GROUP, 5000, 9999)), 'port not open', 'another port of the same group')
  t.is(group(udp(B, 'ff15::78', 5000, 4242)), 'port not open', 'the same port of another group')
  t.is(x.in(udp(B, ME, 5000, 4242)), 'port not open', 'and nothing to this machine\'s own address')
  x.f.open('udp', 9999, ME)
  t.is(group(udp(B, GROUP, 5000, 9999)), null, 'an opened port is open to groups too')
})

test('to a group: the opening lasts the UDP time from the last send; what comes in does not renew it', (t) => {
  const x = make({ UDP_FLOW_MS: 100 })
  const group = (pkt) => x.f.admit(parse(pkt), true, [], ME)
  x.f.sent(parse(udp(ME, GROUP, 6000, 4242)), true)
  x.clock.t += 90
  t.is(group(udp(B, GROUP, 5000, 4242)), null)
  x.clock.t += 90
  t.is(group(udp(B, GROUP, 5000, 4242)), 'port not open', 'members talking among themselves keep nothing open')
  x.f.sent(parse(udp(ME, GROUP, 6000, 4242)), true)
  x.clock.t += 90
  x.f.sent(parse(udp(ME, GROUP, 6000, 4242)), true)
  x.clock.t += 90
  t.is(group(udp(B, GROUP, 5000, 4242)), null, 'each send renews it')
})

test('a reply to something sent to a group: from a member, to the port it was sent from', (t) => {
  const x = make({ UDP_FLOW_MS: 100 })
  const reply = (pkt, groups) => x.f.admit(parse(pkt), false, groups)
  x.f.sent(parse(udp(ME, GROUP, 6000, 4242)), true)
  t.is(reply(udp(B, ME, 4242, 6000), [GROUP]), null)
  t.is(reply(udp(B, ME, 5555, 6000), [GROUP]), null, 'from whatever port the member answers on')
  t.is(reply(udp(B, ME, 4242, 6000), []), 'port not open', 'not a member')
  t.is(reply(udp(B, ME, 4242, 6000), ['ff15::78']), 'port not open', 'a member of another group')
  t.is(reply(udp(B, ME, 4242, 6001), [GROUP]), 'port not open', 'another port of ours')
  t.is(reply(tcp(B, ME, 4242, 6000), [GROUP]), 'port not open', 'TCP')
  x.clock.t += 90
  reply(udp(B, ME, 4242, 6000), [GROUP])
  x.clock.t += 20
  t.is(reply(udp(B, ME, 4242, 6000), [GROUP]), 'port not open', 'replies do not renew it')
})

test('what is turned away is counted and the last few are remembered', (t) => {
  const x = make({ RECENT_DROPS: 3 })
  for (let i = 1; i <= 5; i++) { const p = parse(tcp(B, ME, 5000, 8000 + i)); x.f.drop(p, x.f.admit(p)) }
  x.clock.t += 2000
  const s = x.f.state()
  t.is(s.dropped, 5)
  t.alike(s.reasons, { 'port not open': 5 })
  t.is(s.recent.length, 3)
  t.alike(s.recent[0], { source: B, proto: 'tcp', port: 8005, reason: 'port not open', age: 2 }, 'newest first')
  x.in(icmp(B, ME, 128, 1))
  t.is(x.f.state().passed, 1)
})

test('every table has a bound', (t) => {
  const x = make({ MAX_FLOWS: 10, MAX_OPEN_PORTS: 2 })
  for (let i = 0; i < 50; i++) x.out(udp(ME, B, 6000 + i, 53))
  t.is(x.f.flows.size, 10)
  t.is(x.in(udp(B, ME, 53, 6049)), null, 'the newest are the ones kept')
  t.is(x.in(udp(B, ME, 53, 6000)), 'port not open')
  x.f.open('tcp', 1); x.f.open('tcp', 2)
  t.exception(() => x.f.open('tcp', 3), /at most 2/)
  x.f.open('tcp', 2)
  t.is(x.f.state().open.length, 2, 'opening an open port again is not an error')
})

test('SPOON_CORE_FILTER=off: everything addressed to this machine gets in, and the page is told', (t) => {
  const { limits } = require('../lib/limits')
  t.is(limits({}).FILTER, 1, 'on unless switched off')
  t.is(limits({ SPOON_CORE_GROUP_IDLE_MS: '8000' }).GROUP_IDLE_MS, 8000)
  const x = make(limits({ SPOON_CORE_FILTER: 'off' }))
  t.is(x.in(tcp(B, ME, 5000, 8080)), null)
  t.is(x.in(udp(B, ME, 5000, 53)), null)
  t.is(x.in(icmp(B, ME, 129, 9)), null)
  t.is(x.in(ip6(B, ME, 132, Buffer.alloc(20))), null)
  t.is(x.f.state().on, false)
  t.is(make().f.state().on, true)
})

test('what is new at an opened port is marked: a TCP connection opening, a first datagram', (t) => {
  const x = make()
  x.f.open('tcp', 80); x.f.open('udp', 53)
  const came = (pkt) => { const p = parse(pkt); x.f.admit(p); return !!p.came }
  t.is(came(tcp(B, ME, 5000, 80)), true, 'a connection opening')
  t.is(came(tcp(B, ME, 5000, 80, 0x10)), false, 'the rest of it')
  t.is(came(udp(B, ME, 5000, 53)), true, 'a first datagram')
  t.is(came(udp(B, ME, 5000, 53)), false, 'the next from the same place')
  t.is(came(udp(C, ME, 5000, 53)), true)
  x.out(udp(ME, B, 6000, 53))
  t.is(came(udp(B, ME, 53, 6000)), false, 'a reply to what we sent is not a visit')
  t.is(came(icmp(B, ME, 128, 1)), false)
})

test('inbound traffic never pushes out a conversation this machine started', (t) => {
  const x = make({ MAX_FLOWS: 10, FLOWS_PER_ADDRESS: 4 })
  x.out(udp(ME, C, 6000, 53))
  x.out(tcp(ME, C, 5000, 80))
  x.f.open('udp', 4242); x.f.open('tcp', 8080)
  for (let i = 0; i < 50; i++) x.in(udp(B, ME, 7000 + i, 4242)) // first datagrams: visits
  for (let i = 0; i < 50; i++) { x.in(tcp(B, ME, 7000 + i, 8080)); x.out(tcp(ME, B, 8080, 7000 + i, 0x12)) } // and the kernel's SYN-ACKs
  t.is(x.in(udp(C, ME, 53, 6000)), null, 'the reply still gets in')
  t.is(x.in(tcp(C, ME, 80, 5000, 0x10)), null)
})

test('what one address causes is bounded, and pushes out its own first', (t) => {
  const x = make({ MAX_FLOWS: 10, FLOWS_PER_ADDRESS: 4 })
  x.f.open('udp', 4242)
  const came = (pkt) => { const p = parse(pkt); x.f.admit(p); return p.came }
  came(udp(D, ME, 7000, 4242))
  for (let i = 0; i < 50; i++) came(udp(B, ME, 7000 + i, 4242))
  t.is(came(udp(D, ME, 7000, 4242)), false, 'another address\'s visit is still remembered')
  t.is(came(udp(B, ME, 7049, 4242)), false)
  t.is(came(udp(B, ME, 7045, 4242)), true, 'only the last four of this address are')
})

test('closing a port cuts conversations already made to it', (t) => {
  const x = make()
  x.f.open('tcp', 8080); x.f.open('udp', 4242)
  t.is(x.in(tcp(B, ME, 5000, 8080)), null)
  x.out(tcp(ME, B, 8080, 5000, 0x12)) // the kernel's SYN-ACK
  t.is(x.in(tcp(B, ME, 5000, 8080, 0x10)), null)
  t.is(x.in(udp(B, ME, 6000, 4242)), null)
  x.out(udp(ME, B, 4242, 6000)) // the answer
  t.is(x.in(udp(B, ME, 6000, 4242)), null)
  x.f.close('tcp', 8080); x.f.close('udp', 4242)
  t.is(x.in(tcp(B, ME, 5000, 8080, 0x10)), 'port not open')
  t.is(x.in(udp(B, ME, 6000, 4242)), 'port not open')
})

test('ports and conversations belong to one local address: another address of this machine gets nothing from them', (t) => {
  const x = make()
  const ME2 = '2001:2b::2'
  x.f.open('tcp', 80, ME)
  t.is(x.f.admit(parse(tcp(B, ME, 5000, 80)), false, [], ME), null)
  t.is(x.f.admit(parse(tcp(B, ME2, 5000, 80)), false, [], ME2), 'port not open', 'opened at one address, closed at the other')
  t.alike(x.f.state(ME).open, [{ proto: 'tcp', port: 80 }])
  t.alike(x.f.state(ME2).open, [])
  x.out(tcp(ME, B, 6000, 443))
  t.is(x.f.admit(parse(tcp(B, ME2, 443, 6000, 0x12)), false, [], ME2), 'port not open', 'a reply to one address is not let in at another')
  t.is(x.f.admit(parse(tcp(B, ME, 443, 6000, 0x12)), false, [], ME), null)
  x.out(icmp(ME, B, 128, 7))
  t.is(x.f.admit(parse(icmp(B, ME2, 129, 7)), false, [], ME2), 'not a reply to anything sent')
  t.is(x.f.admit(parse(icmp(B, ME, 129, 7)), false, [], ME), null)
  x.f.open('tcp', 81, ME2)
  const y = make({ MAX_OPEN_PORTS: 1 })
  y.f.open('tcp', 1, ME)
  t.exception(() => y.f.open('tcp', 2, ME2), /at most 1/, 'the bound is for the machine, not each address')
})
