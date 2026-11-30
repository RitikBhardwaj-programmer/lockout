/**
 * FR12: add, change and delete accounts, factors and recovery paths. The graph
 * holds names, kinds and places only; there is no property for a secret.
 * Deleting an item also deletes the paths that need it: a path that silently
 * lost a need would open more easily and show false safety.
 */
import { FIX_FACTOR, type FixKind, type FixRef } from '../core/advisor';
import { FACTOR_KINDS, type ItemRef, type Query } from '../core/model';
import { loadGraph, type Graph, type PathNode } from './graph';
import { kindLabel, locationLabel } from './labels';

export const NAME_LIMIT = 60;
export const PRIMARY_EMAIL = 'primary_email';
export const DEVICE_ROLES = ['phone', 'laptop'] as const;

export class EditError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'EditError';
  }
}

export interface AccountInput {
  /** Absent for a new account. */
  id?: string;
  name: string;
  primary: boolean;
}

export interface FactorInput {
  id?: string;
  name: string;
  kind: string;
  location: string;
  /** For a device: 'phone', 'laptop' or ''. */
  role: string;
}

export interface PathInput {
  id?: string;
  account: string;
  needs: ItemRef[];
}

function required(value: string, what: string): string {
  const trimmed = value.trim().replace(/\s+/g, ' ');
  if (trimmed === '') throw new EditError(`Enter ${what}.`);
  if (trimmed.length > NAME_LIMIT) throw new EditError(`Keep ${what} to ${NAME_LIMIT} characters.`);
  return trimmed;
}

function unused(base: string, used: Set<string>): string {
  if (!used.has(base)) return base;
  let n = 2;
  while (used.has(`${base}_${n}`)) n++;
  return `${base}_${n}`;
}

/** A readable id from a name. */
export function newId(name: string, used: Iterable<string>): string {
  const slug = name
    .toLowerCase()
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .replace(/[^\p{L}\p{N}]+/gu, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 40);
  return unused(slug || 'item', new Set(used));
}

export function newPathId(account: string, graph: Graph): string {
  const used = new Set(graph.paths.map((p) => p.id));
  let n = 1;
  while (used.has(`${account}.p${n}`)) n++;
  return `${account}.p${n}`;
}

function existing<T extends { id: string }>(items: T[], id: string, what: string): T {
  const item = items.find((x) => x.id === id);
  if (!item) throw new EditError(`That ${what} no longer exists.`);
  return item;
}

export async function saveAccount(q: Query, graph: Graph, input: AccountInput): Promise<string> {
  const name = required(input.name, 'an account name');
  const previous = input.id === undefined ? undefined : existing(graph.accounts, input.id, 'account');
  const id = previous?.id ?? newId(name, graph.accounts.map((a) => a.id));
  // A role this form does not know (from an imported file) is kept.
  const role = input.primary ? PRIMARY_EMAIL : previous?.role === PRIMARY_EMAIL ? null : (previous?.role ?? null);

  // The takeover preset takes every account with the role, so only one may have it.
  if (input.primary) {
    await q('MATCH (a:Account) WHERE a.role = $role AND a.id <> $id REMOVE a.role', { role: PRIMARY_EMAIL, id });
  }
  await q(
    previous
      ? 'MATCH (a:Account {id: $id}) SET a.name = $name, a.role = $role'
      : 'CREATE (:Account {id: $id, name: $name, role: $role})',
    { id, name, role },
  );
  return id;
}

export async function saveFactor(q: Query, graph: Graph, input: FactorInput): Promise<string> {
  const name = required(input.name, 'a factor name');
  const location = required(input.location, 'where it is');
  if (!(FACTOR_KINDS as readonly string[]).includes(input.kind)) throw new EditError('Choose a kind.');
  const previous = input.id === undefined ? undefined : existing(graph.factors, input.id, 'factor');
  const id = previous?.id ?? newId(name, graph.factors.map((f) => f.id));
  const role = input.kind === 'device' && input.role !== '' ? input.role : null;

  await q(
    previous
      ? 'MATCH (f:Factor {id: $id}) SET f.name = $name, f.kind = $kind, f.location = $location, f.role = $role'
      : 'CREATE (:Factor {id: $id, name: $name, kind: $kind, location: $location, role: $role})',
    { id, name, kind: input.kind, location, role },
  );
  return id;
}

const CREATE_PATH = `MATCH (a:Account {id: $account})
CREATE (a)-[:HAS_PATH]->(p:RecoveryPath {id: $id})
WITH p
MATCH (n) WHERE (n:Factor AND n.id IN $factors) OR (n:Account AND n.id IN $accounts)
CREATE (p)-[:NEEDS]->(n)`;

