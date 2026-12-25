import type { Auth } from "firebase-admin/auth";

export interface Identity {
  uid: string;
  /** The verified number in E.164, when they signed in with a phone. */
  phone: string | null;
  anonymous: boolean;
}

export interface AuthService {
  /** Throws when the token is not valid. */
  verify(idToken: string): Promise<Identity>;
  /** A token outlives a deleted account by up to an hour, so check before creating a profile. */
  exists(uid: string): Promise<boolean>;
  /** Does nothing if the account is already gone. */
  delete(uid: string): Promise<void>;
}

const isMissing = (err: unknown): boolean =>
  (err as { code?: string }).code === "auth/user-not-found";

export class FirebaseAuth implements AuthService {
  constructor(private readonly auth: Auth) {}

  async verify(idToken: string): Promise<Identity> {
    const decoded = await this.auth.verifyIdToken(idToken);
    return {
      uid: decoded.uid,
      phone: decoded.phone_number ?? null,
      anonymous: decoded.firebase.sign_in_provider === "anonymous",
    };
  }

  async exists(uid: string): Promise<boolean> {
    try {
      await this.auth.getUser(uid);
      return true;
    } catch (err) {
      if (isMissing(err)) return false;
      throw err;
    }
  }

  async delete(uid: string): Promise<void> {
    try {
      await this.auth.deleteUser(uid);
    } catch (err) {
      if (!isMissing(err)) throw err;
    }
  }
}
