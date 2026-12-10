import { TestBed } from '@angular/core/testing';
import { SoundService } from './sound.service';

/** Just enough of an AudioContext to see what the service builds and starts. */
class FakeAudioContext {
  static instances: FakeAudioContext[] = [];
  state: AudioContextState = 'suspended';
  currentTime = 0;
  readonly destination = {};
  readonly gains: { gain: { value: number } }[] = [];
  readonly oscillators: { type: string; frequency: number | null; started: boolean }[] = [];
  readonly silentStarts: number[] = [];
  readonly resume = jasmine.createSpy('resume').and.callFake(async () => {
    this.state = 'running';
  });

  constructor() {
    FakeAudioContext.instances.push(this);
  }

  createGain() {
    const node = {
      gain: { value: 1, setValueAtTime() {}, exponentialRampToValueAtTime() {} },
      connect: (next: unknown) => next,
    };
    this.gains.push(node);
    return node;
  }

  createOscillator() {
    const record = { type: 'sine', frequency: null as number | null, started: false };
    this.oscillators.push(record);
    return {
      set type(value: string) {
        record.type = value;
      },
      frequency: { setValueAtTime: (hz: number) => (record.frequency = hz) },
      connect: (next: unknown) => next,
      start: () => (record.started = true),
      stop() {},
    };
  }

  createBuffer() {
    return {};
  }

  createBufferSource() {
    return { buffer: null, connect() {}, start: (when: number) => this.silentStarts.push(when) };
  }

  addEventListener() {}
}

describe('SoundService', () => {
  const KEY = 'bingo-party-muted';
  const w = window as unknown as Record<string, unknown>;
  let saved: unknown[];

  beforeEach(() => {
    localStorage.removeItem(KEY);
    saved = [w['AudioContext'], w['webkitAudioContext']];
    FakeAudioContext.instances = [];
  });
  afterEach(() => {
    localStorage.removeItem(KEY);
    [w['AudioContext'], w['webkitAudioContext']] = saved;
  });

  function useFakeAudio(): void {
    w['AudioContext'] = FakeAudioContext;
  }

  it('reads and persists the mute flag', () => {
    localStorage.setItem(KEY, '1');
    const svc = TestBed.inject(SoundService);
    expect(svc.muted()).toBeTrue();
    svc.toggleMute();
    expect(svc.muted()).toBeFalse();
    expect(localStorage.getItem(KEY)).toBe('0');
  });

  it('is on by default and synthesizes notes at a modest volume', () => {
    useFakeAudio();
    const svc = TestBed.inject(SoundService);
    expect(svc.muted()).toBeFalse();

    svc.yourTurn();
    const ctx = FakeAudioContext.instances.at(-1)!;
    expect(ctx.gains[0].gain.value).withContext('master volume').toBeLessThanOrEqual(0.6);
    expect(ctx.oscillators.map((o) => o.frequency)).toEqual([659.25, 987.77]);
    expect(ctx.oscillators.every((o) => o.started)).toBeTrue();
    expect(ctx.resume).toHaveBeenCalled();
  });

  it('plays a chime when a player joins', () => {
    useFakeAudio();
    TestBed.inject(SoundService).playerJoined();
    expect(FakeAudioContext.instances.at(-1)!.oscillators.length).toBe(2);
  });

  it('stays silent when muted', () => {
    useFakeAudio();
    const svc = TestBed.inject(SoundService);
    svc.setMuted(true);
    svc.numberCalled();
    svc.win();
    expect(FakeAudioContext.instances.flatMap((c) => c.oscillators)).toEqual([]);
  });

  it('unlocks audio on the first tap with a silent sample', async () => {
    useFakeAudio();
    TestBed.inject(SoundService);
    // Earlier specs' services may still listen too; each one unlocks its own context.
    document.dispatchEvent(new MouseEvent('click'));
    await Promise.resolve();
    expect(FakeAudioContext.instances.length).toBeGreaterThan(0);
    for (const ctx of FakeAudioContext.instances) {
      expect(ctx.silentStarts).toEqual([0]);
      expect(ctx.resume).toHaveBeenCalled();
      expect(ctx.state).toBe('running');
    }
  });

  it('never throws, even when muted or without AudioContext', () => {
    const svc = TestBed.inject(SoundService);
    w['AudioContext'] = undefined;
    w['webkitAudioContext'] = undefined;
    expect(() => {
      svc.yourTurn();
      svc.numberCalled();
      svc.lineCompleted();
      svc.win();
      svc.lose();
      svc.playerJoined();
    }).not.toThrow();
    svc.setMuted(true);
    expect(() => svc.win()).not.toThrow();
  });
});
