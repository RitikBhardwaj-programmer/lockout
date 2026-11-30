/**
 * Hand-checked expectations for test/fixtures/core.cypher and presets.cypher.
 * Worked out on paper from the definitions in docs/semantics.md, NOT by running
 * the code. If a test disagrees, check the paper reasoning before the code.
 */

/** Account id -> round in which it becomes recoverable. Missing = unrecoverable. */
export type Rounds = Record<string, number>;

export const CORE_ACCOUNTS = [
  'single', 'and', 'or', 'chainA', 'chainB', 'chainC', 'cycA', 'cycB', 'ringA', 'ringB',
  'nopath', 'emptypath', 'selfie', 'selfie2', 'top', 'left', 'right', 'bottom', 'blkA', 'blkB',
  'mail', 'bank', 'shop', 'safe', 'f2', 'clash', 'clash2',
] as const;

export const CORE_FACTORS = ['f1', 'f2', 'f3', 'fx'] as const;

interface CoreCase {
  name: string;
  lost: string[];
  rounds: Rounds;
  /** Path chosen per account: the smallest satisfied path id in its round. */
  via?: Record<string, string>;
  cycles: string[][];
}

const BASELINE_ROUNDS: Rounds = {
  single: 1, and: 1, or: 1, chainA: 1, ringA: 1, selfie2: 1, top: 1, mail: 1, shop: 1, clash: 1,
  chainB: 2, ringB: 2, left: 2, right: 2, bank: 2, safe: 2,
  chainC: 3, bottom: 3,
};

export const CORE_CASES: CoreCase[] = [
  {
    name: 'baseline (nothing lost)',
    lost: [],
    rounds: BASELINE_ROUNDS,
    via: {
      or: 'or.p1', // both paths open in round 1; the smaller id wins
      ringA: 'ringA.p2', // p1 needs ringB, which opens only in round 2
      selfie2: 'selfie2.p2',
      shop: 'shop.p2', // p1 needs mail, which opens in the same round, not before
      clash: 'clash.p1',
    },
    cycles: [['blkA', 'blkB'], ['cycA', 'cycB'], ['selfie']],
  },
  {
    name: 'lose f1',
    lost: ['f1'],
    rounds: { or: 1, ringA: 1, top: 1, shop: 1, clash: 1, ringB: 2, left: 2, right: 2, bottom: 3 },
    via: { or: 'or.p2' },
    cycles: [['blkA', 'blkB'], ['cycA', 'cycB'], ['selfie'], ['selfie2']],
  },
  {
    name: 'lose f2 and f3',
    lost: ['f2', 'f3'],
    rounds: { single: 1, or: 1, chainA: 1, selfie2: 1, mail: 1, chainB: 2, bank: 2, shop: 2, safe: 2 },
    via: { shop: 'shop.p1' },
    cycles: [['blkA', 'blkB'], ['cycA', 'cycB'], ['ringA', 'ringB'], ['selfie']],
  },
  {
    name: 'lose fx (breaks the blk cycle only)',
    lost: ['fx'],
    rounds: BASELINE_ROUNDS,
    cycles: [['cycA', 'cycB'], ['selfie']],
  },
  {
    name: 'lose every factor',
    lost: ['f1', 'f2', 'f3', 'fx'],
    rounds: {},
    // ringA's factor path is gone, so ringA and ringB need only each other.
    cycles: [['cycA', 'cycB'], ['ringA', 'ringB'], ['selfie'], ['selfie2']],
  },
];

/** Takeover of mail: the attacker holds only the mail account. */
export const CORE_TAKEOVER = {
  takenOver: ['mail'],
  reach: ['bank', 'shop'],
  /** The user's side: mail, bank and shop are excluded; safe needs mail. */
  rounds: Object.fromEntries(
    Object.entries(BASELINE_ROUNDS).filter(([id]) => !['mail', 'bank', 'shop', 'safe'].includes(id)),
  ) as Rounds,
  cycles: [['blkA', 'blkB'], ['cycA', 'cycB'], ['selfie']],
};

/** Missing needs per path for selected unrecoverable accounts, "lose f1" case. */
export const CORE_EXPLAIN_LOSE_F1 = {
  single: { status: 'blocked', paths: { 'single.p1': ['Factor:f1'] } },
  and: { status: 'blocked', paths: { 'and.p1': ['Factor:f1'] } }, // f2 is available, so not missing
  chainC: { status: 'blocked', paths: { 'chainC.p1': ['Account:chainB'] } },
  safe: { status: 'blocked', paths: { 'safe.p1': ['Account:mail', 'Factor:f1'] } },
  nopath: { status: 'no_paths', paths: {} },
  emptypath: { status: 'blocked', paths: { 'emptypath.p1': [] }, empty: ['emptypath.p1'] },
  clash2: { status: 'blocked', paths: { 'clash2.p1': ['Account:f2'] } },
  selfie2: { status: 'blocked', paths: { 'selfie2.p1': ['Account:selfie2'], 'selfie2.p2': ['Factor:f1'] } },
} as const;

/**
 * Single points of failure at baseline: impact = number of OTHER accounts that
 * become unrecoverable when only this item is lost. Zero-impact items omitted.
 * Order: impact desc, Factor before Account, then id.
 */
export const CORE_SPOF_BASELINE: [string, number][] = [
  ['Factor:f1', 9],
  ['Factor:f3', 6],
  ['Factor:f2', 3],
  ['Account:top', 3],
  ['Account:chainA', 2],
  ['Account:mail', 2],
  ['Account:chainB', 1],
  ['Account:left', 1],
  ['Account:right', 1],
  ['Account:ringA', 1],
];

/** Locked-out accounts per preset on presets.cypher (all 8 recoverable at baseline). */
export const PRESET_ACCOUNTS = ['email', 'bank', 'cloud', 'social', 'work', 'chat', 'photos', 'vault'];
export const PRESET_LOCKED: Record<string, string[]> = {
  phone_stolen_abroad: ['bank', 'chat', 'email', 'social'],
  devices_lost_home: ['bank', 'chat', 'email', 'social', 'work'],
  email_takeover: ['email', 'social'],
};
export const PRESET_LOST_FACTORS: Record<string, string[]> = {
  phone_stolen_abroad: ['codes_home', 'phone', 'sim', 'totp'],
  devices_lost_home: ['codes_home', 'laptop', 'passkey_laptop', 'phone', 'sim', 'totp'],
  email_takeover: [],
};
export const PRESET_TAKEOVER_REACH = ['social'];
