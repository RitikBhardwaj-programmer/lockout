/** The right-hand panel: the headline, why accounts are locked (FR3, FR4), fixes (FR7) and weak points (FR6). */
import { kindLabel, locationLabel, plural } from '../app/labels';
import { scenarioTitle, type ScenarioState } from '../app/scenario-state';
import type { ScenarioView } from '../app/view';
import { fixDetail, FIX_LABELS, type Advice, type FixRef } from '../core/advisor';
import type { ItemRef } from '../core/model';
import type { PathExplanation } from '../core/recover';
import type { ScenarioResult } from '../core/scenarios';
import type { SpofItem } from '../core/spof';
import { button, fill, h, type Child } from './dom';
import { STATE_WORDS } from './graph-view';
import type { Names, PanelActions } from './names';

export interface Analysis {
  state: ScenarioState;
  result: ScenarioResult;
  view: ScenarioView;
  /** Undefined while the engine is still working on it. */
  spof?: SpofItem[];
  advice?: Advice;
  /** The engine failed on the weak points or the fixes; what is missing will not come. */
  failed?: boolean;
  /** Click to rendered result, in ms. */
  elapsed: number;
}

export type Tab = 'why' | 'fixes' | 'weak';

const accountLink = (names: Names, actions: PanelActions, id: string): HTMLElement =>
  button(names.account(id), () => actions.select({ type: 'Account', id }), { class: 'link' });

function nameList(names: Names, actions: PanelActions, ids: string[]): Child[] {
  return ids.map((id, i) => [
    i > 0 ? ' ' : '',
    h('span', { class: 'name-item' }, accountLink(names, actions, id), i < ids.length - 1 ? ',' : ''),
  ]);
}

export function renderSummary(target: HTMLElement, names: Names, analysis: Analysis, actions: PanelActions): void {
  const { result, state } = analysis;
  const total = names.graph.accounts.length;
  const locked = result.locked.length;
  const facts: Child[] = [];
  const fact = (text: string, kind: string) => facts.push(h('li', { class: `fact ${kind}` }, text));
  if (result.lostFactors.length > 0) fact(`${plural(result.lostFactors.length, 'factor')} lost`, 'lost');
  if (result.lostAccounts.length > 0) fact(`${plural(result.lostAccounts.length, 'account')} marked lost`, 'lost');
  if (result.takenOver.length > 0) {
    fact(`attacker controls ${result.takenOver.map(names.account).join(', ')}`, 'attacker');
    fact(`and can reach ${plural(result.takeoverReach.length, 'more account')}`, 'attacker');
  }
  for (const cycle of result.cycles) {
    facts.push(
      h(
        'li',
        {},
        button(`Lockout cycle: ${cycle.map(names.account).join(' ⇄ ')}`, () => actions.showGroup(cycle), {
          class: 'fact cycle',
          title: 'Show this cycle in the graph',
        }),
      ),
    );
  }

  fill(
    target,
    h('p', { class: 'scenario-name' }, scenarioTitle(state)),
    h(
      'p',
      { class: `headline ${locked > 0 ? 'bad' : 'good'}` },
      h('strong', { class: 'count' }, locked > 0 ? locked : total),
      h('span', {}, locked > 0 ? ` of ${total} accounts locked out` : ` of ${total} accounts recoverable`),
    ),
    facts.length > 0 && h('ul', { class: 'facts' }, facts),
    h('p', { class: 'timing' }, `Result in ${Math.round(analysis.elapsed)} ms`),
  );
}

