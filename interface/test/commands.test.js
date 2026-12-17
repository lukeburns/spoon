const test = require('brittle')
const { darwin, linux } = require('../lib/commands')

const line = (c) => c.join(' ')

test('the first address is the one traffic leaves from; later ones are never picked', (t) => {
  t.alike(darwin.up('utun7', 'fd00::1', 1280).map(line), ['ifconfig utun7 mtu 1280 up', 'ifconfig utun7 inet6 fd00::1 prefixlen 128'])
  t.is(line(darwin.add('utun7', 'fd00::2')), 'ifconfig utun7 inet6 fd00::2 prefixlen 128 alias pltime 0')
  t.alike(linux.up('tun7', 'fd00::1', 1280).map(line), ['ip link set tun7 mtu 1280', 'ip -6 addr add fd00::1/128 dev tun7', 'ip link set tun7 up'])
  t.is(line(linux.add('tun7', 'fd00::2')), 'ip -6 addr add fd00::2/128 dev tun7 preferred_lft 0 nodad')
})

test('an address taken away', (t) => {
  t.is(line(darwin.remove('utun7', 'fd00::2')), 'ifconfig utun7 inet6 fd00::2 -alias')
  t.is(line(linux.remove('tun7', 'fd00::2')), 'ip -6 addr del fd00::2/128 dev tun7')
})

test('a prefix routed here; on Linux a group prefix goes in the local table', (t) => {
  t.is(line(darwin.route('utun7', 'fd00::/16')), 'route add -inet6 fd00::/16 -interface utun7')
  t.is(line(darwin.route('utun7', 'ff15::/16')), 'route add -inet6 ff15::/16 -interface utun7')
  t.is(line(linux.route('tun7', 'fd00::/16')), 'ip -6 route add fd00::/16 dev tun7')
  t.is(line(linux.route('tun7', 'ff15::/16')), 'ip -6 route add ff15::/16 dev tun7 table local')
})
