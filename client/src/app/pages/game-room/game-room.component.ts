import { Component, DestroyRef, OnInit, computed, effect, inject, signal, untracked } from '@angular/core';
import { CommonModule } from '@angular/common';
import { ActivatedRoute, Router } from '@angular/router';
import { LayoutModule } from '@progress/kendo-angular-layout';
import { ButtonsModule } from '@progress/kendo-angular-buttons';
import { IndicatorsModule } from '@progress/kendo-angular-indicators';
import { DialogModule } from '@progress/kendo-angular-dialog';
import { NotificationService } from '@progress/kendo-angular-notification';
import { AuthService } from '../../core/auth.service';
import { SocketService } from '../../core/socket.service';
import { SoundService } from '../../core/sound.service';
import { PublicPartyState } from '../../core/models';
import { BoardSetupComponent } from '../board-setup/board-setup.component';
import { PlayerListComponent } from '../../components/player-list/player-list.component';
import { TurnBannerComponent } from '../../components/turn-banner/turn-banner.component';
import { CalledNumbersComponent } from '../../components/called-numbers/called-numbers.component';
import { GameOverComponent } from '../../components/game-over/game-over.component';

/** Server turn timeout, in seconds — the countdown ring is measured against this. */
export const TURN_SECONDS = 30;

/** What the sound effect last saw, so only real changes (not a reload/resume) make noise. */
interface SoundSnapshot {
  roomCode: string;
  status: PublicPartyState['status'];
  calledCount: number;
  turnUserId: string | null;
  myLines: number;
}

@Component({
  selector: 'app-game-room',
  standalone: true,
  imports: [
    CommonModule,
    BoardSetupComponent,
    PlayerListComponent,
    TurnBannerComponent,
    CalledNumbersComponent,
    GameOverComponent,
    LayoutModule,
    ButtonsModule,
    IndicatorsModule,
    DialogModule,
  ],
  templateUrl: './game-room.component.html',
})
export class GameRoomComponent implements OnInit {
  private route = inject(ActivatedRoute);
  private router = inject(Router);
  private notification = inject(NotificationService);
  private sound = inject(SoundService);
  auth = inject(AuthService);
  socket = inject(SocketService);
  readonly turnSeconds = TURN_SECONDS;

  roomCode = '';
  errorMessage = signal<string | null>(null);
  busy = signal(false);
  /** Players list popup — only reachable by tapping the "N players" chip while arranging. */
  playersDialogOpen = signal(false);
  /** True for a brief grace period after tapping close, to swallow a mobile ghost-click. */
  closingPlayersDialog = signal(false);
  /** Confirmation shown when a ready player wants to go back and rearrange. */
  unreadyConfirmOpen = signal(false);
  /** Confirmation shown before leaving a party that hasn't started. */
  leaveConfirmOpen = signal(false);
  /** Confirmation shown before quitting an in-progress game. */
  quitConfirmOpen = signal(false);
  /** Player the host is about to kick, while the confirmation is open. */
  kickTarget = signal<{ userId: string; displayName: string } | null>(null);

  state = this.socket.state;
  /** Whoever created this specific room — controls starting the game and restarting after it ends. */
  isHost = computed(() => this.auth.user?.userId === this.state()?.adminUserId);
  me = computed(() => this.state()?.players.find((p) => p.userId === this.auth.user?.userId));
  isMyTurn = computed(() => this.state()?.currentTurnUserId === this.auth.user?.userId);
  currentTurnPlayer = computed(() => this.state()?.players.find((p) => p.userId === this.state()?.currentTurnUserId));
  readyCount = computed(() => this.state()?.players.filter((p) => p.ready).length ?? 0);
  allReady = computed(() => (this.state()?.players.length ?? 0) > 0 && this.readyCount() === this.state()?.players.length);
  hasQuit = computed(() => this.me()?.quit ?? false);
  meId = computed(() => this.auth.user?.userId ?? null);

  /** Ticks every second while a turn timer runs, driving the countdown ring. */
  private now = signal(Date.now());
  /**
   * Local-clock deadline for the current turn. Re-derived on every state
   * push, and the remaining time is clamped to the turn length, so a client
   * clock running behind the server can't show more than a full turn.
   */
  private localTurnDeadline = signal<number | null>(null);
  secondsLeft = computed(() => {
    const deadline = this.localTurnDeadline();
    if (deadline === null || this.state()?.status !== 'in_progress') return null;
    return Math.max(0, (deadline - this.now()) / 1000);
  });

  /** Last host seen for this room, so a host hand-off can be announced. */
  private lastHost: { roomCode: string; adminUserId: string } | null = null;
  /** Last state the sound effect reacted to. */
  private lastSound: SoundSnapshot | null = null;
  private yourTurnSoundTimer: ReturnType<typeof setTimeout> | null = null;