function needLine(
  names: Names,
  actions: PanelActions,
  result: ScenarioResult,
  need: ItemRef,
  missing: boolean,
): HTMLElement {
  let why = 'have it';
  if (missing) {
    if (need.type === 'Factor') why = 'lost';
    else if (need.type !== 'Account') why = 'not an account or factor';
    else if (result.takenOver.includes(need.id)) why = 'attacker has it';
    else if (result.takeoverReach.includes(need.id)) why = 'attacker can reach it';
    else if (result.lostAccounts.includes(need.id)) why = 'marked lost';
    else why = 'locked out too';
  }
  return h(
    'li',
    { class: missing ? 'need missing' : 'need met' },
    h('span', { class: 'mark', 'aria-hidden': 'true' }, missing ? '✕' : '✓'),
    h('span', { class: 'sr-only' }, missing ? 'missing: ' : 'available: '),
    need.type === 'Other'
      ? names.item(need)
      : button(names.item(need), () => actions.select(need), { class: 'link' }),
    h('span', { class: 'why' }, ` ${why}`),
  );
}

function pathList(
  names: Names,
  actions: PanelActions,
  analysis: Analysis,
  account: string,
  explained: PathExplanation[],
): HTMLElement {
  const { result, view } = analysis;
  const own = names.graph.paths.filter((p) => p.account === account);
  const reached = view.accounts.get(account) === 'reach';
  return h(
    'ol',
    { class: 'paths' },
    explained.map((path, index) => {
      const needs = own.find((p) => p.id === path.id)?.needs ?? [];
      const missing = new Set(path.missing.map((m) => JSON.stringify([m.type, m.id])));
      const attacker = view.paths.get(JSON.stringify([account, path.id])) === 'attacker';
      return h(
        'li',
        { class: attacker ? 'path attacker' : 'path' },
        h('span', { class: 'path-name' }, `Path ${index + 1}`),
        path.empty
          ? h('span', { class: 'note' }, 'No requirements set, so it never opens. Edit it.')
          : h(
              'ul',
              { class: 'needs' },
              needs.map((need) =>
                needLine(names, actions, result, need, missing.has(JSON.stringify([need.type, need.id]))),
              ),
            ),
        attacker && h('span', { class: 'note' }, 'The attacker can use this path.'),
        reached &&
          !attacker &&
          !path.empty &&
          path.missing.length === 0 &&
          h('span', { class: 'note' }, 'You have everything it needs, but the attacker can reach the account.'),
      );
    }),
  );
}

export function renderWhy(
  target: HTMLElement,
  names: Names,
  analysis: Analysis,
  actions: PanelActions,
  selected: ItemRef | null,
): void {
  const { result, view } = analysis;
  if (result.locked.length === 0) {
    fill(
      target,
      h('p', { class: 'empty' }, 'Every account can be recovered. Pick a scenario above, or click an item and mark it lost.'),
    );
    return;
  }
  const order = { taken: 0, cycle: 1, lost: 2, reach: 3, locked: 4, ok: 5 } as const;
  const explanations = [...result.explanations].sort(
    (a, b) =>
      order[view.accounts.get(a.account) ?? 'ok'] - order[view.accounts.get(b.account) ?? 'ok'] ||
      names.account(a.account).localeCompare(names.account(b.account)),
  );

  fill(
    target,
    result.cycles.map((cycle) =>
      h(
        'div',
        { class: 'callout cycle' },
        h('h3', {}, 'Lockout cycle'),
        h('p', {}, nameList(names, actions, cycle), cycle.length > 1 ? ' wait for each other.' : ' waits for itself.'),
        h('p', {}, 'Nothing else is missing between them, so none of them can come back first.'),
        button('Show in graph', () => actions.showGroup(cycle)),
      ),
    ),
    result.takenOver.length > 0 &&
      h(
        'div',
        { class: 'callout attacker' },
        h('h3', {}, 'Takeover reach'),
        h(
          'p',
          {},
          'With only ',
          nameList(names, actions, result.takenOver),
          result.takeoverReach.length > 0
            ? [' the attacker can reset: ', nameList(names, actions, result.takeoverReach), '.']
            : ' the attacker cannot reset anything else.',
        ),
      ),
    h(
      'ul',
      { class: 'locked-list' },
      explanations.map((e) => {
        const state = view.accounts.get(e.account) ?? 'locked';
        const isSelected = selected?.type === 'Account' && selected.id === e.account;
        return h(
          'li',
          { class: `account ${state}${isSelected ? ' selected' : ''}`, 'data-account': e.account },
          h(
            'div',
            { class: 'account-head' },
            accountLink(names, actions, e.account),
            h('span', { class: `tag ${state}` }, STATE_WORDS[state]),
          ),
          state === 'taken' &&
            h('p', { class: 'note' }, 'The attacker controls this account. It is lost to you, whatever you still have.'),
          e.status === 'no_paths'
            ? h('p', { class: 'note' }, 'No recovery set up: this account has no recovery path.')
            : e.paths.length === 0
              ? h('p', { class: 'note' }, 'No recovery path.')
              : pathList(names, actions, analysis, e.account, e.paths),
        );
      }),
    ),
  );
}

