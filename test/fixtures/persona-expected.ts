/** Hand-worked expectations for seed/persona.cypher under the three presets. */

export const PERSONA_ACCOUNT_COUNT = 28;

export interface PersonaPreset {
  lostFactors: string[];
  locked: string[];
  cycles: string[][];
  takeoverReach: string[];
  /** Advisor, in rank order: [target, locked after, accounts won back]. */
  fixes: [string, number, string[]][];
}

const PHONE_LOCKED = [
  'bank', 'card', 'carrier', 'forum', 'gaming', 'gov_id', 'insurance', 'invest', 'mail', 'mail_backup',
  'messenger', 'music', 'payments', 'rides', 'shopping', 'social', 'streaming', 'tax', 'travel',
];

/** Won back by one new path on the primary email when the phone is gone. */
const MAIL_CASCADE = [
  'carrier', 'forum', 'gaming', 'mail', 'mail_backup', 'music', 'rides', 'shopping', 'social', 'streaming', 'travel',
];

export const PERSONA_PRESETS: Record<string, PersonaPreset> = {
  phone_stolen_abroad: {
    lostFactors: ['codes_mail', 'passkey_phone', 'phone', 'sim', 'totp', 'vault_kit'],
    locked: PHONE_LOCKED,
    cycles: [['mail', 'mail_backup']],
    takeoverReach: [],
    fixes: [
      ['mail', 8, MAIL_CASCADE],
      ['bank', 16, ['bank', 'card', 'tax']],
      ['gov_id', 18, ['gov_id']],
    ],
  },
  devices_lost_home: {
    lostFactors: ['codes_mail', 'laptop', 'passkey_laptop', 'passkey_phone', 'phone', 'sim', 'totp', 'vault_kit'],
    // Only health, work_mail and work_chat survive.
    locked: [...PHONE_LOCKED, 'cloud', 'code', 'phone_id', 'photos', 'university', 'vault'].sort(),
    cycles: [
      ['cloud', 'vault'],
      ['mail', 'mail_backup'],
    ],
    takeoverReach: [],
    fixes: [
      ['mail', 13, [...MAIL_CASCADE, 'university'].sort()],
      ['bank', 22, ['bank', 'card', 'tax']],
      ['cloud', 22, ['cloud', 'photos', 'vault']],
    ],
  },
  email_takeover: {
    lostFactors: [],
    // The primary email, the reach, and three accounts that need the taken email.
    locked: [
      'carrier', 'forum', 'gaming', 'insurance', 'invest', 'mail', 'mail_backup', 'music', 'rides', 'shopping',
      'social', 'streaming', 'travel', 'university',
    ],
    cycles: [],
    takeoverReach: [
      'carrier', 'forum', 'mail_backup', 'music', 'rides', 'shopping', 'social', 'streaming', 'travel', 'university',
    ],
    // Closing attacker paths (remove_path) wins back accounts in the reach.
    fixes: [
      ['mail_backup', 11, ['forum', 'mail_backup', 'university']],
      ['social', 12, ['music', 'social']],
      ['carrier', 13, ['carrier']],
    ],
  },
};