/** One statement, so a path is never left half changed. */
const REPLACE_PATH = `MATCH (old:RecoveryPath {id: $id})
DETACH DELETE old
WITH count(*) AS removed
${CREATE_PATH}`;

/**
 * Needs of a saved path that the path form cannot show: a need on its own
 * account (a self loop) or on a node that is neither a factor nor an account
 * (from an imported file). Saving the form would drop them and open the path.
 */
export function hiddenNeeds(path: PathNode): ItemRef[] {
  return path.needs.filter((n) => n.type === 'Other' || (n.type === 'Account' && n.id === path.account));
}

export async function savePath(q: Query, graph: Graph, input: PathInput): Promise<string> {
  existing(graph.accounts, input.account, 'account');
  if (input.id !== undefined) {
    const hidden = hiddenNeeds(existing(graph.paths, input.id, 'path'));
    if (hidden.length > 0) {
      throw new EditError(
        `This path also needs ${hidden.map((n) => n.id).join(', ')}, which this form cannot show. ` +
          'Saving would drop it, so delete the path and add a new one instead.',
      );
    }
  }
  const factors = input.needs.filter((n) => n.type === 'Factor').map((n) => existing(graph.factors, n.id, 'factor').id);
  const accounts = input.needs
    .filter((n) => n.type === 'Account')
    .map((n) => existing(graph.accounts, n.id, 'account').id);
  if (factors.length + accounts.length === 0) throw new EditError('Choose at least one thing this path needs.');
  if (accounts.includes(input.account)) throw new EditError('A path cannot need its own account.');
  if (input.id !== undefined) existing(graph.paths, input.id, 'path');
  const id = input.id ?? newPathId(input.account, graph);

  await q(input.id === undefined ? CREATE_PATH : REPLACE_PATH, { id, account: input.account, factors, accounts });
  return id;
}

export type Deletable = 'account' | 'factor' | 'path';

/** How many recovery paths go away together with an item. */
export function pathsRemovedWith(graph: Graph, type: Deletable, id: string): number {
  if (type === 'path') return 1;
  const need = type === 'account' ? 'Account' : 'Factor';
  return graph.paths.filter(
    (p) => (type === 'account' && p.account === id) || p.needs.some((n) => n.type === need && n.id === id),
  ).length;
}

const DELETE: Record<Deletable, string> = {
  account: `MATCH (a:Account {id: $id})
OPTIONAL MATCH (a)-[:HAS_PATH]->(own:RecoveryPath)
OPTIONAL MATCH (other:RecoveryPath)-[:NEEDS]->(a)
DETACH DELETE own, other, a`,
  factor: `MATCH (f:Factor {id: $id})
OPTIONAL MATCH (p:RecoveryPath)-[:NEEDS]->(f)
DETACH DELETE p, f`,
  path: 'MATCH (p:RecoveryPath {id: $id}) DETACH DELETE p',
};

export async function deleteItem(q: Query, type: Deletable, id: string): Promise<void> {
  await q(DELETE[type], { id });
}

function plannedName(prefix: string, targetName: string, suffix = ''): string {
  const full = `${prefix}${targetName}${suffix}`;
  if (full.length <= NAME_LIMIT) return full;
  const room = NAME_LIMIT - prefix.length - suffix.length - 1;
  if (room <= 0) return full.slice(0, NAME_LIMIT);
  return `${prefix}${targetName.slice(0, room).trimEnd()}…${suffix}`;
}

function plannedFactorSpec(
  kind: Exclude<FixKind, 'remove_path'>,
  targetName: string,
): { name: string; kind: string; location: string } {
  const { kind: factorKind, location } = FIX_FACTOR[kind];
  let name: string;
  switch (kind) {
    case 'backup_codes':
      name = plannedName('Planned: backup codes for ', targetName, ', second place');
      break;
    case 'trusted_contact':
      name = plannedName('Planned: trusted contact for ', targetName);
      break;
    case 'hardware_key':
      name = plannedName('Planned: hardware key for ', targetName);
      break;
    case 'second_email':
      name = 'Planned: backup codes for the second email';
      break;
    case 'harden_path':
      name = plannedName('Planned: security key for ', targetName);
      break;
  }
  return { name, kind: factorKind, location };
}

function needLabel(graph: Graph, need: ItemRef): string {
  if (need.type === 'Account') return graph.accounts.find((a) => a.id === need.id)?.name ?? need.id;
  if (need.type === 'Factor') return graph.factors.find((f) => f.id === need.id)?.name ?? need.id;
  return need.id;
}

