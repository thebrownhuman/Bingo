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
  /** Visible time; never less than {@link MIN_TOAST_MS}. */
  durationMs?: number;
}

export interface Toast {
  readonly id: number;
  readonly kind: ToastKind;
  readonly title: string;
  readonly detail?: string;
  readonly icon: IconName;
  readonly action?: ToastAction;
}

/** DESIGN 8: toasts stay at least 6 s. */
export const MIN_TOAST_MS = 6000;
/** At most this many are on screen; the rest wait their turn. */
export const MAX_VISIBLE_TOASTS = 3;

const DEFAULT_ICON: Record<ToastKind, IconName> = { info: 'info', success: 'check', warn: 'bolt', error: 'alert' };

interface Timer {
  remaining: number;
  startedAt: number;
  handle: ReturnType<typeof setTimeout> | null;
  sticky: boolean;
}

/**
 * Signal-backed toast queue (replaces Kendo's NotificationService). A toast never
 * carries the only path to something: dialogs do that.
 */
@Injectable({ providedIn: 'root' })
export class ToastService {
  private readonly queue = signal<Toast[]>([]);
  private readonly timers = new Map<number, Timer>();
  private nextId = 0;

  /** The toasts on screen, oldest first. */
  readonly visible = computed(() => this.queue().slice(0, MAX_VISIBLE_TOASTS));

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
    this.timers.set(toast.id, {
      remaining: Math.max(MIN_TOAST_MS, options.durationMs ?? MIN_TOAST_MS),
      startedAt: 0,
      handle: null,
      sticky: !!options.action,
    });
    this.queue.update((list) => [...list, toast]);
    this.startVisibleTimers();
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
    const timer = this.timers.get(id);
    if (timer?.handle) clearTimeout(timer.handle);
    this.timers.delete(id);
    this.queue.update((list) => list.filter((t) => t.id !== id));
    this.startVisibleTimers();
  }

  clear(): void {
    for (const timer of this.timers.values()) if (timer.handle) clearTimeout(timer.handle);
    this.timers.clear();
    this.queue.set([]);
  }

  runAction(toast: Toast): void {
    this.dismiss(toast.id);
    toast.action?.run();
  }

  /** Hover or focus inside a toast holds it on screen. */
  pause(id: number): void {
    const timer = this.timers.get(id);
    if (!timer?.handle) return;
    clearTimeout(timer.handle);
    timer.handle = null;
    timer.remaining = Math.max(0, timer.remaining - (Date.now() - timer.startedAt));
  }

  resume(id: number): void {
    const timer = this.timers.get(id);
    if (!timer || timer.handle || timer.sticky) return;
    if (!this.visible().some((t) => t.id === id)) return;
    // Give the reader a moment after they move away.
    timer.remaining = Math.max(timer.remaining, 1500);
    this.arm(id, timer);
  }

  private startVisibleTimers(): void {
    for (const toast of this.visible()) {
      const timer = this.timers.get(toast.id);
      if (timer && !timer.handle && !timer.sticky && timer.startedAt === 0) this.arm(toast.id, timer);
    }
  }

  private arm(id: number, timer: Timer): void {
    timer.startedAt = Date.now();
    timer.handle = setTimeout(() => this.dismiss(id), timer.remaining);
  }
}
