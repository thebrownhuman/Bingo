import { DIALOG_DATA, DialogRef } from '@angular/cdk/dialog';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { BROWSER_WINDOW } from '../../core/browser-window';
import { DETECTOR_FAILS_BEFORE_FALLBACK, FRAME_DECODER_LOADER, FrameDecoder, loadFrameDecoder } from './qr-decoder';
import { NOT_OURS_CLEAR_MS, NOT_OURS_MESSAGE, QrScannerDialogComponent, SCAN_MESSAGES, ScanRequest } from './qr-scanner-dialog.component';

async function until(check: () => boolean, ms = 3000): Promise<void> {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error('Timed out waiting');
    await new Promise((r) => setTimeout(r, 10));
  }
}

/** A real MediaStream with a live video track (so stop() and readyState are real). */
function liveStream(): MediaStream {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 16;
  canvas.getContext('2d')!.fillRect(0, 0, 16, 16);
  return canvas.captureStream(1);
}

function mediaError(name: string): DOMException {
  return new DOMException('nope', name);
}

interface Setup {
  getUserMedia?: jasmine.Spy | null;
  secure?: boolean;
  /** Values the fake decoder reports for successive frames (last one repeats). */
  frames?: string[][];
  decoderFails?: boolean;
  /** Use the real loader with this window-level BarcodeDetector instead of a fake loader. */
  barcodeDetector?: unknown;
  /** Scan for other codes (the LAN lab) instead of join links. */
  request?: ScanRequest;
}

