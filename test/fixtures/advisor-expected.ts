/**
 * Hand-worked expectations for advisor.cypher. Written before advisor.ts.
 *
 * Ranking rules: fewest locked accounts after; then cheapest kind (remove path,
 * backup codes, trusted contact, second email, hardware key, harden path); then
 * the account more paths need (mail 3, bank 2, alt 1, others 0); then id. A fix
 * that regains only accounts that a higher fix already regains is not listed. A
 * fix with the same regained set is listed as an alternative of the higher one.
 */
import type { FixKind } from '../../src/core/advisor';
import type { Scenario } from '../../src/core/scenarios';

export interface ExpectedAdvice {
  name: string;
  scenario: Scenario;
  before: number;
  /** [kind, target, after, regained] in rank order. */
  fixes: [string, string, number, string[]][];
  unfixable: string[];
  /** Locked non-excluded accounts x 4 additive kinds, plus 2 per attacker path when takeoverReach > 0. */
  scored: number;
}

const ALL = ['alt', 'bank', 'card', 'mail', 'orphan', 'shop', 'tax', 'wall'];

export const ADVISOR_CASES: ExpectedAdvice[] = [
  {
    // wall stays. A path on mail or on alt opens both (cycle), and shop. tax needs bank too.
    name: 'phone and home lost',
    scenario: { locations: ['phone', 'home'] },
    before: 7,
    fixes: [
      ['backup_codes', 'mail', 4, ['alt', 'mail', 'shop']],
      ['backup_codes', 'bank', 5, ['bank', 'card']],
      // card (6) is inside the bank fix, so the next one listed is orphan.
      ['backup_codes', 'orphan', 6, ['orphan']],
    ],
    unfixable: [],
    scored: 28,
  },
  {
    name: 'every factor lost',
    scenario: { factors: ['pw', 'sim', 'codes'] },
    before: 8,
    fixes: [
      ['backup_codes', 'mail', 5, ['alt', 'mail', 'shop']],
      ['backup_codes', 'bank', 6, ['bank', 'card']],
      ['backup_codes', 'orphan', 7, ['orphan']],
    ],
    unfixable: [],
    scored: 32,
  },
  {
    // The attacker reaches alt and shop. tax needs the taken mail, so a new path on it helps.
    name: 'mail taken over',
    scenario: { takeover: ['mail'] },
    before: 5,
    fixes: [
      ['backup_codes', 'orphan', 4, ['orphan']],
      ['backup_codes', 'tax', 4, ['tax']],
    ],
    unfixable: ['alt', 'mail', 'shop'],
    scored: 12,
  },
  {
    name: 'no loss',
    scenario: {},
    before: 1,
    fixes: [['backup_codes', 'orphan', 0, ['orphan']]],
    unfixable: [],
    scored: 4,
  },
  {
    // The second place is lost too, so codes there (also behind the second email) do not help.
    name: 'the second place is lost as well',
    scenario: { locations: ['phone', 'home', 'second_place'] },
    before: 7,
    fixes: [
      ['trusted_contact', 'mail', 4, ['alt', 'mail', 'shop']],
      ['trusted_contact', 'bank', 5, ['bank', 'card']],
      ['trusted_contact', 'orphan', 6, ['orphan']],
    ],
    unfixable: [],
    scored: 28,
  },
  {
    name: 'every place a fix could use is lost',
    scenario: { locations: ['phone', 'home', 'second_place', 'person', 'carried'] },
    before: 7,
    fixes: [],
    unfixable: [],
    scored: 28,
  },
  {
    name: 'every account lost by hand',
    scenario: { accounts: ALL },
    before: 8,
    fixes: [],
    unfixable: ALL,
    scored: 0,
  },
];

/** Alternatives of the first fix under "phone and home lost", in rank order. */
export const ADVISOR_MAIL_ALTERNATIVES = [
  'backup_codes:alt',
  'trusted_contact:mail',
  'trusted_contact:alt',
  'second_email:mail',
  'second_email:alt',
  'hardware_key:mail',
  'hardware_key:alt',
];

/** Break-glass lines under no loss and with the phone location lost. */
export const SHEET_NO_LOSS = [
  '1. Bank via Memorised password (memory) + Phone number (phone)',
  '2. Mail via Memorised password (memory) + Phone number (phone)',
  '3. Wallet via Memorised password (memory)',
  '4. Alt mail via Mail',
  '5. Card via Bank',
  '6. Shop via Mail',
  '7. Tax via Bank + Mail',
];

export const SHEET_PHONE_LOST = [
  '1. Mail via Printed codes (home)',
  '2. Wallet via Memorised password (memory)',
  '3. Alt mail via Mail',
  '4. Shop via Mail',
];

/** Hand-worked expectation for seed/persona.cypher under "Primary email taken over". */
export const PERSONA_TAKEOVER_ADVICE: {
  before: number;
  fixes: {
    kind: FixKind;
    target: string;
    path: string;
    via: string[];
    after: number;
    regained: string[];
    alternatives: { kind: FixKind; target: string; path: string; via: string[] }[];
  }[];
  unfixable: string[];
  scored: number;
} = {
  before: 14,
  fixes: [
    {
      kind: 'remove_path',
      target: 'mail_backup',
      path: 'mail_backup.p2',
      via: ['mail'],
      after: 11,
      regained: ['forum', 'mail_backup', 'university'],
      alternatives: [{ kind: 'harden_path', target: 'mail_backup', path: 'mail_backup.p2', via: ['mail'] }],
    },
    {
      kind: 'remove_path',
      target: 'social',
      path: 'social.p1',
      via: ['mail'],
      after: 12,
      regained: ['music', 'social'],
      alternatives: [{ kind: 'harden_path', target: 'social', path: 'social.p1', via: ['mail'] }],
    },
    {
      kind: 'remove_path',
      target: 'carrier',
      path: 'carrier.p2',
      via: ['mail'],
      after: 13,
      regained: ['carrier'],
      alternatives: [{ kind: 'harden_path', target: 'carrier', path: 'carrier.p2', via: ['mail'] }],
    },
  ],
  unfixable: ['mail', 'streaming', 'travel'],
  scored: 32,
};
