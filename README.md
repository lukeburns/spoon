# spoon

An [ORCHID](https://www.rfc-editor.org/rfc/rfc7343.html) IPv6 overlay network servicing a [Direct Sockets](https://wicg.github.io/direct-sockets/) polyfill that can be used safely* outside the confines of Chrome's Isolated Web Apps (IWAs). Similar to IWAs, peer-to-peer (P2P) apps can be served as verifiable content- and public key- addressed resources. One purpose of this project is to explore and demonstrate concrete ways of widening the scope of Direct Sockets while meeting the strict security demands that browsers operate under. In particular, Mozilla took a [negative stance](https://github.com/mozilla/standards-positions/issues/431) on Direct Sockets, regarding the proposed API as harmful.

`spoon` exhibits the use of Direct Sockets made available on arbitrary websites, such as a static website served from IPFS (compare to an IWA), by restricting all activity to a dedicated IPv6 prefix on which all addresses are verifiably derived from a public key and all packets pass between peers who have verified their public keys, similar in spirit to [HIP](https://www.rfc-editor.org/rfc/rfc7401.html), for which ORCHID was developed. 

Mozilla's objections to the original proposal primarily circle around the dangers of exposing any part of a user's local network, even given user choice. `spoon` exposes only a prefix of IPv6 addresses that are verifiably key-bound and cannot reasonably be scanned. A service is reachable on the network only if it listens on its machine's overlay address. Services listening on all addresses (::) never chose the network and are refused like a closed port. Listening on the overlay is therefore the kind of signal Mozilla asked for: a service indicating its willingness to interact with websites over TCP or UDP.
 
## Setup

Clone the repository, then:

```sh
npm install
npm start
```

It will ask for your password in order to create a network device. Opening **http://[2001:20::1]/** will show an example static website that runs a netcat server from the browser using Direct Sockets, which you can connect to from the terminal.

## Examples

```html
<script src="http://[2001:20::1]/direct-sockets.js"></script>
```

Create a TCP (echo) server:

```js
const server = new TCPServerSocket('::', { localPort: 4000 })
const { readable: connections, localAddress } = await server.opened

for await (const connection of connections) {
  const { readable, writable } = await connection.opened
  readable.pipeTo(writable)
}
```

Open a TCP socket:

```js
const socket = new TCPSocket(remoteAddress, 4000)
const { readable, writable } = await socket.opened
await writable.getWriter().write(new TextEncoder().encode('hello'))

for await (const text of readable.pipeThrough(new TextDecoderStream())) console.log(text)
```

Open a UDP socket:

```js
const socket = new UDPSocket({ remoteAddress, remotePort: 4040 })
const { writable } = await socket.opened
await writable.getWriter().write({ data: new TextEncoder().encode('hi') })
```

Open a bound UDP socket:

```js
const socket = new UDPSocket({ localAddress: '::', localPort: 4040 })
const { readable } = await socket.opened

for await (const { data, remoteAddress } of readable) console.log(remoteAddress, new TextDecoder().decode(data))
```

Multicast, to discover peers on a topic, which is any address in `ff15::/16`:

```js
const topic = 'ff15::cafe:1'
const socket = new UDPSocket({ localAddress: '::', localPort: 4050 })
const { readable, writable, multicastController } = await socket.opened
await multicastController.joinGroup(topic)

const writer = writable.getWriter()
setInterval(() => writer.write({ data: new Uint8Array(1), remoteAddress: topic, remotePort: 4050 }), 2000)

for await (const { remoteAddress } of readable) console.log('found', remoteAddress)
```

## How it works

Your machine's ORCHID address is made from a key kept in `~/.spoon`. Pages in the browser using Direct Sockets get their own addresses allocated to them. Binding to `::` allocates an address scoped to the origin and machine, which can be reused or refreshed.

## *Unaddressed Vulnerabilities

- iframe tracking: if an iframe is given its own address, then embedding across many sites would allow the tracker to detect a user on multiple of its sites. 

## Limitations of the polyfill

- https: Direct Sockets in secure contexts requires a certificate
- no relaying: two machines that cannot reach each other directly will not connect

## License

[0BSD](LICENSE)
