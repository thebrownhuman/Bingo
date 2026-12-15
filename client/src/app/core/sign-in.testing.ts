import { SignInService } from './sign-in.service';

/**
 * A SignInService for specs of pages that show the passkey/Google options
 * but aren't about them: nothing offered, nothing pending, no requests.
 */
export function quietSignIn(): Partial<SignInService> {
  return {
    passkeysSupported: false,
    methods: () => Promise.resolve({ passkeys: false, google: false }),
    autofillSupported: () => Promise.resolve(false),
    takeGoogleReturn: () => null,
    cancelPasskey: () => Promise.resolve(),
    mine: () => new Promise(() => undefined),
  };
}
