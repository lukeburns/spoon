import type { TCPSocketOptions, UDPSocketOptions } from "./interfaces.js";

export function normalizeTcpOptions(options: TCPSocketOptions = {}): TCPSocketOptions {
  if (options.keepAliveDelay !== undefined && options.keepAliveDelay < 1000) {
    throw new TypeError("keepAliveDelay must be at least 1000ms");
  }
  return { ...options };
}

export function normalizeUdpOptions(options: UDPSocketOptions = {}): UDPSocketOptions {
  const connected = options.remoteAddress !== undefined && options.remotePort !== undefined;
  const bound = options.localAddress !== undefined;
  if (!connected && !bound) {
    throw new TypeError("UDPSocket requires either remoteAddress+remotePort (connected) or localAddress (bound)");
  }
  return { ...options };
}
