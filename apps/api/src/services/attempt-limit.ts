type AttemptLimitOptions = {
  readonly perAddress: number;
  readonly total: number;
  readonly windowMs: number;
  readonly now?: () => number;
};

type Attempt = { readonly address: string; readonly at: number };

export type AttemptResult =
  | { readonly kind: "allowed"; readonly forgive: () => void }
  | { readonly kind: "refused"; readonly retryAfterSeconds: number };

export type AttemptLimit = (address: string) => AttemptResult;

/**
 * Limits failed attempts. Each one counts from the moment it starts, so
 * parallel guesses cannot slip past, and a success is forgiven. The total
 * holds against guesses spread over many addresses, and bounds the list.
 */
export function createAttemptLimit({
  perAddress,
  total,
  windowMs,
  now = Date.now,
}: AttemptLimitOptions): AttemptLimit {
  let attempts: readonly Attempt[] = [];

  return function take(address) {
    const at = now();
    attempts = attempts.filter((attempt) => attempt.at > at - windowMs);
    const own = attempts.filter((attempt) => attempt.address === address);
    const oldest =
      own.length >= perAddress
        ? own[0]
        : attempts.length >= total
          ? attempts[0]
          : undefined;
    if (oldest) {
      return {
        kind: "refused",
        retryAfterSeconds: Math.ceil((oldest.at + windowMs - at) / 1000),
      };
    }
    const attempt: Attempt = { address, at };
    attempts = [...attempts, attempt];
    return {
      kind: "allowed",
      forgive: () => {
        attempts = attempts.filter((other) => other !== attempt);
      },
    };
  };
}
