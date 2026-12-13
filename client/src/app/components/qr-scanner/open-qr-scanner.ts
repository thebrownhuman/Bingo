import { firstValueFrom } from 'rxjs';
import { AppDialog } from '../../ui/app-dialog.service';
import type { ScanRequest, ScanResult } from './qr-scanner-dialog.component';

/** How the scanner dialog ended, for its opener: `type` means "focus the code box". */
export type ScanOutcome = 'type' | 'closed' | 'unavailable';

/**
 * Opens "Scan to join". The dialog, its camera code and the QR decoder load
 * only now (their own lazy chunks), so pages that offer scanning stay small.
 * A successful scan navigates by itself; the opener only handles the rest.
 */
export async function openQrScanner(dialogs: AppDialog): Promise<ScanOutcome> {
  let component;
  try {
    ({ QrScannerDialogComponent: component } = await import('./qr-scanner-dialog.component'));
  } catch {
    return 'unavailable';
  }
  const ref = dialogs.open<string>(component);
  return (await firstValueFrom(ref.closed)) === 'type' ? 'type' : 'closed';
}

/** What {@link scanFor} resolves to: the accepted value, or how the dialog ended without one. */
export type ScanForOutcome = { scanned: string } | 'type' | 'closed' | 'unavailable';

/** Opens the same scanner for other codes (see {@link ScanRequest}); nothing navigates. */
export async function scanFor(dialogs: AppDialog, request: ScanRequest): Promise<ScanForOutcome> {
  let component;
  try {
    ({ QrScannerDialogComponent: component } = await import('./qr-scanner-dialog.component'));
  } catch {
    return 'unavailable';
  }
  const ref = dialogs.open<ScanResult | string, ScanRequest>(component, { data: request });
  const result = await firstValueFrom(ref.closed);
  if (typeof result === 'object' && result && typeof result.scanned === 'string') return { scanned: result.scanned };
  return result === 'type' ? 'type' : 'closed';
}
