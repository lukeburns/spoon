// Option dictionaries (mirror the Direct Sockets spec)
export interface TCPSocketOptions {
  sendBufferSize?: number;
  receiveBufferSize?: number;
  noDelay?: boolean;
  keepAliveDelay?: number; // ms, minimum 1000 when set
  dnsQueryType?: "ipv4" | "ipv6";
  /**
   * Not in the spec: sent by the polyfill since it closes streams as the spec
   * says. The peer's FIN then ends only the readable; the writable stays usable
   * until the page closes it. Older pages don't send it and get the old
   * behaviour (Node's default: the FIN ends both).
   */
  halfOpen?: boolean;
}

export interface UDPSocketOptions {
  remoteAddress?: string;
  remotePort?: number;
  localAddress?: string;
  localPort?: number;
  sendBufferSize?: number;
  receiveBufferSize?: number;
  dnsQueryType?: "ipv4" | "ipv6";
  ipv6Only?: boolean;
  multicastTimeToLive?: number;
  multicastLoopback?: boolean;
  multicastAllowAddressSharing?: boolean;
}

export interface TCPServerSocketOptions {
  localPort?: number;
  backlog?: number;
  ipv6Only?: boolean;
  /** Not in the spec: accepted sockets are half-open (see TCPSocketOptions.halfOpen). */
  halfOpen?: boolean;
}

// OpenInfo payloads (carry capnweb-bridged streams)
export interface TCPSocketOpenInfo {
  readable: ReadableStream<Uint8Array>;
  writable: WritableStream<Uint8Array>;
  remoteAddress: string;
  remotePort: number;
  localAddress: string;
  localPort: number;
}

export interface UDPMessage {
  data: Uint8Array;
  remoteAddress?: string;
  remotePort?: number;
}

export interface UDPSocketOpenInfo {
  readable: ReadableStream<UDPMessage>;
  writable: WritableStream<UDPMessage>;
  remoteAddress?: string;
  remotePort?: number;
  localAddress: string;
  localPort: number;
  multicastController?: MulticastControllerHandle; // bound mode only
}

export interface TCPServerSocketOpenInfo {
  localAddress: string;
  localPort: number;
}

// RPC surface. All handles are capnweb RpcTargets (pass-by-reference).
// Methods (not getters) are used so capnweb behavior is unambiguous.
export interface SocketFactory {
  /** Overlay mode: a new address for the page's site, and the secret to have it again. */
  generate(): Promise<{ address: string; secret: string }>;
  /** The secret of the address `::` is for this page; null for any other. */
  secretOf(address: string): string | null;
  adopt(address: string, secret: string): void;
  connectTCP(remoteAddress: string, remotePort: number, options?: TCPSocketOptions): TcpSocketHandle;
  openUDP(options?: UDPSocketOptions): UdpSocketHandle;
  listenTCP(localAddress: string, options?: TCPServerSocketOptions): TcpServerHandle;
}

export interface TcpSocketHandle {
  getOpened(): Promise<TCPSocketOpenInfo>;
  getClosed(): Promise<void>;
  close(): Promise<void>;
}

export interface UdpSocketHandle {
  getOpened(): Promise<UDPSocketOpenInfo>;
  getClosed(): Promise<void>;
  close(): Promise<void>;
}

export interface TcpServerHandle {
  getOpened(): Promise<TCPServerSocketOpenInfo>;
  getClosed(): Promise<void>;
  // Resolves with the next accepted connection, or null once the server is closed.
  accept(): Promise<TcpSocketHandle | null>;
  close(): Promise<void>;
}

export interface MulticastControllerHandle {
  joinGroup(groupAddress: string, options?: { sourceAddress?: string }): Promise<void>;
  leaveGroup(groupAddress: string, options?: { sourceAddress?: string }): Promise<void>;
}
