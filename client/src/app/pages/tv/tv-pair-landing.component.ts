import { ChangeDetectionStrategy, Component, OnDestroy, OnInit, inject, signal } from '@angular/core';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { SocketService } from '../../core/socket.service';
import { normalizeTvCode } from '../../core/tv';
import { TvHostService } from '../../components/tv-pair/tv-host.service';
import { TPipe, TrPipe } from '../../i18n/t.pipe';

/** How long to wait for the server to say which room you're in. */
const WAIT_FOR_ROOM_MS = 4_000;

/**
 * `/tv/pair/CODE`: the TV's QR scanned with the phone's own camera. Goes on
 * to the room you're in, whose page pairs the TV if you host it.
 */
@Component({
  selector: 'app-tv-pair-landing',
  imports: [TPipe, TrPipe, RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <main class="page">
      @if (message(); as m) {
        <h1 class="h2">{{ 'tvp.title' | t }}</h1>
        <p class="js-tv-landing">{{ m | tr }}</p>
        <a class="btn" routerLink="/lobby">{{ 'tvl.lobby' | t }}</a>
      } @else {
        <p role="status">{{ 'tvl.finding' | t }}</p>
      }
    </main>
  `,
})
export class TvPairLandingComponent implements OnInit, OnDestroy {
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly socket = inject(SocketService);
  private readonly host = inject(TvHostService);
  protected readonly message = signal<string | null>(null);
  private timer: ReturnType<typeof setInterval> | null = null;

  ngOnInit(): void {
    const code = normalizeTvCode(this.route.snapshot.paramMap.get('code'));
    if (!code) {
      this.message.set("That TV code isn't right. Scan the code on the TV again.");
      return;
    }
    const started = Date.now();
    this.timer = setInterval(() => {
      const room = this.socket.liveRoomCode();
      if (room) {
        this.stopWaiting();
        this.host.pendingCode.set(code);
        void this.router.navigateByUrl(`/room/${room}`);
      } else if (Date.now() - started > WAIT_FOR_ROOM_MS) {
        this.stopWaiting();
        this.message.set('Open the room you host first, then choose Show on TV from its menu and scan the TV again.');
      }
    }, 150);
  }

  ngOnDestroy(): void {
    this.stopWaiting();
  }

  private stopWaiting(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}
