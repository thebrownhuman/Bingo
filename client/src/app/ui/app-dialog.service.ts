import { Dialog, DialogRef } from '@angular/cdk/dialog';
import { ComponentType } from '@angular/cdk/portal';
import { Injectable, TemplateRef, inject } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { ConfirmDialogComponent, ConfirmOptions } from './confirm-dialog.component';
import { OverlayCloseGuard } from './overlay-close-guard';

export interface OpenOptions<D> {
  data?: D;
  /** Destructive confirms: `alertdialog`, initial focus on Cancel (`.js-cancel`). */
  destructive?: boolean;
  /** Block Esc / scrim close (the content must offer its own way out). */
  disableClose?: boolean;
}

let nextDialogId = 0;

/** Opens dialogs with the app's shared CDK config (scrim, ids, focus rules). */
@Injectable({ providedIn: 'root' })
export class AppDialog {
  private readonly dialog = inject(Dialog);
  /** Created with the first dialog so it sees every close (mobile ghost-click guard). */
  private readonly closeGuard = inject(OverlayCloseGuard);

  open<R = unknown, D = unknown, C = unknown>(
    content: ComponentType<C> | TemplateRef<C>,
    options: OpenOptions<D> = {},
  ): DialogRef<R, C> {
    const id = `app-dlg-${++nextDialogId}`;
    return this.dialog.open<R, D, C>(content, {
      id,
      data: options.data,
      role: options.destructive ? 'alertdialog' : 'dialog',
      ariaModal: true,
      ariaLabelledBy: `${id}-title`,
      ariaDescribedBy: `${id}-body`,
      autoFocus: options.destructive ? '.js-cancel' : 'first-tabbable',
      restoreFocus: true,
      hasBackdrop: true,
      backdropClass: 'scrim',
      panelClass: 'app-dialog-pane',
      disableClose: options.disableClose ?? false,
      closeOnNavigation: true,
    });
  }

  /** Resolves true only when the confirm button is used (Esc / scrim / Cancel give false). */
  async confirm(options: ConfirmOptions): Promise<boolean> {
    const ref = this.open<boolean, ConfirmOptions, ConfirmDialogComponent>(ConfirmDialogComponent, {
      data: options,
      destructive: options.destructive,
    });
    return (await firstValueFrom(ref.closed)) === true;
  }

  closeAll(): void {
    this.dialog.closeAll();
  }
}