describe('QrScannerDialogComponent', () => {
  let fixture: ComponentFixture<QrScannerDialogComponent>;
  let el: HTMLElement;
  let close: jasmine.Spy;
  let navigateByUrl: jasmine.Spy;
  let stream: MediaStream;
  let getUserMedia: jasmine.Spy;
  let loader: jasmine.Spy;

  async function setup(opts: Setup = {}): Promise<void> {
    stream = liveStream();
    getUserMedia = opts.getUserMedia ?? jasmine.createSpy('getUserMedia').and.callFake(async () => stream);
    const frames = opts.frames ?? [[]];
    let frame = 0;
    const decode: FrameDecoder = async () => frames[Math.min(frame++, frames.length - 1)];
    const win = {
      isSecureContext: opts.secure ?? true,
      navigator: opts.getUserMedia === null ? {} : { mediaDevices: { getUserMedia } },
      document,
      BarcodeDetector: opts.barcodeDetector,
    } as unknown as Window;
    loader = opts.barcodeDetector
      ? jasmine.createSpy('loader').and.callFake(loadFrameDecoder)
      : jasmine.createSpy('loader').and.callFake(async () => {
          if (opts.decoderFails) throw new Error('chunk failed');
          return decode;
        });

    close = jasmine.createSpy('close');
    await TestBed.configureTestingModule({
      imports: [QrScannerDialogComponent],
      providers: [
        provideRouter([]),
        { provide: BROWSER_WINDOW, useValue: win },
        { provide: FRAME_DECODER_LOADER, useValue: loader },
        { provide: DialogRef, useValue: { close, config: {} } },
        ...(opts.request ? [{ provide: DIALOG_DATA, useValue: opts.request }] : []),
      ],
    }).compileComponents();
    navigateByUrl = spyOn(TestBed.inject(Router), 'navigateByUrl').and.resolveTo(true);
    fixture = TestBed.createComponent(QrScannerDialogComponent);
    el = fixture.nativeElement;
    fixture.detectChanges();
  }

  const status = () => el.querySelector('.js-scan-status')!.textContent!.trim();
  const settle = async (check: () => boolean) =>
    until(() => {
      fixture.detectChanges();
      return check();
    });
  const allEnded = () => stream.getTracks().every((t) => t.readyState === 'ended');
  const ourLink = (code: string) => new URL(`join/${code}`, document.baseURI).href;

  it('opens the back camera and shows a labelled, live status', async () => {
    await setup();
    await settle(() => fixture.componentInstance.state() === 'scanning');
    expect(getUserMedia).toHaveBeenCalledWith({ video: { facingMode: 'environment' }, audio: false });
    expect(el.querySelector('.dialog__title')!.textContent).toContain('Scan to join');
    const live = el.querySelector('.js-scan-status')!;
    expect(live.getAttribute('aria-live')).toBe('polite');
    expect(live.getAttribute('role')).toBe('status');
    expect(status()).toBe(SCAN_MESSAGES.scanning);
    expect(el.querySelector<HTMLVideoElement>('.js-scan-video')!.srcObject).toBe(stream);
    expect(allEnded()).toBeFalse();
  });

  describe('scanning for other codes', () => {
    const request: ScanRequest = {
      heading: "Scan the host's code",
      intro: 'Point the camera at the host.',
      prompt: 'Aim at the host screen.',
      accept: (v) => v.startsWith('BL1O'),
      rejected: "That's not a host code.",
      insteadLabel: 'Paste the code instead',
      instead: 'paste the code instead',
    };

    it('closes with the first value it accepts, stops the camera and navigates nowhere', async () => {
      await setup({ request, frames: [[], ['https://x.example/', 'BL1OABC']] });
      expect(el.querySelector('.dialog__title')!.textContent).toContain("Scan the host's code");
      expect(el.querySelector('.js-scan-type')!.textContent).toContain('Paste the code instead');
      await settle(() => close.calls.count() > 0);
      expect(close).toHaveBeenCalledOnceWith({ scanned: 'BL1OABC' });
      expect(navigateByUrl).not.toHaveBeenCalled();
      expect(allEnded()).toBeTrue();
    });

    it('uses its own wording, and never treats a join link as a match', async () => {
      await setup({ request, frames: [[ourLink('7K4P')]] });
      await settle(() => status() === "That's not a host code.");
      expect(navigateByUrl).not.toHaveBeenCalled();
      expect(close).not.toHaveBeenCalled();
    });

    it('offers its own way out in error messages', async () => {
      await setup({ request, getUserMedia: jasmine.createSpy().and.rejectWith(mediaError('NotFoundError')) });
      await settle(() => fixture.componentInstance.state() === 'no-camera');
      expect(status()).toBe('No camera found on this device. Paste the code instead.');
    });
  });

  it('on a valid join link: stops the camera, closes and goes to /join/CODE', async () => {
    await setup({ frames: [[], [ourLink('7k4p')]] });
    await settle(() => navigateByUrl.calls.count() > 0);
    expect(navigateByUrl).toHaveBeenCalledOnceWith('/join/7K4P');
    expect(close).toHaveBeenCalled();
    expect(allEnded()).toBeTrue();
    expect(el.querySelector<HTMLVideoElement>('.js-scan-video')!.srcObject).toBeNull();
  });

  it('accepts a bare room code', async () => {
    await setup({ frames: [['ABCD']] });
    await settle(() => navigateByUrl.calls.count() > 0);
    expect(navigateByUrl).toHaveBeenCalledWith('/join/ABCD');
  });

  it('says "not a Bingo room code" for foreign QR codes, keeps scanning and never navigates there', async () => {
    await setup({ frames: [['https://evil.example/bingo/join/7K4P'], ['https://evil.example/bingo/join/7K4P'], [ourLink('WXYZ')]] });
    await settle(() => status() === NOT_OURS_MESSAGE);
    expect(navigateByUrl).not.toHaveBeenCalled();
    expect(allEnded()).toBeFalse();
    await settle(() => navigateByUrl.calls.count() > 0);
    expect(navigateByUrl).toHaveBeenCalledOnceWith('/join/WXYZ');
  });

  it('drops the "not a Bingo room code" hint once no QR has been seen for a while', async () => {
    await setup({ frames: [['https://evil.example/'], ['https://evil.example/'], []] });
    await settle(() => status() === NOT_OURS_MESSAGE);
    const shownAt = Date.now();
    await settle(() => status() === SCAN_MESSAGES.scanning);
    const after = Date.now() - shownAt;
    expect(after).toBeGreaterThanOrEqual(NOT_OURS_CLEAR_MS - 400);
    expect(after).toBeLessThan(NOT_OURS_CLEAR_MS + 1500);
    expect(navigateByUrl).not.toHaveBeenCalled();
    expect(allEnded()).toBeFalse();
  });

  it('keeps the hint while the foreign QR stays in view', async () => {
    await setup({ frames: [['https://evil.example/']] });
    await settle(() => status() === NOT_OURS_MESSAGE);
    await new Promise((r) => setTimeout(r, NOT_OURS_CLEAR_MS + 300));
    fixture.detectChanges();
    expect(status()).toBe(NOT_OURS_MESSAGE);
  });

  it('stops every track when the dialog is closed (destroyed)', async () => {
    await setup();
    await settle(() => fixture.componentInstance.state() === 'scanning');
    fixture.destroy();
    expect(allEnded()).toBeTrue();
  });

  it('stops every track on "Type the code instead" and closes with "type"', async () => {
    await setup();
    await settle(() => fixture.componentInstance.state() === 'scanning');
    el.querySelector<HTMLButtonElement>('.js-scan-type')!.click();
    expect(allEnded()).toBeTrue();
    expect(close).toHaveBeenCalledWith('type');
  });

  it('stops a stream that arrives after the dialog closed', async () => {
    let resolve!: (s: MediaStream) => void;
    await setup({ getUserMedia: jasmine.createSpy('getUserMedia').and.returnValue(new Promise((r) => (resolve = r))) });
    await settle(() => getUserMedia.calls.count() > 0);
    fixture.destroy();
    resolve(stream);
    await until(() => allEnded());
    expect(allEnded()).toBeTrue();
  });

  it('explains a blocked camera permission and offers retry', async () => {
    await setup({ getUserMedia: jasmine.createSpy('getUserMedia').and.rejectWith(mediaError('NotAllowedError')) });
    await settle(() => fixture.componentInstance.state() === 'denied');
    expect(status()).toBe(SCAN_MESSAGES.denied);
    expect(el.querySelector('.js-scan-retry')).not.toBeNull();
    expect(el.querySelector('.js-scan-type')).not.toBeNull();
    expect(el.querySelector<HTMLElement>('.scan__view')!.hidden).toBeTrue();
  });

  it('explains a missing camera', async () => {
    await setup({ getUserMedia: jasmine.createSpy('getUserMedia').and.rejectWith(mediaError('NotFoundError')) });
    await settle(() => fixture.componentInstance.state() === 'no-camera');
    expect(status()).toBe(SCAN_MESSAGES['no-camera']);
  });

  it('explains a camera busy in another app', async () => {
    await setup({ getUserMedia: jasmine.createSpy('getUserMedia').and.rejectWith(mediaError('NotReadableError')) });
    await settle(() => fixture.componentInstance.state() === 'busy');
    expect(status()).toBe(SCAN_MESSAGES.busy);
  });

  it('explains an insecure context (plain http on a LAN host has no mediaDevices)', async () => {
    await setup({ getUserMedia: null, secure: false });
    await settle(() => fixture.componentInstance.state() === 'insecure');
    expect(status()).toBe(SCAN_MESSAGES.insecure);
    expect(el.querySelector('.js-scan-retry')).toBeNull();
    expect(el.querySelector('.js-scan-type')).not.toBeNull();
  });

  it('stops the camera and explains when the decoder fails to load', async () => {
    await setup({ decoderFails: true });
    await settle(() => fixture.componentInstance.state() === 'decoder');
    expect(status()).toBe(SCAN_MESSAGES.decoder);
    expect(allEnded()).toBeTrue();
  });

  it('retries after a failure and can then scan', async () => {
    let calls = 0;
    const gum = jasmine.createSpy('getUserMedia').and.callFake(async () => {
      if (calls++ === 0) throw mediaError('NotAllowedError');
      return stream;
    });
    await setup({ getUserMedia: gum, frames: [['ABCD']] });
    await settle(() => fixture.componentInstance.state() === 'denied');
    el.querySelector<HTMLButtonElement>('.js-scan-retry')!.click();
    await settle(() => navigateByUrl.calls.count() > 0);
    expect(navigateByUrl).toHaveBeenCalledWith('/join/ABCD');
    expect(allEnded()).toBeTrue();
  });

  it('uses the browser BarcodeDetector when it reads qr_code', async () => {
    const detect = jasmine.createSpy('detect').and.callFake(async () => [{ rawValue: ourLink('QRQR') }]);
    const formats: string[][] = [];
    class FakeDetector {
      static getSupportedFormats = async () => ['ean_13', 'qr_code'];
      constructor(options: { formats: string[] }) {
        formats.push(options.formats);
      }
      detect = detect;
    }
    await setup({ barcodeDetector: FakeDetector });
    await settle(() => navigateByUrl.calls.count() > 0);
    expect(formats).toEqual([['qr_code']]);
    expect(detect).toHaveBeenCalledWith(el.querySelector('video'));
    expect(navigateByUrl).toHaveBeenCalledWith('/join/QRQR');
    expect(allEnded()).toBeTrue();
  });
});

