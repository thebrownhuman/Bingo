import { TestBed, fakeAsync, flushMicrotasks, tick } from '@angular/core/testing';
import type { GlobalOptions, Options } from 'canvas-confetti';
import { BROWSER_WINDOW } from './browser-window';
import { CONFETTI_LOADER, ConfettiCreate, ConfettiService } from './confetti.service';
import { fakeWindow } from './testing/fake-window';

/** A stand-in for canvas-confetti: records what it was created with and fired. */
function fakeConfetti() {
  const fired: Options[] = [];
  const created: GlobalOptions[] = [];
  const reset = jasmine.createSpy('reset');
  const create: ConfettiCreate = (_canvas, options) => {
    created.push(options);
    const fire = (o?: Options) => {
      fired.push(o ?? {});
      return null;
    };
    return Object.assign(fire, { reset });
  };
  const loader = jasmine.createSpy('loader').and.callFake(() => Promise.resolve(create));
  return { fired, created, reset, loader };
}

describe('ConfettiService', () => {
  function setup(reducedMotion = false, storage: Record<string, string> = {}) {
    const lib = fakeConfetti();
    TestBed.configureTestingModule({
      providers: [
        { provide: BROWSER_WINDOW, useValue: fakeWindow({ reducedMotion, storage }).win },
        { provide: CONFETTI_LOADER, useValue: lib.loader },
      ],
    });
    return { svc: TestBed.inject(ConfettiService), lib, canvas: document.createElement('canvas') };
  }

  it('draws a big burst on our own canvas, without a Web Worker', fakeAsync(() => {
    const { svc, lib, canvas } = setup();
    svc.celebrate(canvas, 'big');
    flushMicrotasks();
    tick(1000);
    expect(lib.created).toEqual([{ useWorker: false, resize: true, disableForReducedMotion: true }]);
    expect(lib.fired.length).toBe(5);
    const particles = lib.fired.reduce((sum, o) => sum + (o.particleCount ?? 0), 0);
    expect(particles).toBeGreaterThan(200);
    expect(lib.fired.every((o) => o.disableForReducedMotion && o.colors?.length)).toBeTrue();
  }));

  it('keeps it to one small puff for the others', fakeAsync(() => {
    const { svc, lib, canvas } = setup();
    svc.celebrate(canvas, 'light');
    flushMicrotasks();
    tick(1000);
    expect(lib.fired.length).toBe(1);
    expect(lib.fired[0].particleCount).toBeLessThan(50);
  }));

  it('loads and draws nothing under reduced motion', fakeAsync(() => {
    const { svc, lib, canvas } = setup(true);
    expect(svc.reducedMotion()).toBeTrue();
    const stop = svc.celebrate(canvas, 'big');
    flushMicrotasks();
    tick(1000);
    expect(lib.loader).not.toHaveBeenCalled();
    expect(lib.fired).toEqual([]);
    expect(() => stop()).not.toThrow();
  }));

  it('draws nothing when Effects is Reduced or Off', fakeAsync(() => {
    for (const level of ['reduced', 'off']) {
      TestBed.resetTestingModule();
      const { svc, lib, canvas } = setup(false, { 'bingo-party-effects': level });
      expect(svc.canBurst()).withContext(level).toBeFalse();
      svc.celebrate(canvas, 'big');
      flushMicrotasks();
      tick(1000);
      expect(lib.loader).withContext(level).not.toHaveBeenCalled();
    }
  }));

  it('stop() cancels the later volleys and clears the canvas', fakeAsync(() => {
    const { svc, lib, canvas } = setup();
    const stop = svc.celebrate(canvas, 'big');
    flushMicrotasks();
    tick(0);
    expect(lib.fired.length).toBe(2);
    stop();
    tick(1000);
    expect(lib.fired.length).toBe(2);
    expect(lib.reset).toHaveBeenCalledTimes(1);
  }));

  it('never starts if stopped before the library arrives', fakeAsync(() => {
    const { svc, lib, canvas } = setup();
    const stop = svc.celebrate(canvas, 'big');
    stop();
    flushMicrotasks();
    tick(1000);
    expect(lib.created).toEqual([]);
    expect(lib.fired).toEqual([]);
  }));

  it('shrugs off a library that fails to load (offline)', fakeAsync(() => {
    const { svc, lib, canvas } = setup();
    lib.loader.and.returnValue(Promise.reject(new Error('chunk failed')));
    expect(() => svc.celebrate(canvas, 'big')).not.toThrow();
    flushMicrotasks();
    tick(1000);
    expect(lib.fired).toEqual([]);
  }));
});
