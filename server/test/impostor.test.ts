import { describe, expect, it } from 'vitest';
import { assessImpostor, type SearchToken } from '../src/services/impostor.js';

const held = {
  address: 'FAKEpippinMint1111111111111111111111111111',
  symbol: 'pippin',
  name: 'Pippin',
  coinId: null,
  poolTvlUsd: 0.03,
};

const realPippin: SearchToken = {
  address: 'REALpippinMint111111111111111111111111111',
  symbol: 'pippin',
  name: 'Pippin',
  coinId: 'pippin',
  reserveUsd: 2_600_000,
};

describe('assessImpostor', () => {
  it('flags an unlisted token when a listed, far more liquid mint shares its symbol', () => {
    const v = assessImpostor(held, [realPippin]);
    expect(v?.likelyOriginal.address).toBe(realPippin.address);
    expect(v?.likelyOriginal.coinId).toBe('pippin');
  });

  it('never flags a token that is itself listed on CoinGecko', () => {
    expect(assessImpostor({ ...held, coinId: 'pippin' }, [realPippin])).toBeNull();
  });

  it('ignores lookalikes with a different symbol and the token itself', () => {
    expect(assessImpostor(held, [{ ...realPippin, symbol: 'PIPPINX' }])).toBeNull();
    expect(assessImpostor(held, [{ ...realPippin, address: held.address }])).toBeNull();
  });

  it('does not flag a shared ticker when the listed lookalike has little liquidity', () => {
    const smallListed: SearchToken = { ...realPippin, coinId: 'unrelated-frank', reserveUsd: 5_448 };
    expect(assessImpostor(held, [smallListed])).toBeNull();
  });

  it('does not flag when the held token is about as liquid as the lookalike', () => {
    expect(assessImpostor({ ...held, poolTvlUsd: 1_000_000 }, [realPippin])).toBeNull();
  });

  it('flags an unlisted lookalike only when its liquidity is far deeper', () => {
    const deepUnlisted: SearchToken = { ...realPippin, coinId: null, reserveUsd: 400_000 };
    const v = assessImpostor(held, [deepUnlisted]);
    expect(v?.reason).toMatch(/far deeper pool liquidity/);
  });

  it('needs a matching name when the lookalike is not listed either', () => {
    const otherProject: SearchToken = { ...realPippin, coinId: null, name: 'Warren Currency', reserveUsd: 34_000_000 };
    expect(assessImpostor(held, [otherProject])).toBeNull();
  });
});
