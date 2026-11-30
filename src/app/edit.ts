/**
 * FR12: add, change and delete accounts, factors and recovery paths. The graph
 * holds names, kinds and places only; there is no property for a secret.
 * Deleting an item also deletes the paths that need it: a path that silently
 * lost a need would open more easily and show false safety.
 */
import { FACTOR_KINDS, type ItemRef, type Query } from '../core/model';
import type { Graph, PathNode } from './graph';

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
