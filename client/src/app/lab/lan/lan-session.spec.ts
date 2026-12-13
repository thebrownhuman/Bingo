import { LanGuest, LanHost, MAX_CHAT, MAX_GUESTS, MAX_NAME, MAX_TEXT, parseMessage } from './lan-session';

async function until(check: () => boolean, ms = 10_000): Promise<void> {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 25));
  }
}

describe('LAN messages', () => {
  it('accepts the known messages and trims what it keeps', () => {
    expect(parseMessage(JSON.stringify({ t: 'hello', name: '  Gus  ' }))).toEqual({ t: 'hello', name: 'Gus' });
    expect(parseMessage(JSON.stringify({ t: 'inc' }))).toEqual({ t: 'inc' });
    expect(parseMessage(JSON.stringify({ t: 'chat', text: 'hi' }))).toEqual({ t: 'chat', text: 'hi' });
    expect(parseMessage(JSON.stringify({ t: 'ping', at: 12.5 }))).toEqual({ t: 'ping', at: 12.5 });
    expect(parseMessage(JSON.stringify({ t: 'hello', name: 'x'.repeat(MAX_NAME + 5) }))).toEqual({ t: 'hello', name: 'x'.repeat(MAX_NAME) });
  });

  it('drops anything a misbehaving phone might send', () => {
    for (const bad of ['nope', '{"t":"hello"}', '{"t":"chat","text":"   "}', '{"t":"ping","at":"x"}', '{"t":"boom"}', 'null', '42',
      JSON.stringify({ t: 'chat', text: 'x'.repeat(MAX_TEXT * 3) }), 'x'.repeat(20_000)]) {
      expect(parseMessage(bad)).withContext(bad.slice(0, 30)).toBeNull();
    }
    expect(parseMessage({ t: 'inc' })).toBeNull(); // not a string
  });

  it('cleans a state message: chat capped, bad lines and names dropped', () => {
    const chat = [...Array.from({ length: MAX_CHAT + 5 }, (_, i) => ({ from: 'A', text: `m${i}` })), { from: '', text: 'x' }, 7];
    const msg = parseMessage(JSON.stringify({ t: 'state', state: { counter: 3, chat, players: ['Hana', 5, 'Gus'] } }));
    expect(msg?.t).toBe('state');
    if (msg?.t !== 'state') return;
    expect(msg.state.counter).toBe(3);
    expect(msg.state.players).toEqual(['Hana', 'Gus']);
    expect(msg.state.chat.length).toBeLessThanOrEqual(MAX_CHAT);
    expect(msg.state.chat.every((c) => c.from === 'A')).toBeTrue();
  });
});

describe('LAN host and guest over a real data channel', () => {
  let host: LanHost;
  let guests: LanGuest[];

  afterEach(() => {
    host?.close();
    for (const g of guests ?? []) g.close();
  });

  it('pairs by codes, then counter and chat go through the host to everyone', async () => {
    host = new LanHost('Hana');
    guests = [new LanGuest('Gus'), new LanGuest('Ivo')];
    for (const g of guests) {
      const slot = (await host.addGuest())!;
      const reply = await g.answer(slot.offerCode()!);
      await slot.link.accept(reply);
    }
    await until(() => host.players().length === 3 && guests.every((g) => g.state().players.length === 3));
    expect(guests[1].state().players).toEqual(['Hana', 'Gus', 'Ivo']);

    guests[0].increment();
    host.increment();
    await until(() => guests.every((g) => g.state().counter === 2));
    expect(host.counter()).toBe(2);

    guests[1].say('  hello  ');
    await until(() => guests[0].state().chat.length === 1);
    expect(guests[0].state().chat).toEqual([{ from: 'Ivo', text: 'hello' }]);

    await until(() => guests[0].link.rtt() !== null && host.slots()[0].link.rtt() !== null);
  });

  it(`takes at most ${MAX_GUESTS} guests and notices one leaving`, async () => {
    host = new LanHost('Hana');
    guests = [];
    for (let i = 0; i < MAX_GUESTS; i++) {
      const g = new LanGuest(`G${i}`);
      guests.push(g);
      const slot = (await host.addGuest())!;
      await slot.link.accept(await g.answer(slot.offerCode()!));
    }
    expect(await host.addGuest()).toBeNull();
    await until(() => host.players().length === MAX_GUESTS + 1);

    guests[0].close();
    await until(() => host.slots()[0].link.status() === 'lost');
    expect(host.activeGuests()).toBe(MAX_GUESTS - 1);
    expect(host.players()).not.toContain('G0');
  });

  it('drops a player whose code could not be made, so the seat is free again', async () => {
    let failNext = true;
    host = new LanHost('Hana', () => {
      const pc = new RTCPeerConnection({ iceServers: [] });
      if (failNext) {
        failNext = false;
        spyOn(pc, 'createOffer').and.rejectWith(new Error('no network'));
      }
      return pc;
    });
    guests = [];
    await expectAsync(host.addGuest()).toBeRejectedWithError('no network');
    expect(host.slots()).toEqual([]);
    expect(host.activeGuests()).toBe(0);
    const slot = await host.addGuest();
    expect(slot?.offerCode()).toMatch(/^BL1O/);
    expect(host.activeGuests()).toBe(1);
  });

  it('refuses a second reply for the same player', async () => {
    host = new LanHost('Hana');
    guests = [new LanGuest('Gus'), new LanGuest('Ivo')];
    const slot = (await host.addGuest())!;
    const first = await guests[0].answer(slot.offerCode()!);
    const second = await guests[1].answer(slot.offerCode()!);
    await slot.link.accept(first);
    await expectAsync(slot.link.accept(second)).toBeRejectedWithError(/already used a reply code/);
  });
});
