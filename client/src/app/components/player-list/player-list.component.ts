import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';
import { PartyStatus, PublicPlayer } from '../../core/models';
import { initials } from '../shared/names';

export interface PlayerRow {
  player: PublicPlayer;
  initials: string;
  isMe: boolean;
  isHost: boolean;
  isTurn: boolean;
  away: boolean;
  left: boolean;
}

/** Presentational roster: avatars, host crown, ready/lines state, turn + away indicators. */
@Component({
  selector: 'app-player-list',
  standalone: true,
  templateUrl: './player-list.component.html',
  styleUrl: './player-list.component.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class PlayerListComponent {
  readonly players = input.required<PublicPlayer[]>();
  readonly currentTurnUserId = input<string | null>(null);
  readonly adminUserId = input<string | null>(null);
  readonly meId = input<string | null>(null);
  readonly status = input<PartyStatus>('setup');
  /** Show the host-only kick button (never shown on the host's own row). */
  readonly showKick = input(false);

  readonly kick = output<string>();

  readonly lineSlots = [0, 1, 2, 3, 4];

  readonly rows = computed<PlayerRow[]>(() => {
    const turn = this.currentTurnUserId();
    const admin = this.adminUserId();
    const me = this.meId();
    const inGame = this.status() === 'in_progress';
    return this.players().map((p) => ({
      player: p,
      initials: initials(p.displayName),
      isMe: p.userId === me,
      isHost: p.userId === admin,
      isTurn: inGame && p.userId === turn && !p.quit,
      away: !p.connected && !p.quit,
      left: p.quit,
    }));
  });

  readonly showLines = computed(() => this.status() !== 'setup');

  onKick(row: PlayerRow): void {
    this.kick.emit(row.player.userId);
  }

  rowLabel(r: PlayerRow): string {
    const parts = [r.player.displayName];
    if (r.isMe) parts.push('you');
    if (r.isHost) parts.push('host');
    if (r.isTurn) parts.push('current turn');
    if (r.left) parts.push('left the game');
    else if (r.away) parts.push('away');
    if (this.status() === 'setup' && !r.left) parts.push(r.player.ready ? 'ready' : 'not ready');
    if (this.showLines()) parts.push(`${Math.min(r.player.linesCompleted, 5)} of 5 lines`);
    return parts.join(', ');
  }
}
