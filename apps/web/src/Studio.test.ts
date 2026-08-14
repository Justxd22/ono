import { describe, expect, it } from 'vitest';
import { calculateTransactionReview } from './Studio';

const valid = {
  burn: 50_000n,
  primaryFee: 1_000n,
  replacementFee: 2_000n,
  cancelFee: 3_000n,
  inputSats: 100_000n,
  refundScript: `0014${'11'.repeat(20)}`,
  epoch: 324_000,
};

describe('mandatory transaction review', () => {
  it('states exact slots, refund, maximum fee, and maximum credible loss', () => {
    expect(calculateTransactionReview(valid)).toEqual({
      burn: 50_000n,
      maximumFee: 3_000n,
      maximumLoss: 53_000n,
      cancelRefund: 97_000n,
      refundScript: valid.refundScript,
      slots: '324,001 and 324,002',
      complete: true,
    });
  });

  it('fails closed without verified timing or strictly increasing fees', () => {
    expect(calculateTransactionReview({ ...valid, epoch: undefined }).complete).toBe(false);
    expect(calculateTransactionReview({ ...valid, replacementFee: 1_000n }).complete).toBe(false);
    expect(calculateTransactionReview({ ...valid, inputSats: 2_000n }).complete).toBe(false);
    expect(calculateTransactionReview({ ...valid, refundScript: 'not-hex' }).complete).toBe(false);
  });
});
