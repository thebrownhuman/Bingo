import { Injectable, computed, signal } from '@angular/core';
import { IconName } from './icon.component';

export type ToastKind = 'info' | 'success' | 'warn' | 'error';

export interface ToastAction {
  label: string;
  run: () => void;
}

export interface ToastOptions {
  kind?: ToastKind;
  /** Second, smaller line. */
  detail?: string;
  icon?: IconName;
  /** A toast with an action stays until it is used or dismissed. */
  action?: ToastAction;
}

export interface Toast {
  readonly id: number;
  readonly kind: ToastKind;
  readonly title: string;
  readonly detail?: string;
  readonly icon: IconName;
  readonly action?: ToastAction;
}

/** How long a toast stays: a glance, then it gets out of the way. Tapping closes it sooner. */
export const TOAST_MS = 2000;
/** At most this many are on screen; a newer one pushes the oldest off. */
export const MAX_VISIBLE_TOASTS = 2;

const DEFAULT_ICON: Record<ToastKind, IconName> = { info: 'info', success: 'check', warn: 'bolt', error: 'alert' };

/**
 * Signal-backed toasts: short notes at the top of the screen that close by
 * themselves after {@link TOAST_MS}. Nothing waits in a queue: a third toast
 * drops the oldest. Only a toast with an action stays until it is used or
 * dismissed. A toast never carries the only path to something: dialogs do that.
 *
 * There is no hold on hover or focus: on a phone a tap leaves the "pointer"
 * resting on the toast with no leave event to follow, which kept toasts on
 * screen for good.
 */
@Injectable({ providedIn: 'root' })
export class ToastService {
  private readonly list = signal<Toast[]>([]);
  private readonly timers = new Map<number, ReturnType<typeof setTimeout>>();
  private nextId = 0;

  /** The toasts on screen, oldest first. */
  readonly visible = computed(() => this.list().slice(-MAX_VISIBLE_TOASTS));

  show(title: string, options: ToastOptions = {}): number {
    const kind = options.kind ?? 'info';
    const toast: Toast = {
      id: ++this.nextId,
      kind,
      title,
      detail: options.detail,
      icon: options.icon ?? DEFAULT_ICON[kind],
      action: options.action,
    };
    // The same message again (a second copy, a repeat event) replaces the one on screen.
    for (const t of this.list()) {
      if (!t.action && !toast.action && t.kind === toast.kind && t.title === toast.title && t.detail === toast.detail) this.forget(t.id);
    }
    let next = [...this.list(), toast];
    // Over the limit: drop the oldest that can go (a toast waiting on its action stays).
    while (next.length > MAX_VISIBLE_TOASTS) {
      const oldest = next.find((t) => !t.action && t !== toast);
      if (!oldest) break;
      this.clearTimer(oldest.id);
      next = next.filter((t) => t !== oldest);
    }
    this.list.set(next);
    if (!toast.action) this.timers.set(toast.id, setTimeout(() => this.dismiss(toast.id), TOAST_MS));
    return toast.id;
  }

  info(title: string, options: Omit<ToastOptions, 'kind'> = {}): number {
    return this.show(title, { ...options, kind: 'info' });
  }

  success(title: string, options: Omit<ToastOptions, 'kind'> = {}): number {
    return this.show(title, { ...options, kind: 'success' });
  }

  warn(title: string, options: Omit<ToastOptions, 'kind'> = {}): number {
    return this.show(title, { ...options, kind: 'warn' });
  }

  error(title: string, options: Omit<ToastOptions, 'kind'> = {}): number {
    return this.show(title, { ...options, kind: 'error' });
  }

  dismiss(id: number): void {
    this.forget(id);
  }

  clear(): void {
    for (const handle of this.timers.values()) clearTimeout(handle);
    this.timers.clear();
    this.list.set([]);
  }

  runAction(toast: Toast): void {
    this.dismiss(toast.id);
    toast.action?.run();
  }

  private forget(id: number): void {
    this.clearTimer(id);
    if (this.list().some((t) => t.id === id)) this.list.update((list) => list.filter((t) => t.id !== id));
  }

  private clearTimer(id: number): void {
    const handle = this.timers.get(id);
    if (handle !== undefined) clearTimeout(handle);
    this.timers.delete(id);
  }
}
