import { DialogRef } from '@angular/cdk/dialog';
import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  OnDestroy,
  computed,
  inject,
  signal,
  viewChild,
} from '@angular/core';
import { AuthService } from '../../core/auth.service';
import { PublicAvatar, randomAvatar } from '../../core/avatars';
import { ProfileService } from '../../core/profile.service';
import { AvatarComponent } from '../../ui/avatar.component';
import { ButtonComponent } from '../../ui/button.component';
import { DialogShellComponent } from '../../ui/dialog-shell.component';
import { IconComponent } from '../../ui/icon.component';
import { EmojiChoice, EmojiPickerComponent } from './emoji-picker.component';
import { I18nService } from '../../i18n/i18n.service';
import { TPipe, TrPipe } from '../../i18n/t.pipe';
import {
  CropState,
  MAX_ZOOM,
  MIN_ZOOM,
  PHOTO_SIZE,
  clampCrop,
  decodeImage,
  drawCrop,
  encodePhoto,
  zoomCrop,
} from './photo-crop';

type Tab = 'emoji' | 'photo';

/** Accepted picks; anything else gets a plain message before any upload. */
const PICKABLE = /^image\/(jpeg|png|webp|heic|heif|avif|gif|bmp)$/i;
/** Viewport side in canvas pixels (the canvas is shown smaller, so the preview stays sharp). */
const VIEW = 512;
const PAN_STEP = 16;

export function uploadErrorMessage(err: unknown): string {
  const status = (err as { status?: number })?.status;
  if (status === 413) return 'That photo is too big. Try a smaller one.';
  if (status === 415) return 'That file isn’t a photo we can use. Try a JPEG, PNG or WebP.';
  if (status === 429) return 'Too many uploads for now. Try again in a while.';
  if (status === 0) return 'Can’t reach the server. Check your connection.';
  return (err as { error?: { error?: { message?: string } } })?.error?.error?.message ?? 'Could not save your avatar.';
}

/**
 * Edit your avatar: an emoji on a colour, or your own photo, cropped square
 * here (drag to move, slider or wheel to zoom), resized to 256 px and sent
 * as a small WebP (JPEG where WebP can't be encoded). Closes with the new
 * avatar, or undefined if nothing changed.
 */