const NOT_WORKED_OUT = 'This could not be worked out: the engine failed (see the message at the top). Pick the scenario again to retry.';

const fixName = (names: Names, ref: FixRef): string =>
  ref.kind === 'remove_path' || ref.kind === 'harden_path'
    ? `${FIX_LABELS[ref.kind]} — ${fixDetail(ref, names.account)}`
    : `${FIX_LABELS[ref.kind]} for ${names.account(ref.target)}`;

function fixDetailLine(names: Names, actions: PanelActions, fix: FixRef): HTMLElement {
  let placed = false;
  const mark = '\u0000';
  const text = fixDetail(fix, (id) => {
    if (id === fix.target && !placed) {
      placed = true;
      return mark;
    }
    return names.account(id);
  });
  const at = text.indexOf(mark);
  if (at === -1) return h('p', {}, text);
  return h('p', {}, text.slice(0, at), accountLink(names, actions, fix.target), text.slice(at + 1));
}

export function renderFixes(
  target: HTMLElement,
  names: Names,
  analysis: Analysis,
  actions: PanelActions,
  onApply: (fix: FixRef) => void,
): void {
  const { advice, result, view } = analysis;
  if (!advice) {
    fill(
      target,
      analysis.failed
        ? h('p', { class: 'empty' }, NOT_WORKED_OUT)
        : h('p', { class: 'working' }, 'Testing fixes on a scratch copy of your graph…'),
    );
    return;
  }
  if (advice.before === 0) {
    fill(target, h('p', { class: 'empty' }, 'Nothing is locked out, so there is nothing to fix. Pick a scenario above.'));
    return;
  }

  const stuck = (state: string) => advice.unfixable.filter((id) => view.accounts.get(id) === state);
  const attacked = [...stuck('taken'), ...stuck('reach')];
  const lost = stuck('lost');

  fill(
    target,
    advice.fixes.length === 0
      ? h('p', { class: 'empty' }, 'No single fix brings any account back in this scenario.')
      : h(
          'ol',
          { class: 'fixes' },
          advice.fixes.map((fix) =>
            h(
              'li',
              { class: 'fix' },
              h(
                'p',
                { class: 'fix-count', 'aria-label': `Locked out: ${fix.before} before, ${fix.after} after` },
                h('span', { class: 'before' }, fix.before),
                h('span', { class: 'arrow', 'aria-hidden': 'true' }, '→'),
                h('span', { class: 'after' }, fix.after),
                h('span', { class: 'unit' }, 'locked out'),
              ),
              h('h3', {}, FIX_LABELS[fix.kind]),
              fixDetailLine(names, actions, fix),
              h(
                'p',
                { class: 'regained' },
                `Wins back ${plural(fix.regained.length, 'account')}: `,
                nameList(names, actions, fix.regained),
              ),
              fix.alternatives.length > 0 &&
                h(
                  'details',
                  {},
                  h('summary', {}, `${plural(fix.alternatives.length, 'other fix', 'other fixes')} with the same result`),
                  h('ul', {}, fix.alternatives.map((alt) => h('li', {}, fixName(names, alt)))),
                ),
              button('Apply this fix', () => onApply(fix), { class: 'small' }),
            ),
          ),
        ),
    attacked.length > 0 &&
      h(
        'div',
        { class: 'callout attacker' },
        h('h3', {}, 'No single fix brings these back'),
        h('p', {}, nameList(names, actions, attacked), '.'),
        h('p', {}, 'The attacker controls them, or can still reach them after any one change.'),
      ),
    lost.length > 0 &&
      h(
        'div',
        { class: 'callout lost' },
        h('h3', {}, 'Marked lost'),
        h('p', {}, nameList(names, actions, lost), ': an account you marked lost stays lost, whatever paths it has.'),
      ),
    h(
      'p',
      { class: 'footnote' },
      `Relate re-ran the recovery for ${plural(advice.scored, 'candidate fix', 'candidate fixes')} on a scratch copy. `,
      'Your saved graph was not changed. ',
      result.cycles.length > 0 && 'A fix on one member of a cycle can open the whole cycle.',
    ),
  );
}