  constructor() {
    const tick = setInterval(() => this.now.set(Date.now()), 1000);
    inject(DestroyRef).onDestroy(() => {
      clearInterval(tick);
      if (this.yourTurnSoundTimer) clearTimeout(this.yourTurnSoundTimer);
    });

    // Turn countdown: restart from each new state (also absorbs clock skew drift).
    effect(
      () => {
        const endsAt = this.state()?.turnEndsAt ?? null;
        const now = Date.now();
        this.now.set(now);
        if (endsAt === null) {
          this.localTurnDeadline.set(null);
          return;
        }
        const remaining = Math.min(Math.max(endsAt - now, 0), TURN_SECONDS * 1000);
        this.localTurnDeadline.set(now + remaining);
      },
      { allowSignalWrites: true },
    );

    // Sound effects on real state changes only. The first state seen for a
    // room (fresh load, reload, resume) is just recorded, never replayed.
    effect(() => {
      const state = this.state();
      if (!state) return;
      untracked(() => this.playSoundsFor(state));
    });

    // The host left (or dropped) and someone else took over — say who.
    effect(() => {
      const state = this.state();
      if (!state) return;
      const previous = this.lastHost;
      this.lastHost = { roomCode: state.roomCode, adminUserId: state.adminUserId };
      if (!previous || previous.roomCode !== state.roomCode || previous.adminUserId === state.adminUserId) return;
      const isMe = state.adminUserId === this.auth.user?.userId;
      const newHost = state.players.find((p) => p.userId === state.adminUserId);
      this.showInfo(isMe ? "You're now the host" : `${newHost?.displayName ?? 'Someone else'} is now the host`);
    });
  }

  private playSoundsFor(state: PublicPartyState): void {
    const myId = this.auth.user?.userId ?? null;
    const me = state.players.find((p) => p.userId === myId);
    const next: SoundSnapshot = {
      roomCode: state.roomCode,
      status: state.status,
      calledCount: state.calledNumbers.length,
      turnUserId: state.status === 'in_progress' ? state.currentTurnUserId : null,
      myLines: me?.linesCompleted ?? 0,
    };
    const prev = this.lastSound;
    this.lastSound = next;
    if (!prev || prev.roomCode !== next.roomCode || !me || me.quit) return;

    if (prev.status === 'in_progress' && next.status === 'finished') {
      if (myId !== null && state.winnerUserIds.includes(myId)) this.sound.win();
      else this.sound.lose();
      return;
    }
    if (next.status !== 'in_progress') return;

    if (prev.status === 'in_progress' && next.myLines > prev.myLines) {
      this.sound.lineCompleted();
    } else if (prev.status === 'in_progress' && next.calledCount > prev.calledCount) {
      this.sound.numberCalled();
    }
    if (next.turnUserId === myId && prev.turnUserId !== myId) {
      // Let the call/line sound finish first so the two don't blur together.
      if (this.yourTurnSoundTimer) clearTimeout(this.yourTurnSoundTimer);
      this.yourTurnSoundTimer = setTimeout(() => {
        this.yourTurnSoundTimer = null;
        this.sound.yourTurn();
      }, 300);
    }
  }

  ngOnInit(): void {
    this.roomCode = this.route.snapshot.paramMap.get('code') ?? '';
    this.socket.connect();
    // Presence pings now come from SocketService on every screen; this page only has to (re)join its room.
    if (this.socket.state()?.roomCode !== this.roomCode.toUpperCase()) {
      this.socket.joinParty(this.roomCode).then((ack) => {
        if (!ack.ok) {
          this.errorMessage.set(ack.error ?? 'Could not join that room.');
          this.router.navigate(['/lobby']);
        }
      });
    }
  }

  isMarked(index: number): boolean {
    const layout = this.state()?.yourLayout ?? [];
    const number = layout[index];
    if (number === null || number === undefined) return false;
    return (this.state()?.calledNumbers ?? []).includes(number);
  }

  private showError(message: string): void {
    this.errorMessage.set(message);
    this.notification.show({
      content: message,
      cssClass: 'bingo-toast',
      animation: { type: 'fade', duration: 200 },
      position: { horizontal: 'center', vertical: 'top' },
      type: { style: 'error', icon: true },
      hideAfter: 3000,
    });
  }

  private showInfo(message: string): void {
    this.notification.show({
      content: message,
      cssClass: 'bingo-toast',
      animation: { type: 'fade', duration: 200 },
      position: { horizontal: 'center', vertical: 'top' },
      type: { style: 'info', icon: true },
      hideAfter: 3000,
    });
  }

  async submitReady(layout: (number | null)[]): Promise<void> {
    this.busy.set(true);
    this.errorMessage.set(null);
    const setAck = await this.socket.setBoard(this.roomCode, layout);
    if (!setAck.ok) {
      this.showError(setAck.error ?? 'Could not save your board.');
      this.busy.set(false);
      return;
    }
    const readyAck = await this.socket.setReady(this.roomCode);
    if (!readyAck.ok) {
      this.showError(readyAck.error ?? 'Could not mark ready.');
    }
    this.busy.set(false);
  }

