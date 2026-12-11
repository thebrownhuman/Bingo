import { API_PORT } from './env';

/*
 * A bare Socket.IO v4 client over Node's WebSocket, for tests that must send
 * the server something the app itself never would (a guest pass asking to
 * create a room, or to join a room it isn't for). It speaks just enough of
 * the protocol: connect with an auth payload, emit with an ack, answer pings.
 */

export interface Ack {
  ok: boolean;
  error?: string;
  [key: string]: unknown;
}

export interface ConnectRefusal {
  message: string;
  data?: { code?: string };
}

const SOCKET_URL = `ws://localhost:${API_PORT}/bingo/socket.io/?EIO=4&transport=websocket`;

export class RawSocket {
  private nextAckId = 0;
  private readonly pending = new Map<number, (ack: Ack) => void>();

  private constructor(private readonly ws: WebSocket) {}

  /** Connects with `token`; resolves with the socket, or with the server's refusal. */
  static connect(token: string): Promise<{ socket: RawSocket } | { refused: ConnectRefusal }> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(SOCKET_URL);
      const socket = new RawSocket(ws);
      const timer = setTimeout(() => {
        ws.close();
        reject(new Error('socket handshake timed out'));
      }, 10_000);
      ws.addEventListener('error', () => reject(new Error('socket error')));
      ws.addEventListener('message', (event) => {
        const packet = String(event.data);
        if (packet.startsWith('0')) {
          // Engine.IO open: send the Socket.IO connect packet with our auth.
          ws.send(`40${JSON.stringify({ token, deviceId: `e2e-raw-${Date.now()}` })}`);
        } else if (packet === '2') {
          ws.send('3');
        } else if (packet.startsWith('40')) {
          clearTimeout(timer);
          resolve({ socket });
        } else if (packet.startsWith('44')) {
          clearTimeout(timer);
          ws.close();
          resolve({ refused: JSON.parse(packet.slice(2)) as ConnectRefusal });
        } else if (packet.startsWith('43')) {
          const match = /^43(\d+)(\[.*)$/s.exec(packet);
          if (!match) return;
          const id = Number(match[1]);
          const [ack] = JSON.parse(match[2]) as [Ack];
          socket.pending.get(id)?.(ack);
          socket.pending.delete(id);
        }
      });
    });
  }

  /** Emits `event` with `payload` and waits for the server's ack. */
  emit(event: string, payload: unknown): Promise<Ack> {
    const id = this.nextAckId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`no ack for ${event}`));
      }, 10_000);
      this.pending.set(id, (ack) => {
        clearTimeout(timer);
        resolve(ack);
      });
      this.ws.send(`42${id}${JSON.stringify([event, payload])}`);
    });
  }

  close(): void {
    this.ws.close();
  }
}
