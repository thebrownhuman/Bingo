import { guestRemovalMessage, removalCopy, toastRemoval } from './session-dialogs.component';
import { ToastService } from '../ui/toast.service';

describe('removalCopy', () => {
  it("says plainly that a room the server no longer has us in is lost, true whatever the cause", () => {
    const copy = removalCopy({ roomCode: 'ABCD', reason: 'gone', hostName: null });
    expect(copy.title).toBe("You're no longer in room ABCD");
    expect(copy.body).toContain('The room closed, the host removed you, you were offline too long, or it could not be brought back');
    expect(copy.body).toContain('back in the lobby');
    expect(copy.canRejoin).toBe(false);
  });

  it('falls back to "the room" without a code', () => {
    expect(removalCopy({ roomCode: null, reason: 'gone', hostName: null }).title).toBe("You're no longer in the room");
  });
});

describe('a party the host closed', () => {
  const closed = { roomCode: 'ABCD', reason: 'hostClosed' as const, hostName: 'Ben' };

  it('names the host, with no way back in', () => {
    const copy = removalCopy(closed);
    expect(copy.title).toBe('Ben closed the party');
    expect(copy.body).toContain('Room ABCD is closed');
    expect(copy.canRejoin).toBe(false);
  });

  it('gives a guest the simple closed message', () => {
    expect(guestRemovalMessage(closed)).toBe('The host closed the party.');
  });

  it('is a toast for account players, and only for this reason', () => {
    const toasts = jasmine.createSpyObj<ToastService>('ToastService', ['info']);
    expect(toastRemoval(closed, toasts)).toBe(true);
    expect(toasts.info).toHaveBeenCalledOnceWith('Ben closed the party.', jasmine.objectContaining({ icon: 'x' }));
    expect(toastRemoval({ ...closed, reason: 'closed' }, toasts)).toBe(false);
    expect(toasts.info).toHaveBeenCalledTimes(1);
  });

  it('says "This party was closed" without a name', () => {
    expect(removalCopy({ ...closed, hostName: null }).title).toBe('This party was closed');
    const toasts = jasmine.createSpyObj<ToastService>('ToastService', ['info']);
    toastRemoval({ ...closed, hostName: null }, toasts);
    expect(toasts.info).toHaveBeenCalledOnceWith('This party was closed.', jasmine.objectContaining({ icon: 'x' }));
  });
});
