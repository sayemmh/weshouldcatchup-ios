/** An error the app is meant to see. Anything else becomes a plain 500. */
export class AppError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export const badRequest = (message: string) => new AppError(400, "invalid_request", message);
export const unauthorized = () => new AppError(401, "unauthorized", "Please sign in again.");
/** Also used when something exists but is not yours, so nobody can probe for ids. */
export const notFound = () => new AppError(404, "not_found", "We couldn't find that.");
export const justMissed = () => new AppError(409, "just_missed", "You just missed them.");
export const alreadyInCall = () =>
  new AppError(409, "already_in_call", "You're already on a call.");
export const callOver = () => new AppError(409, "call_over", "That call has ended.");
export const notAround = () => new AppError(409, "not_around", "You're not around right now.");
