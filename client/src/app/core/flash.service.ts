import { Injectable, signal } from '@angular/core';

/**
 * One-shot message carried across a navigation (e.g. a failed join sent back
 * to the lobby, or an expired session sent to login). The destination page
 * calls `consume()` once to show it, so it never appears twice.
 */
@Injectable({ providedIn: 'root' })
export class FlashService {
  private readonly message = signal<string | null>(null);

  set(message: string): void {
    this.message.set(message);
  }

  consume(): string | null {
    const message = this.message();
    this.message.set(null);
    return message;
  }
}