export function renderWeak(target: HTMLElement, names: Names, analysis: Analysis, actions: PanelActions): void {
  const { spof, result } = analysis;
  if (!spof) {
    fill(
      target,
      analysis.failed
        ? h('p', { class: 'empty' }, NOT_WORKED_OUT)
        : h('p', { class: 'working' }, 'Losing one item at a time…'),
    );
    return;
  }
  const damaged = result.locked.length > 0;
  const top = spof[0]?.impact ?? 1;
  fill(
    target,
    h(
      'p',
      { class: 'lead' },
      damaged
        ? 'On top of this scenario: how many more accounts go if you also lose just one of these.'
        : 'If you lose just one of these, how many other accounts go with it.',
    ),
    spof.length === 0
      ? h('p', { class: 'empty' }, 'No single item takes another account with it.')
      : h(
          'ol',
          { class: 'spof' },
          spof.map((item) => {
            const factor = item.type === 'Factor' ? names.factors.get(item.id) : undefined;
            const detail = factor
              ? [kindLabel(factor.kind), locationLabel(factor.location)].filter(Boolean).join(', ')
              : 'account';
            return h(
              'li',
              {},
              h(
                'div',
                { class: 'spof-head' },
                button(names.item(item), () => actions.select(item), { class: 'link' }),
                h('strong', {}, item.impact),
              ),
              h(
                'div',
                { class: 'bar', 'aria-hidden': 'true' },
                h('span', { style: `width: ${Math.max(4, (item.impact / top) * 100)}%` }),
              ),
              h('p', { class: 'detail' }, detail),
              h(
                'details',
                {},
                h('summary', {}, `Takes ${plural(item.impact, 'account')} with it`),
                h('p', {}, nameList(names, actions, item.lost)),
              ),
              button(
                'Simulate this loss',
                () => actions.toggle(item.type === 'Factor' ? 'factor' : 'account', item.id),
                { class: 'small' },
              ),
            );
          }),
        ),
  );
}

