import { LanLink, MAX_FRAME, MessageParser } from './lan-link';

async function until(check: () => boolean, ms = 10_000): Promise<void> {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 25));
  }
}

interface Note {
  t: 'note';
  text: string;
}

const parseNote: MessageParser<Note> = (m) => (m['t'] === 'note' && typeof m['text'] === 'string' ? { t: 'note', text: m['text'] } : null);

/** A host and a guest link, paired by codes as the phones would. */
async function pair(): Promise<[LanLink<Note, Note | object>, LanLink<Note, Note | object>]> {
  const host = new LanLink<Note, Note | object>(parseNote);
  const guest = new LanLink<Note, Note | object>(parseNote);
  const reply = await guest.answer(await host.offer());
  await host.accept(reply);
  await until(() => host.status() === 'open' && guest.status() === 'open');
  return [host, guest];
}

describe('LanLink', () => {
  let links: LanLink<Note, Note | object>[] = [];

  afterEach(() => {
    for (const l of links) l.close();
    links = [];
  });

  it('delivers what its parser accepts and drops the rest, answering pings itself', async () => {
    const [host, guest] = await pair();
    links = [host, guest];
    const got: Note[] = [];
    guest.onMessage = (m) => got.push(m);
    expect(host.send({ t: 'boom' })).toBeTrue();
    expect(host.send({ t: 'note', text: 'x'.repeat(MAX_FRAME) })).toBeTrue();
    expect(host.send({ t: 'note', text: 'hi' })).toBeTrue();
    await until(() => got.length > 0);
    expect(got).toEqual([{ t: 'note', text: 'hi' }]);
    // Round trips are measured from the pings, which never reach the parser.
    await until(() => host.rtt() !== null && guest.rtt() !== null);
    expect(host.stale()).toBeFalse();
  });

  it('says when the other phone goes, and sends nothing after', async () => {
    const [host, guest] = await pair();
    links = [host, guest];
    const ended: string[] = [];
    host.onEnd = (s) => ended.push(s);
    guest.close();
    await until(() => host.status() === 'lost');
    expect(ended).toEqual(['lost']);
    expect(host.error()).toContain('dropped');
    expect(host.send({ t: 'note', text: 'late' })).toBeFalse();
  });

  it('refuses a second reply for the same offer', async () => {
    const [host, guest] = await pair();
    const otherHost = new LanLink<Note, Note | object>(parseNote);
    const other = new LanLink<Note, Note | object>(parseNote);
    links = [host, guest, otherHost, other];
    await expectAsync(host.accept(await other.answer(await otherHost.offer()))).toBeRejected();
  });
});
