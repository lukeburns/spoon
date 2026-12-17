import { describe, it, expect } from "vitest";
import { startServer, directSockets } from "./helpers.js";

const GROUP = "239.255.13.37";

describe("UDPSocket polyfill multicast", () => {
  it("joinedGroups reflects join and is empty after leave", async () => {
    const server = await startServer();
    const { UDPSocket } = directSockets(server.url);

    const socket = new UDPSocket({ localAddress: "0.0.0.0", multicastLoopback: true });
    const info = await socket.opened;

    expect(info.multicastController).toBeTruthy();
    const mc = info.multicastController!;

    // Initially empty
    expect(mc.joinedGroups).toEqual([]);

    // After join, group appears synchronously
    await mc.joinGroup(GROUP);
    expect(mc.joinedGroups).toContain(GROUP);
    expect(mc.joinedGroups).toHaveLength(1);

    // After leave, group disappears synchronously
    await mc.leaveGroup(GROUP);
    expect(mc.joinedGroups).toEqual([]);

    await socket.close();
  });

  it("multicastController is undefined in connected mode", async () => {
    const server = await startServer();
    const { UDPSocket } = directSockets(server.url);

    const socket = new UDPSocket({ remoteAddress: "127.0.0.1", remotePort: 12345 });
    const info = await socket.opened;
    expect(info.multicastController).toBeUndefined();
    await socket.close();
  });
});
