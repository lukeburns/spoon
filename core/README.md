# core

The network: a daemon that gives this computer an IPv6 address made from its key, and
lets any other computer running it reach that address knowing nothing else. `spoon`
starts it, as root, because it makes a network device.

- **Finding.** It announces itself on the Hyperswarm DHT under a topic derived from its
  address. The first packet to another address looks that one up. A peer is believed only
  for the address its own key makes.
- **Let in.** Replies, pings, ports you opened, and ports a program listens on at exactly
  this computer's address. A closed port refuses, as a system would. Nothing is passed on
  to a third computer.
- **Groups.** A program that joins an `ff15::` multicast group on the device is put in
  touch with every other computer where one joined it.
- **More addresses.** A label has a key, and so an address, derived from this computer's
  own. Each web page has one.
- **`2001:20::1`.** On every computer, the spoon running there. Port 80 is the page
  helper's; its bytes are passed on unread. It can be nobody's address, being in the part
  of the range that HIP reserves, and what a peer sends to it is dropped.

The order to read in: `address.js`, `packet.js`, `filter.js`, `seal.js`, `core.js`,
`contexts.js`. Every number it chose is in `limits.js`. Settings are listed at the top of
`bin/spoon-core.js`.

## The API

JSON, on `127.0.0.1:7300`, for this computer only; requests from web pages are refused.

| | |
|---|---|
| `GET /api/state` | everything it knows |
| `POST /api/open`, `/api/close` | `{proto, port, address?}` |
| `POST /api/join`, `/api/leave` | `{topic}` or `{group}`, `address?` |
| `POST /api/ping` | `{address}`: an address or a key |
| `POST /api/context` | `{label}`: an address for a label, made or found |
| `POST /api/context/release`, `/remove` | `{label}` |
| `POST /api/session` | held open: what is asked for under its name ends with it |
