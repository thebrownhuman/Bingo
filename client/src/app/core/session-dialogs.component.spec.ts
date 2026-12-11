import { removalCopy } from './session-dialogs.component';

describe('removalCopy', () => {
  it("says plainly that a room the server no longer has us in is lost, true whatever the cause", () => {
    const copy = removalCopy({ roomCode: 'ABCD', reason: 'gone', message: 'You are no longer in that room.', hostName: null });
    expect(copy.title).toBe("You're no longer in room ABCD");
    expect(copy.body).toContain('The room closed, the host removed you, you were offline too long, or it could not be brought back');
    expect(copy.body).toContain('back in the lobby');
    expect(copy.canRejoin).toBe(false);
  });

  it('falls back to "the room" without a code', () => {
    expect(removalCopy({ roomCode: null, reason: 'gone', message: '', hostName: null }).title).toBe("You're no longer in the room");
  });
});
