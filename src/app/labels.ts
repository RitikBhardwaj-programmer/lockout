/** Human words for the values the graph stores. */
import type { FactorKind } from '../core/model';

export const KIND_LABELS: Record<FactorKind, string> = {
  device: 'Device',
  phone_number: 'Phone number',
  authenticator: 'Authenticator app',
  passkey: 'Passkey',
  hardware_key: 'Hardware key',
  backup_codes: 'Backup codes',
  trusted_person: 'Trusted person',
  password: 'Something you remember',
};

/** The places the presets and the advisor know. Any other text is allowed. */
export const LOCATION_LABELS: Record<string, string> = {
  carried: 'carried with you',
  phone: 'stored on the phone',
  laptop: 'stored on the laptop',
  home: 'at home',
  memory: 'in your memory',
  person: 'with a person',
  second_place: 'in a second place',
};

const own = (labels: Record<string, string>, value: string): string =>
  Object.hasOwn(labels, value) ? labels[value]! : value;

export const kindLabel = (kind: string | undefined): string => (kind === undefined ? '' : own(KIND_LABELS, kind));

export const locationLabel = (location: string | undefined): string =>
  location === undefined ? '' : own(LOCATION_LABELS, location);

export const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;
