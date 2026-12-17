# spoon

An address for your computer, and one for every web page that wants it. Any other
computer running spoon can reach them by that address alone: no account, no server, no
port forwarding.

```sh
npm install
npm start
```

It asks for your password (it makes a network device), then shows what is going on. Open
**http://[2001:20::1]/**: a web page with an address of its own. Say hello to it from a
terminal with the line it gives you. Quitting spoon ends all of it.

Works on macOS and Linux, with Node 22 or newer.

## For programs

Nothing to learn: they are ordinary IPv6 addresses, for ordinary sockets. A program that
listens at exactly your address (`npm start` shows it) can be reached there. Anything
else on your computer stays closed unless you open its port.

```sh
python3 -m http.server 8080 --bind "$(node bin/spoon.js address)"
```

`node bin/spoon.js help` lists the commands. `npm link` makes that just `spoon`.

## For web pages

```html
<script src="http://[2001:20::1]/direct-sockets.js"></script>
<script type="module">
  // made once, the same on the next visit; '::' is a new one each time
  localStorage.address ||= await TCPServerSocket.generate()
  const server = new TCPServerSocket(localStorage.address, { localPort: 4000 })
  const { readable, localAddress } = await server.opened
  // from a page elsewhere: new TCPSocket(localAddress, 4000)
</script>
```

This is the [Direct Sockets API](https://wicg.github.io/direct-sockets/), which browsers
keep to specially installed apps, because a page that can open any socket can reach your
router. Here a page can reach only addresses on this network, so it can be given to any
page. `generate()` is the one addition. [How close it is to the spec](sockets/docs/conformance.md).

`2001:20::1` is the same on every computer, and means the spoon running on it. It works
for `http` pages. Browsers block it on `https` pages: use
`http://localhost:7100/direct-sockets.js` there, and Chrome asks the person first. While
spoon is off, a request to `2001:20::1` goes out to the network you are on, which could
answer it.

## Finding each other

A word is enough. Open http://[2001:20::1]/find/ on one computer, and on another:

```sh
node examples/find.js garden ana
```

It is plain UDP multicast: the word is turned into a group address, and spoon
introduces whoever joins it.

## How it works

Your address is made from a key kept in `~/.spoon-core`: an
[ORCHID](https://www.rfc-editor.org/rfc/rfc7343), an IPv6 address in a range that the
internet does not route. Nobody else can hold it without the key. Computers look each
other up, and connect directly, with [Hyperswarm](https://github.com/holepunchto/hyperswarm);
first contact needs its public servers.

| | |
|---|---|
| `core/` | the network: addresses, finding, groups, what is let in |
| `interface/` | the network device |
| `sockets/` | the script for web pages, and the helper behind it |
| `bin/`, `lib/` | the command and its live view |
| `examples/` | the pages at `http://[2001:20::1]/`, and `find.js` |

`npm test` runs all the tests; they need no password.
