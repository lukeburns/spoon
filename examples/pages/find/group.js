// A word -> its group address, the same rule as lib/address.js (and find.js, and
// `spoon-core join <word>`): ff15 + the first 112 bits of blake3(word). The page has
// no blake3, so here is one for inputs of up to 1024 bytes (one chunk), which
// is all a word needs. Works as a page script (window.groupAddress) and in Node.
;(function () {
  const IV = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]
  const PERM = [2, 6, 3, 10, 7, 0, 4, 13, 1, 11, 12, 5, 9, 14, 15, 8]
  const START = 1; const END = 2; const ROOT = 8
  const rotr = (x, n) => (x >>> n) | (x << (32 - n))

  function compress (cv, m, len, flags) {
    const s = [...cv, IV[0], IV[1], IV[2], IV[3], 0, 0, len, flags]
    const g = (a, b, c, d, x, y) => {
      s[a] = (s[a] + s[b] + x) | 0; s[d] = rotr(s[d] ^ s[a], 16)
      s[c] = (s[c] + s[d]) | 0; s[b] = rotr(s[b] ^ s[c], 12)
      s[a] = (s[a] + s[b] + y) | 0; s[d] = rotr(s[d] ^ s[a], 8)
      s[c] = (s[c] + s[d]) | 0; s[b] = rotr(s[b] ^ s[c], 7)
    }
    for (let r = 0; r < 7; r++) {
      g(0, 4, 8, 12, m[0], m[1]); g(1, 5, 9, 13, m[2], m[3]); g(2, 6, 10, 14, m[4], m[5]); g(3, 7, 11, 15, m[6], m[7])
      g(0, 5, 10, 15, m[8], m[9]); g(1, 6, 11, 12, m[10], m[11]); g(2, 7, 8, 13, m[12], m[13]); g(3, 4, 9, 14, m[14], m[15])
      m = PERM.map((i) => m[i])
    }
    return s.slice(0, 8).map((x, i) => (x ^ s[i + 8]) >>> 0)
  }

  // blake3 of at most 1024 bytes -> 32 bytes
  function blake3 (bytes) {
    if (bytes.length > 1024) throw new Error('too long for this blake3: at most 1024 bytes')
    const blocks = Math.max(1, Math.ceil(bytes.length / 64))
    let cv = IV
    for (let b = 0; b < blocks; b++) {
      const block = new Uint8Array(64)
      const part = bytes.subarray(b * 64, b * 64 + 64)
      block.set(part)
      const m = []
      for (let i = 0; i < 16; i++) m.push(block[i * 4] | (block[i * 4 + 1] << 8) | (block[i * 4 + 2] << 16) | (block[i * 4 + 3] << 24))
      cv = compress(cv, m, part.length, (b === 0 ? START : 0) | (b === blocks - 1 ? END | ROOT : 0))
    }
    const out = new Uint8Array(32)
    cv.forEach((w, i) => { out[i * 4] = w; out[i * 4 + 1] = w >>> 8; out[i * 4 + 2] = w >>> 16; out[i * 4 + 3] = w >>> 24 })
    return out
  }

  // 16 bytes -> the shortest text (RFC 5952), as the kernel and the daemon print it
  function format (b) {
    const words = []
    for (let i = 0; i < 16; i += 2) words.push(((b[i] << 8) | b[i + 1]).toString(16))
    let best = -1; let len = 1
    for (let i = 0; i < 8; i++) {
      let j = i
      while (j < 8 && words[j] === '0') j++
      if (j - i > len) { best = i; len = j - i }
    }
    if (best < 0) return words.join(':')
    return words.slice(0, best).join(':') + '::' + words.slice(best + len).join(':')
  }

  function groupAddress (word) {
    const out = new Uint8Array(16)
    out[0] = 0xff; out[1] = 0x15
    out.set(blake3(new TextEncoder().encode(String(word))).subarray(0, 14), 2)
    return format(out)
  }

  if (typeof module === 'object' && module.exports) module.exports = { groupAddress, blake3 }
  else globalThis.groupAddress = groupAddress
})()
