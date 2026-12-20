export const amountFillMaxRounds = 20;

export function amountFillHint(remaining: number): string {
  return remaining > 0 ? `正在补齐旧单金额（剩余 ${remaining} 张）…` : "";
}

/** Stops the batched backfill on cancel, failure, no remainder, no progress, or the round cap. */
export function shouldContinueAmountFill(input: {
  remaining: number;
  previousRemaining: number;
  roundsCompleted: number;
  cancelled?: boolean;
  failed?: boolean;
}): boolean {
  if (input.cancelled || input.failed) return false;
  if (input.remaining <= 0) return false;
  if (input.roundsCompleted >= amountFillMaxRounds) return false;
  if (input.remaining >= input.previousRemaining) return false;
  return true;
}