describe('loadFrameDecoder', () => {
  it('falls back to the JS decoder when BarcodeDetector has no qr_code', async () => {
    class NoQr {
      static getSupportedFormats = async () => ['ean_13'];
      detect = jasmine.createSpy('detect');
    }
    const win = { BarcodeDetector: NoQr, document } as unknown as Window;
    const decode = await loadFrameDecoder(win);
    // An unready video (no frame yet) reads as "nothing found", not an error.
    expect(await decode(document.createElement('video'))).toEqual([]);
  });
});

describe('loadFrameDecoder: a BarcodeDetector that keeps failing', () => {
  /** A video element that reports the given readyState (no real frames: jsqr then reads nothing). */
  function videoWithState(readyState: number): HTMLVideoElement {
    const video = document.createElement('video');
    Object.defineProperty(video, 'readyState', { get: () => readyState });
    return video;
  }

  function brokenDetector(detect: jasmine.Spy) {
    return class {
      static getSupportedFormats = async () => ['qr_code'];
      detect = detect;
    };
  }

  it(`switches to the JS decoder after ${DETECTOR_FAILS_BEFORE_FALLBACK} failures in a row on frames with data`, async () => {
    const detect = jasmine.createSpy('detect').and.rejectWith(new DOMException('broken', 'NotSupportedError'));
    const decode = await loadFrameDecoder({ BarcodeDetector: brokenDetector(detect), document } as unknown as Window);
    const video = videoWithState(4);
    for (let i = 1; i < DETECTOR_FAILS_BEFORE_FALLBACK; i++) {
      await expectAsync(decode(video)).withContext(`frame ${i}`).toBeRejected();
    }
    // The last failure is answered by jsqr instead, and jsqr keeps the job.
    await expectAsync(decode(video)).toBeResolvedTo([]);
    await expectAsync(decode(video)).toBeResolvedTo([]);
    expect(detect).toHaveBeenCalledTimes(DETECTOR_FAILS_BEFORE_FALLBACK);
  });

  it('does not count failures before the video has data', async () => {
    const detect = jasmine.createSpy('detect').and.rejectWith(new DOMException('not ready', 'InvalidStateError'));
    const decode = await loadFrameDecoder({ BarcodeDetector: brokenDetector(detect), document } as unknown as Window);
    const video = videoWithState(1);
    for (let i = 0; i < DETECTOR_FAILS_BEFORE_FALLBACK + 5; i++) await expectAsync(decode(video)).toBeRejected();
    expect(detect).toHaveBeenCalledTimes(DETECTOR_FAILS_BEFORE_FALLBACK + 5);
  });

  it('starts counting again after a frame the detector reads', async () => {
    let calls = 0;
    const detect = jasmine.createSpy('detect').and.callFake(async () => {
      if (++calls === DETECTOR_FAILS_BEFORE_FALLBACK - 1) return [];
      throw new DOMException('flaky', 'NotSupportedError');
    });
    const decode = await loadFrameDecoder({ BarcodeDetector: brokenDetector(detect), document } as unknown as Window);
    const video = videoWithState(4);
    for (let i = 0; i < 2 * DETECTOR_FAILS_BEFORE_FALLBACK - 2; i++) await decode(video).catch(() => undefined);
    // 8 failures, 1 read, then 9 more failures: never 10 in a row, so the detector is still in use.
    expect(detect).toHaveBeenCalledTimes(2 * DETECTOR_FAILS_BEFORE_FALLBACK - 2);
  });
});
