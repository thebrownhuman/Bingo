import { TestBed } from '@angular/core/testing';
import { SOUND_PRESETS, SoundName, SoundService } from './sound.service';
import { ZZFX_SAMPLE_RATE, zzfxSamples } from './zzfx';

interface FakeBuffer {
  length: number;
  sampleRate: number;
  data: Float32Array;
  getChannelData(channel: number): Float32Array;
}

/** Just enough of an AudioContext to see what the service builds and starts. */
class FakeAudioContext {
  static instances: FakeAudioContext[] = [];
  state: AudioContextState = 'suspended';
  currentTime = 0;
  readonly destination = { name: 'destination' };
  readonly gains: { gain: { value: number } }[] = [];
  readonly buffers: FakeBuffer[] = [];
  /** Every buffer source started: its buffer, where it was connected, and when. */
  readonly starts: { buffer: FakeBuffer | null; to: unknown; when: number }[] = [];
  readonly resume = jasmine.createSpy('resume').and.callFake(async () => {
    this.state = 'running';
  });

  constructor() {
    FakeAudioContext.instances.push(this);
  }

  createGain() {
    const node = { gain: { value: 1 }, connect: (next: unknown) => next };
    this.gains.push(node);
    return node;
  }

  createBuffer(_channels: number, length: number, sampleRate: number): FakeBuffer {
    const data = new Float32Array(length);
    const buffer = { length, sampleRate, data, getChannelData: () => data };
    this.buffers.push(buffer);
    return buffer;
  }

  createBufferSource() {
    let to: unknown = null;
    const source = {
      buffer: null as FakeBuffer | null,
      connect: (next: unknown) => (to = next),
      start: (when: number) => this.starts.push({ buffer: source.buffer, to, when }),
    };
    return source;
  }

  /** Game sounds, not the one-sample unlock blips. */
  get sounds() {
    return this.starts.filter((s) => (s.buffer?.length ?? 0) > 1);
  }

  /** The one-sample silent unlock buffers started. */
  get unlocks() {
    return this.starts.filter((s) => s.buffer?.length === 1);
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

  it('is on by default and plays the ZzFX preset through our own context at a modest volume', () => {
    useFakeAudio();
    const svc = TestBed.inject(SoundService);
    expect(svc.muted()).toBeFalse();

    svc.yourTurn();
    const ctx = FakeAudioContext.instances.at(-1)!;
    const master = ctx.gains[0];
    expect(master.gain.value).withContext('master volume').toBeLessThanOrEqual(0.6);
    expect(ctx.sounds.length).toBe(SOUND_PRESETS.yourTurn.length);
    expect(ctx.sounds.every((s) => s.to === master)).withContext('through the master gain').toBeTrue();
    expect(ctx.sounds.every((s) => s.buffer!.sampleRate === ZZFX_SAMPLE_RATE)).toBeTrue();
    const offsets = ctx.sounds.map((s) => s.when - ctx.sounds[0].when);
    SOUND_PRESETS.yourTurn.forEach((l, i) => expect(offsets[i]).withContext(`layer ${i} offset`).toBeCloseTo(l.at, 6));
    expect(ctx.resume).toHaveBeenCalled();
  });

  it('plays a chime when a player joins', () => {
    useFakeAudio();
    TestBed.inject(SoundService).playerJoined();
    expect(FakeAudioContext.instances.at(-1)!.sounds.length).toBe(SOUND_PRESETS.join.length);
  });

  it('renders each preset once and replays the same buffers', () => {
    useFakeAudio();
    const svc = TestBed.inject(SoundService);
    svc.numberCalled();
    svc.numberCalled();
    const ctx = FakeAudioContext.instances.at(-1)!;
    expect(ctx.sounds.length).toBe(2);
    expect(ctx.sounds[0].buffer).toBe(ctx.sounds[1].buffer);
    expect(ctx.buffers.filter((b) => b.length > 1).length).toBe(1);
    expect(ctx.sounds[0].buffer!.data.some((v) => v !== 0)).withContext('samples copied in').toBeTrue();
  });

  it('plays every preset only when Sounds is on', () => {
    useFakeAudio();
    const svc = TestBed.inject(SoundService);
    const all = () => {
      svc.yourTurn();
      svc.playerJoined();
      svc.numberCalled();
      svc.lineCompleted();
      svc.win();
      svc.lose();
      svc.tick();
    };
    svc.setMuted(true);
    all();
    expect(FakeAudioContext.instances.flatMap((c) => c.sounds)).withContext('muted').toEqual([]);
    svc.setMuted(false);
    all();
    const total = Object.values(SOUND_PRESETS).reduce((n, layers) => n + layers.length, 0);
    expect(FakeAudioContext.instances.at(-1)!.sounds.length).toBe(total);
  });

  it('has presets that are short, never clip, and end silent (no click)', () => {
    for (const [name, layers] of Object.entries(SOUND_PRESETS) as [SoundName, (typeof SOUND_PRESETS)[SoundName]][]) {
      for (const layer of layers) {
        const samples = zzfxSamples(layer.zzfx);
        const seconds = layer.at + samples.length / ZZFX_SAMPLE_RATE;
        expect(seconds).withContext(name).toBeLessThan(1.5);
        expect(samples.every(Number.isFinite)).withContext(name).toBeTrue();
        const peak = samples.reduce((max, v) => Math.max(max, Math.abs(v)), 0);
        expect(peak).withContext(name).toBeLessThan(0.5);
        expect(peak).withContext(`${name} audible`).toBeGreaterThan(0.02);
        expect(Math.abs(samples.at(-1)!)).withContext(`${name} ends at zero`).toBeLessThan(0.002);
      }
    }
  });

  it('unlocks audio on the first tap with a silent sample', async () => {
    useFakeAudio();
    TestBed.inject(SoundService);
    // Earlier specs' services may still listen too; each one unlocks its own context.
    document.dispatchEvent(new MouseEvent('click'));
    await Promise.resolve();
    expect(FakeAudioContext.instances.length).toBeGreaterThan(0);
    for (const ctx of FakeAudioContext.instances) {
      expect(ctx.unlocks.map((s) => s.when)).toEqual([0]);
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