@Component({
  selector: 'app-avatar-editor',
  imports: [TPipe, TrPipe, AvatarComponent, ButtonComponent, DialogShellComponent, EmojiPickerComponent, IconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <app-dialog-shell closable [heading]="'ae.title' | t">
      <div class="ae__preview">
        <app-avatar size="lg" [name]="name" [avatar]="preview()" />
        <p class="sm muted">{{ 'ae.everyone' | t }}</p>
      </div>
      <div dialogExtra class="stack ae">
        <div class="seg" role="tablist" [attr.aria-label]="'ae.type' | t">
          <button type="button" role="tab" class="js-tab-emoji" [attr.aria-selected]="tab() === 'emoji'" (click)="tab.set('emoji')">{{ 'ep.emoji' | t }}</button>
          <button type="button" role="tab" class="js-tab-photo" [attr.aria-selected]="tab() === 'photo'" (click)="tab.set('photo')">{{ 'ae.photo' | t }}</button>
        </div>

        @if (error(); as e) {
          <p class="notice notice--error js-avatar-error" role="alert"><svg icon="alert" /><span>{{ e | tr }}</span></p>
        }

        @if (tab() === 'emoji') {
          <app-emoji-picker name="mine" [value]="emoji()" (changed)="emoji.set($event)" />
          <button type="button" class="btn btn--primary btn--block js-save-emoji" [busy]="busy()" (click)="saveEmoji()">
            <svg icon="check" />{{ 'ae.useEmoji' | t }}
          </button>
        } @else {
          <input #file type="file" class="vh js-photo-file" accept="image/*" (change)="picked($event)" tabindex="-1" aria-hidden="true" />
          <input #camera type="file" class="vh" accept="image/*" capture="user" (change)="picked($event)" tabindex="-1" aria-hidden="true" />
          @if (hasImage()) {
            <div class="ae__crop">
              <canvas #cropCanvas class="ae__canvas js-crop" [attr.width]="view" [attr.height]="view" tabindex="0"
                      role="img" [attr.aria-label]="'ae.crop' | t"
                      (pointerdown)="dragStart($event)" (pointermove)="dragMove($event)" (pointerup)="dragEnd($event)"
                      (pointercancel)="dragEnd($event)" (wheel)="wheel($event)" (keydown)="key($event)"></canvas>
              <label class="ae__zoom">
                <svg icon="minus" />
                <input type="range" class="js-zoom" [attr.aria-label]="'ae.zoom' | t" [min]="minZoom" [max]="maxZoom" step="0.01"
                       [value]="crop().zoom" (input)="zoomTo(+$any($event.target).value)" />
                <svg icon="plus" />
              </label>
            </div>
            <div class="row ae__row">
              <button type="button" class="btn btn--ghost" (click)="file.click()">{{ 'ae.another' | t }}</button>
              <button type="button" class="btn btn--primary js-save-photo" [busy]="busy()" (click)="savePhoto()">
                <svg icon="check" />{{ 'ae.usePhoto' | t }}
              </button>
            </div>
          } @else {
            <p class="sm muted">{{ 'ae.cropHelp' | t }}</p>
            <div class="row ae__row">
              <button type="button" class="btn js-pick-photo" (click)="file.click()">{{ 'ae.choose' | t }}</button>
              <button type="button" class="btn btn--ghost" (click)="camera.click()">{{ 'ae.take' | t }}</button>
            </div>
          }
          @if (current()?.photoUrl) {
            <button type="button" class="btn btn--ghost btn--block js-remove-photo" [busy]="busy()" (click)="removePhoto()">
              <svg icon="x" />{{ 'ae.remove' | t }}
            </button>
          }
        }
      </div>
    </app-dialog-shell>
  `,
  styles: `
    .ae__preview{display:flex;align-items:center;gap:var(--s-3)}
    .ae{gap:var(--s-3)}
    .ae__crop{display:flex;flex-direction:column;align-items:center;gap:var(--s-3)}
    .ae__canvas{width:min(260px,100%);aspect-ratio:1;border-radius:50%;background:var(--inset);touch-action:none;cursor:grab;
      border:var(--bw-edge) solid var(--edge);box-shadow:var(--lift-2)}
    .ae__canvas:active{cursor:grabbing}
    .ae__canvas:focus-visible{outline:3px solid var(--edge);outline-offset:4px}
    .ae__zoom{display:flex;align-items:center;gap:var(--s-2);width:min(260px,100%);color:var(--ink-2)}
    .ae__zoom input{flex:1;accent-color:var(--red, currentColor);min-height:32px}
    .ae__row{flex-wrap:wrap;gap:var(--s-2)}
    .ae__row .btn{flex:1 1 140px}
  `,
})
export class AvatarEditorComponent implements OnDestroy {
  private readonly profiles = inject(ProfileService);
  private readonly ref = inject<DialogRef<PublicAvatar | null>>(DialogRef);
  protected readonly name = inject(AuthService).user?.displayName ?? '';

  protected readonly view = VIEW;
  protected readonly minZoom = MIN_ZOOM;
  protected readonly maxZoom = MAX_ZOOM;

  protected readonly current = this.profiles.myAvatar;
  protected readonly tab = signal<Tab>(this.current()?.photoUrl ? 'photo' : 'emoji');
  protected readonly emoji = signal<EmojiChoice>(
    this.current()?.emoji && this.current()?.color ? { emoji: this.current()!.emoji, color: this.current()!.color } : randomAvatar(),
  );
  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly hasImage = signal(false);
  protected readonly crop = signal<CropState>({ zoom: 1, x: 0, y: 0 });
  /** The live preview: the emoji you're trying, else what you have. */
  protected readonly preview = computed<PublicAvatar | null>(() =>
    this.tab() === 'emoji' ? { ...this.emoji(), photoUrl: null } : this.current() ?? null,
  );

  private readonly canvas = viewChild<ElementRef<HTMLCanvasElement>>('cropCanvas');
  private image: { image: CanvasImageSource; width: number; height: number; close: () => void } | null = null;
  private drag: { id: number; x: number; y: number; startX: number; startY: number } | null = null;

  ngOnDestroy(): void {
    this.image?.close();
  }

  protected async saveEmoji(): Promise<void> {
    if (this.busy()) return;
    const { emoji, color } = this.emoji();
    await this.run(() => this.profiles.setEmoji(emoji, color));
  }

  protected async picked(event: Event): Promise<void> {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    this.error.set(null);
    if (file.type && !PICKABLE.test(file.type)) {
      this.error.set('Pick a photo (JPEG, PNG, WebP or HEIC).');
      return;
    }
    if (file.size > 40 * 1024 * 1024) {
      this.error.set('That photo is too big to open here.');
      return;
    }
    try {
      const decoded = await decodeImage(file);
      this.image?.close();
      this.image = decoded;
      this.crop.set({ zoom: 1, x: 0, y: 0 });
      this.hasImage.set(true);
      queueMicrotask(() => this.redraw());
      setTimeout(() => this.redraw());
    } catch {
      this.error.set('Couldn’t open that photo. Try another one.');
    }
  }

  protected async savePhoto(): Promise<void> {
    if (this.busy() || !this.image) return;
    const out = document.createElement('canvas');
    out.width = PHOTO_SIZE;
    out.height = PHOTO_SIZE;
    const ctx = out.getContext('2d');
    if (!ctx) {
      this.error.set('This browser can’t crop photos.');
      return;
    }
    const { image, width, height } = this.image;
    drawCrop(ctx, image, width, height, VIEW, this.crop(), PHOTO_SIZE);
    await this.run(async () => this.profiles.uploadPhoto(await encodePhoto(out)));
  }

  protected async removePhoto(): Promise<void> {
    await this.run(() => this.profiles.removePhoto());
  }

  private async run(action: () => Promise<PublicAvatar | null>): Promise<void> {
    this.busy.set(true);
    this.error.set(null);
    try {
      this.ref.close(await action());
    } catch (err) {
      this.error.set(uploadErrorMessage(err));
    } finally {
      this.busy.set(false);
    }
  }

  // --- crop interaction -------------------------------------------------

  protected zoomTo(zoom: number): void {
    if (!this.image) return;
    const { width, height } = this.image;
    this.crop.set(zoomCrop(width, height, VIEW, this.crop(), zoom));
    this.redraw();
  }

  protected wheel(event: WheelEvent): void {
    event.preventDefault();
    this.zoomTo(this.crop().zoom * (event.deltaY < 0 ? 1.08 : 1 / 1.08));
  }

  protected dragStart(event: PointerEvent): void {
    const el = event.currentTarget as HTMLCanvasElement;
    el.setPointerCapture?.(event.pointerId);
    this.drag = { id: event.pointerId, x: event.clientX, y: event.clientY, startX: this.crop().x, startY: this.crop().y };
  }

  protected dragMove(event: PointerEvent): void {
    if (!this.drag || this.drag.id !== event.pointerId || !this.image) return;
    const el = event.currentTarget as HTMLCanvasElement;
    // Pointer moves are in CSS pixels; the crop is in canvas pixels.
    const k = VIEW / Math.max(1, el.getBoundingClientRect().width);
    this.pan(this.drag.startX + (event.clientX - this.drag.x) * k, this.drag.startY + (event.clientY - this.drag.y) * k);
  }

  protected dragEnd(event: PointerEvent): void {
    if (this.drag?.id === event.pointerId) this.drag = null;
  }

  protected key(event: KeyboardEvent): void {
    const moves: Record<string, [number, number]> = {
      ArrowLeft: [-PAN_STEP, 0],
      ArrowRight: [PAN_STEP, 0],
      ArrowUp: [0, -PAN_STEP],
      ArrowDown: [0, PAN_STEP],
    };
    const move = moves[event.key];
    if (move) {
      event.preventDefault();
      this.pan(this.crop().x + move[0], this.crop().y + move[1]);
    } else if (event.key === '+' || event.key === '=') {
      this.zoomTo(this.crop().zoom + 0.1);
    } else if (event.key === '-') {
      this.zoomTo(this.crop().zoom - 0.1);
    }
  }

  private pan(x: number, y: number): void {
    if (!this.image) return;
    const { width, height } = this.image;
    this.crop.set(clampCrop(width, height, VIEW, { zoom: this.crop().zoom, x, y }));
    this.redraw();
  }

  private redraw(): void {
    const ctx = this.canvas()?.nativeElement.getContext('2d');
    if (!ctx || !this.image) return;
    const { image, width, height } = this.image;
    drawCrop(ctx, image, width, height, VIEW, this.crop(), VIEW);
  }
}