  async startGame(): Promise<void> {
    this.busy.set(true);
    const ack = await this.socket.startGame(this.roomCode);
    if (!ack.ok) this.showError(ack.error ?? 'Could not start the game.');
    this.busy.set(false);
  }

  async callNumber(n: number): Promise<void> {
    if (!this.isMyTurn()) return;
    this.busy.set(true);
    const ack = await this.socket.callNumber(this.roomCode, n);
    if (!ack.ok) this.showError(ack.error ?? 'Could not call that number.');
    this.busy.set(false);
  }

  /** Tapping a cell on your own board calls that number directly, instead of picking it from a separate list. */
  async callFromGrid(index: number): Promise<void> {
    if (!this.isMyTurn() || this.busy()) return;
    const number = this.state()?.yourLayout[index];
    if (number === null || number === undefined) return;
    if (this.isMarked(index)) return;
    await this.callNumber(number);
  }

  /** Leaves to the home screen without leaving the party — presence pings keep you in it, and the lobby offers a way back. */
  backToLobby(): void {
    this.router.navigate(['/lobby']);
  }

  /** Resets this same room back to setup so everyone can play another round. */
  async playAgain(): Promise<void> {
    this.busy.set(true);
    const ack = await this.socket.restartGame(this.roomCode);
    if (!ack.ok) this.showError(ack.error ?? 'Could not start a new game.');
    this.busy.set(false);
  }

  openLeaveConfirm(): void {
    this.leaveConfirmOpen.set(true);
  }

  cancelLeave(): void {
    this.leaveConfirmOpen.set(false);
  }

  /** Leaves before the game starts: no loss recorded, and you're free to join or host another party. */
  async confirmLeave(): Promise<void> {
    this.busy.set(true);
    const ack = await this.socket.leaveParty(this.roomCode);
    this.busy.set(false);
    this.leaveConfirmOpen.set(false);
    if (!ack.ok) {
      this.showError(ack.error ?? 'Could not leave the party.');
      return;
    }
    this.router.navigate(['/lobby']);
  }

  openQuitConfirm(): void {
    this.quitConfirmOpen.set(true);
  }

  cancelQuit(): void {
    this.quitConfirmOpen.set(false);
  }

  /**
   * Quitting counts as an immediate loss and drops you out of the turn
   * order, but the game keeps going for everyone else — you just leave and
   * don't wait around for it to finish.
   */
  async confirmQuit(): Promise<void> {
    this.busy.set(true);
    const ack = await this.socket.quitGame(this.roomCode);
    this.busy.set(false);
    this.quitConfirmOpen.set(false);
    if (!ack.ok) {
      this.showError(ack.error ?? 'Could not quit the game.');
      return;
    }
    this.router.navigate(['/lobby']);
  }

  /** From the player list's kick button: look the name up for the confirmation dialog. */
  openKickConfirm(userId: string): void {
    const player = this.state()?.players.find((p) => p.userId === userId);
    if (!player) return;
    this.kickTarget.set({ userId, displayName: player.displayName });
  }

  cancelKick(): void {
    this.kickTarget.set(null);
  }

  /**
   * Only the host can do this, to anyone but themselves. Before the game
   * starts it drops the player entirely; once it's in progress it has the
   * same effect as that player quitting themselves.
   */
  async confirmKick(): Promise<void> {
    const target = this.kickTarget();
    if (!target) return;
    this.busy.set(true);
    const ack = await this.socket.kickPlayer(this.roomCode, target.userId);
    this.busy.set(false);
    this.kickTarget.set(null);
    if (!ack.ok) this.showError(ack.error ?? 'Could not remove that player.');
  }

  openPlayersDialog(): void {
    if (this.closingPlayersDialog()) return;
    this.playersDialogOpen.set(true);
  }

  /**
   * On mobile, the same touch that taps the close button can register as a
   * "ghost click" a moment later on whatever is now underneath it (a board
   * cell) once the dialog and its backdrop are removed from the DOM. Keep
   * the (now-disabled) dialog mounted for a beat after closing so it keeps
   * absorbing taps until that ghost click has had a chance to land on it
   * instead of the grid.
   */
  closePlayersDialog(): void {
    if (this.closingPlayersDialog()) return;
    this.closingPlayersDialog.set(true);
    setTimeout(() => {
      this.playersDialogOpen.set(false);
      this.closingPlayersDialog.set(false);
    }, 500);
  }

  openUnreadyConfirm(): void {
    this.unreadyConfirmOpen.set(true);
  }

  keepReady(): void {
    this.unreadyConfirmOpen.set(false);
  }

  /** Un-readies this player so they can reshuffle/rearrange their board. */
  async goBackToRearranging(): Promise<void> {
    this.busy.set(true);
    const ack = await this.socket.setNotReady(this.roomCode);
    if (!ack.ok) this.showError(ack.error ?? 'Could not go back to rearranging.');
    this.busy.set(false);
    this.unreadyConfirmOpen.set(false);
  }
}
