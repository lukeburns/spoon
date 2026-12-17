# spoon-interface

A tunnel: a network device whose other end is this program. What the system routes to
it comes out as packets, and packets sent into it arrive as if from a network. `core`
uses it to give this machine its address. macOS (utun) and Linux (tun), IPv6, Node 22.

```js
const { open } = require('spoon-interface')

const tunnel = await open({ address: 'fd00::1', mtu: 1280 })   // needs root
tunnel.on('packet', (buf) => {})   // one whole IP packet
tunnel.on('error', (err) => {})
tunnel.send(buf)                   // false if it was not taken
tunnel.route('fd00::/16')          // the system sends that prefix here
tunnel.add('fd00::2')              // one more address: answered on, never a new packet's source
tunnel.remove('fd00::2')
await tunnel.close()               // the device is gone, and its addresses and routes with it
```

It calls the system through `koffi`, and `ifconfig`/`route` or `ip`
(`lib/commands.js`). One thread waits for packets on every open tunnel
(`lib/fd-reader.js`), so an idle tunnel holds up nothing else.

`npm test` needs no root. `sudo node test/device.js` opens a real device and checks
that packets pass both ways and that closing leaves nothing.

It began as a general tunnel library, https://github.com/lukeburns/spoon-interface,
with IPv4, routing everything with exceptions, and a sketch for iOS. Those are there;
what `core` does not use was left out here.
