import { firstValueFrom } from 'rxjs';
import { AppDialog } from '../../ui/app-dialog.service';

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

/**
 * Opens the scanner for a TV's pairing code ("Show on TV"). Resolves to the
 * code, or to `type` / `closed` / `unavailable` like openQrScanner.
 */
export async function scanTvCode(dialogs: AppDialog): Promise<{ code: string } | ScanOutcome> {
  let component;
  try {
    ({ QrScannerDialogComponent: component } = await import('./qr-scanner-dialog.component'));
  } catch {
    return 'unavailable';
  }
  const ref = dialogs.open<string>(component, { data: { mode: 'tv' } });
  const result = await firstValueFrom(ref.closed);
  if (result === 'type') return 'type';
  return typeof result === 'string' && result.length === 8 ? { code: result } : 'closed';
}
