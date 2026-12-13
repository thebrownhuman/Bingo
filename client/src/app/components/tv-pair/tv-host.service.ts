import { DestroyRef, Injectable, effect, inject, signal } from '@angular/core';
import { SocketAck } from '../../core/models';
import { SocketService } from '../../core/socket.service';

/**
 * The host's side of TV mode, on the main connection: pair a TV by its code,
 * stop showing the room, and how many TVs show the room on screen
 * (`tv:screens`, sent to everyone in the room). Lives in the room page's lazy
 * chunk, not the initial bundle.
 */
@Injectable({ providedIn: 'root' })
export class TvHostService {
  private readonly socket = inject(SocketService);
  /** Room code → TVs showing it, from `tv:screens` and `tv:status`. */
  private readonly counts = signal<Record<string, number>>({});
  /** A TV code from a scanned pair link (`/tv/pair/CODE`), waiting for the room page to use it. */
  readonly pendingCode = signal<string | null>(null);

  constructor() {
    const onScreens = (event: { roomCode?: unknown; screens?: unknown }) => {
      if (typeof event?.roomCode === 'string' && typeof event.screens === 'number') this.setCount(event.roomCode, event.screens);
    };
    let attached: ReturnType<SocketService['raw']> = null;
    // The socket is replaced on re-auth; `connected` changes each time it is.
    const ref = effect(() => {
      this.socket.connected();
      const live = this.socket.raw();
      if (live === attached) return;
      attached?.off('tv:screens', onScreens);
      live?.on('tv:screens', onScreens);
      attached = live;
    });
    inject(DestroyRef).onDestroy(() => {
      ref.destroy();
      attached?.off('tv:screens', onScreens);
    });
  }

  screens(roomCode: string): number {
    return this.counts()[roomCode.toUpperCase()] ?? 0;
  }

  async refresh(roomCode: string): Promise<void> {
    const ack = await this.socket.emitWithAck('tv:status', { roomCode });
    if (ack.ok && typeof ack['screens'] === 'number') this.setCount(roomCode, ack['screens']);
  }

  async pair(roomCode: string, code: string): Promise<SocketAck> {
    const ack = await this.socket.emitWithAck('tv:pair', { roomCode, code });
    if (ack.ok && typeof ack['screens'] === 'number') this.setCount(roomCode, ack['screens']);
    return ack;
  }

  async unpair(roomCode: string): Promise<SocketAck> {
    const ack = await this.socket.emitWithAck('tv:unpair', { roomCode });
    if (ack.ok) this.setCount(roomCode, 0);
    return ack;
  }

  private setCount(roomCode: string, screens: number): void {
    this.counts.update((all) => ({ ...all, [roomCode.toUpperCase()]: screens }));
  }
}