/** Exact summary of what applying `fix` will change in the saved graph. */
export function describeFixChanges(graph: Graph, fix: FixRef): string {
  const targetName = graph.accounts.find((a) => a.id === fix.target)?.name ?? fix.target;
  const path = fix.path === undefined ? undefined : graph.paths.find((p) => p.id === fix.path);
  if (fix.kind === 'remove_path') {
    const needs = path
      ? path.needs.map((n) => needLabel(graph, n)).join(' + ')
      : (fix.via ?? []).map((id) => graph.accounts.find((a) => a.id === id)?.name ?? id).join(' + ');
    return (
      `Deletes recovery path ${fix.path ?? ''} on ${targetName}` +
      (needs ? ` (currently recovers through ${needs})` : '') +
      '. No accounts or factors are deleted.'
    );
  }
  const spec = plannedFactorSpec(fix.kind, targetName);
  const detail = `${kindLabel(spec.kind)}, ${locationLabel(spec.location)}`;
  if (fix.kind === 'harden_path') {
    const existingText =
      path && path.needs.length > 0 ? ` alongside ${path.needs.map((n) => needLabel(graph, n)).join(' + ')}` : '';
    return `Adds factor "${spec.name}" (${detail}) and updates recovery path ${fix.path ?? ''} on ${targetName} to also need it${existingText}.`;
  }
  if (fix.kind === 'second_email') {
    return (
      `Adds account "Planned: second email", adds factor "${spec.name}" (${detail}), ` +
      `adds a recovery path on "Planned: second email" needing that factor, ` +
      `and adds a recovery path on ${targetName} needing "Planned: second email".`
    );
  }
  return `Adds factor "${spec.name}" (${detail}) and adds a recovery path on ${targetName} needing it.`;
}

function checkNeeds(graph: Graph, needs: ItemRef[]): void {
  for (const n of needs) {
    if (n.type === 'Factor') existing(graph.factors, n.id, 'factor');
    else if (n.type === 'Account') existing(graph.accounts, n.id, 'account');
    else throw new EditError('Choose only factors or accounts for a recovery path.');
  }
}

/** Saves an account and, for a new account with needs, creates its first recovery path in one save flow. */
export async function saveAccountWithPath(
  q: Query,
  graph: Graph,
  input: AccountInput,
  needs: ItemRef[],
): Promise<string> {
  if (input.id === undefined && needs.length > 0) checkNeeds(graph, needs);
  const id = await saveAccount(q, graph, input);
  if (input.id === undefined && needs.length > 0) {
    await savePath(q, await loadGraph(q), { account: id, needs });
  }
  return id;
}

/** Applies one advisor fix to the saved graph. Every created item starts with "Planned: ". */
export async function applyFix(q: Query, graph: Graph, fix: FixRef): Promise<void> {
  const target = existing(graph.accounts, fix.target, 'account');
  if (fix.kind === 'remove_path') {
    if (!fix.path) throw new EditError('That recovery path no longer exists.');
    const path = existing(graph.paths, fix.path, 'path');
    if (path.account !== target.id) throw new EditError('That recovery path belongs to another account.');
    await deleteItem(q, 'path', path.id);
    return;
  }

  const spec = plannedFactorSpec(fix.kind, target.name);
  if (fix.kind === 'harden_path') {
    if (!fix.path) throw new EditError('That recovery path no longer exists.');
    const path = existing(graph.paths, fix.path, 'path');
    if (path.account !== target.id) throw new EditError('That recovery path belongs to another account.');
    const hidden = hiddenNeeds(path);
    if (hidden.length > 0) {
      throw new EditError(
        `This path also needs ${hidden.map((n) => n.id).join(', ')}, which cannot be updated here.`,
      );
    }
    const factorId = await saveFactor(q, graph, { ...spec, role: '' });
    await savePath(q, await loadGraph(q), {
      id: path.id,
      account: path.account,
      needs: [...path.needs, { type: 'Factor', id: factorId }],
    });
    return;
  }

  if (fix.kind === 'second_email') {
    const emailId = await saveAccount(q, graph, { name: 'Planned: second email', primary: false });
    let updated = await loadGraph(q);
    const factorId = await saveFactor(q, updated, { ...spec, role: '' });
    updated = await loadGraph(q);
    await savePath(q, updated, { account: emailId, needs: [{ type: 'Factor', id: factorId }] });
    updated = await loadGraph(q);
    await savePath(q, updated, { account: target.id, needs: [{ type: 'Account', id: emailId }] });
    return;
  }

  const factorId = await saveFactor(q, graph, { ...spec, role: '' });
  await savePath(q, await loadGraph(q), { account: target.id, needs: [{ type: 'Factor', id: factorId }] });
}