/** The left rail: every factor and account with a "lost" switch (FR5). */
export function renderLossList(target: HTMLElement, names: Names, analysis: Analysis, actions: PanelActions): void {
  const { result } = analysis;
  const lostFactors = new Set(result.lostFactors);
  const lostAccounts = new Set(result.lostAccounts);
  const groups = new Map<string, typeof names.graph.factors>();
  for (const factor of names.graph.factors) {
    const place = factor.location ?? '';
    groups.set(place, [...(groups.get(place) ?? []), factor]);
  }
  // A re-render must not close the accounts list or lose the place.
  const open = target.querySelector('details')?.open ?? false;
  const scroll = target.scrollTop;
  const focused = document.activeElement instanceof HTMLInputElement ? document.activeElement.dataset.key : undefined;

  const row = (kind: 'factor' | 'account', id: string, label: string, lost: boolean) =>
    h(
      'li',
      {},
      h(
        'label',
        { class: lost ? 'is-lost' : '' },
        h('input', {
          type: 'checkbox',
          checked: lost,
          'data-key': `${kind}:${id}`,
          onChange: () => actions.toggle(kind, id),
        }),
        h('span', {}, label),
      ),
    );

  fill(
    target,
    h('h2', {}, 'What is lost'),
    h('p', { class: 'hint' }, 'Tick an item to lose it.'),
    result.takenOver.length > 0 &&
      h(
        'div',
        { class: 'taken' },
        result.takenOver.map((id) =>
          h(
            'p',
            {},
            `Attacker has ${names.account(id)} `,
            button('Take it back', () => actions.toggle('takeover', id), { class: 'small' }),
          ),
        ),
      ),
    // Sorted by the label the user reads; items with no place come last.
    [...groups.entries()]
      .map(([place, factors]) => [place === '' ? '' : locationLabel(place), factors] as const)
      .sort(([a], [b]) => (a === '' ? 1 : b === '' ? -1 : a.localeCompare(b)))
      .map(([label, factors]) =>
        h(
          'fieldset',
          {},
          h('legend', {}, label === '' ? 'No place set' : label),
          h('ul', {}, factors.map((f) => row('factor', f.id, f.name, lostFactors.has(f.id)))),
        ),
      ),
    h(
      'details',
      { open: open || lostAccounts.size > 0 },
      h('summary', {}, `Accounts (${names.graph.accounts.length})`),
      h(
        'ul',
        {},
        [...names.graph.accounts]
          .sort((a, b) => a.name.localeCompare(b.name))
          .map((a) => row('account', a.id, a.name, lostAccounts.has(a.id))),
      ),
    ),
  );
  target.scrollTop = scroll;
  if (focused !== undefined) {
    target.querySelector<HTMLInputElement>(`input[data-key="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });
  }
}

/** The card over the graph for the selected account or factor. */
export function renderCard(
  target: HTMLElement,
  names: Names,
  analysis: Analysis,
  actions: PanelActions,
  selected: ItemRef | null,
): void {
  const { result, view } = analysis;
  const account = selected?.type === 'Account' ? names.accounts.get(selected.id) : undefined;
  const factor = selected?.type === 'Factor' ? names.factors.get(selected.id) : undefined;
  if (!selected || (!account && !factor)) {
    target.hidden = true;
    target.replaceChildren();
    return;
  }
  target.hidden = false;
  const body: Child[] = [];
  if (factor) {
    const lost = result.lostFactors.includes(factor.id);
    const used = names.graph.paths.filter((p) => p.needs.some((n) => n.type === 'Factor' && n.id === factor.id));
    body.push(
      h('p', { class: `tag ${lost ? 'lost' : 'ok'}` }, lost ? 'lost' : 'available'),
      h('p', {}, [kindLabel(factor.kind), locationLabel(factor.location)].filter(Boolean).join(', ')),
      h('p', {}, `Used by ${plural(used.length, 'recovery path')}.`),
      button(lost ? 'Restore' : 'Mark as lost', () => actions.toggle('factor', factor.id), { class: 'primary' }),
    );
  } else if (account) {
    const state = view.accounts.get(account.id) ?? 'ok';
    const step = result.recovered.find((r) => r.id === account.id);
    const own = names.graph.paths.filter((p) => p.account === account.id);
    const via = own.find((p) => p.id === step?.via);
    const lost = result.lostAccounts.includes(account.id);
    body.push(
      h('p', { class: `tag ${state}` }, STATE_WORDS[state]),
      via
        ? h(
            'p',
            {},
            `Comes back in round ${step!.round}, with `,
            via.needs.map((n) => names.item(n)).join(' + '),
            '.',
          )
        : h('p', {}, `${plural(own.length, 'recovery path')}. The “Why locked” list shows what is missing.`),
      !result.takenOver.includes(account.id) &&
        button(lost ? 'Restore' : 'Mark as lost', () => actions.toggle('account', account.id), { class: 'primary' }),
    );
  }
  fill(
    target,
    h(
      'div',
      { class: 'card-head' },
      h('h2', {}, names.item(selected)),
      button('Close', () => actions.select(null), { class: 'small' }),
    ),
    body,
    button('Edit', () => actions.edit(selected), { class: 'small' }),
  );
}
