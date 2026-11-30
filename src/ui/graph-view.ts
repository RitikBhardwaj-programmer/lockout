/**
 * The graph (cytoscape). Positions come from layout.ts; a scenario only changes
 * classes. Colours are read from the CSS variables, so styles.css is the one
 * theme. No state is shown by colour alone: nodes carry a word, edges a line
 * style.
 */
import cytoscape, { type Core, type ElementDefinition, type NodeSingular, type StylesheetStyle } from 'cytoscape';
import type { Graph } from '../app/graph';
import type { Layout } from '../app/layout';
import { needKey, pathKey, type AccountState, type ScenarioView } from '../app/view';
import type { ItemRef } from '../core/model';

export const STATE_WORDS: Record<AccountState, string> = {
  ok: 'recoverable',
  locked: 'locked out',
  cycle: 'lockout cycle',
  lost: 'marked lost',
  taken: 'attacker has it',
  reach: 'attacker can reach it',
};

const ACCOUNT_STATES = Object.keys(STATE_WORDS).map((s) => `s-${s}`).join(' ');
const PATH_STATES = 'p-via p-open p-blocked p-cycle p-attacker p-excluded p-empty';
const EDGE_STATES = 'e-ok e-missing e-cycle e-attacker';

/** How far the edge between two accounts of one column bows out. */
const BEND = 48;

const accountNode = (id: string) => `A:${id}`;
const factorNode = (id: string) => `F:${id}`;
const pathNode = (key: string) => `P:${key}`;

function style(): StylesheetStyle[] {
  const css = getComputedStyle(document.documentElement);
  const v = (name: string) => css.getPropertyValue(`--${name}`).trim();
  // Cytoscape rejects quotes in a font list.
  const font = v('font-body').replace(/['"]/g, '');

  const rules: [string, Record<string, unknown>][] = [
    [
      'node',
      {
        label: 'data(label)',
        'font-family': font,
        'font-size': 15,
        color: v('ink'),
        'text-valign': 'center',
        'text-halign': 'center',
        'text-wrap': 'wrap',
        'text-max-width': '214px',
        'line-height': 1.15,
        'border-width': 2,
        'overlay-opacity': 0,
      },
    ],
    [
      'node.account',
      { shape: 'round-rectangle', width: 224, height: 46, 'background-color': v('ok-bg'), 'border-color': v('ok') },
    ],
    [
      'node.account.s-locked',
      { 'background-color': v('locked'), 'border-color': v('locked-edge'), color: v('on-strong'), 'font-weight': 700 },
    ],
    [
      'node.account.s-cycle',
      {
        'background-color': v('cycle'),
        'border-color': v('cycle-edge'),
        'border-width': 7,
        'border-style': 'double',
        color: v('on-strong'),
        'font-weight': 700,
      },
    ],
    [
      'node.account.s-lost',
      { 'background-color': v('muted'), 'border-color': v('ink'), 'border-style': 'dashed', color: v('on-strong') },
    ],
    [
      'node.account.s-taken',
      {
        'background-color': v('attacker'),
        'border-color': v('attacker-line'),
        'border-width': 5,
        color: v('on-strong'),
        'font-weight': 700,
      },
    ],
    [
      'node.account.s-reach',
      {
        'background-color': v('reach-bg'),
        'border-color': v('attacker-line'),
        'border-width': 4,
        'border-style': 'dashed',
        'font-weight': 700,
      },
    ],
    [
      'node.factor',
      {
        shape: 'cut-rectangle',
        width: 224,
        height: 58,
        'background-color': v('factor-bg'),
        'border-color': v('factor-edge'),
      },
    ],
    [
      'node.factor.s-lost',
      {
        'background-color': v('lost-bg'),
        'border-color': v('lost'),
        'border-width': 4,
        'border-style': 'dashed',
        'font-weight': 700,
      },
    ],
    ['node.path', { label: '', width: 12, height: 12, 'background-color': v('surface'), 'border-color': v('edge') }],
    ['node.path.p-via', { 'background-color': v('ok'), 'border-color': v('ok') }],
    ['node.path.p-open', { 'background-color': v('ok-bg'), 'border-color': v('ok') }],
    ['node.path.p-blocked', { 'background-color': v('surface'), 'border-color': v('locked'), 'border-width': 3 }],
    ['node.path.p-cycle', { 'background-color': v('cycle'), 'border-color': v('cycle'), width: 15, height: 15 }],
    ['node.path.p-attacker', { 'background-color': v('attacker-line'), 'border-color': v('attacker'), shape: 'diamond', width: 16, height: 16 }],
    ['node.path.p-empty', { 'border-style': 'dashed' }],
    [
      'edge',
      {
        'curve-style': 'straight',
        width: 1.2,
        'line-color': v('edge'),
        'target-arrow-color': v('edge'),
        'target-arrow-shape': 'triangle',
        'arrow-scale': 0.7,
        opacity: 0.45,
        'overlay-opacity': 0,
      },
    ],
    ['edge.need', { 'source-endpoint': '50% 0%' }],
    ['edge.need.back', { 'source-endpoint': '-50% 0%' }],
    ['edge.has', { 'target-endpoint': '-50% 0%' }],
    [
      'edge.need.same',
      { 'curve-style': 'unbundled-bezier', 'control-point-distances': 'data(bend)', 'control-point-weights': 0.5 },
    ],
    ['edge.p-via', { 'line-color': v('ok'), 'target-arrow-color': v('ok'), width: 1.6, opacity: 0.6 }],
    [
      'edge.e-missing',
      { 'line-color': v('locked'), 'target-arrow-color': v('locked'), 'line-style': 'dashed', width: 1.4, opacity: 0.5 },
    ],
    [
      'edge.has.p-blocked',
      { 'line-color': v('locked'), 'target-arrow-color': v('locked'), 'line-style': 'dashed', opacity: 0.8, width: 1.8 },
    ],
    [
      'edge.e-cycle, edge.has.p-cycle',
      {
        'line-color': v('cycle'),
        'target-arrow-color': v('cycle'),
        'line-style': 'solid',
        width: 4.5,
        opacity: 1,
        'arrow-scale': 1,
        'z-index': 20,
      },
    ],
    [
      'edge.e-attacker, edge.has.p-attacker',
      {
        'line-color': v('attacker-line'),
        'target-arrow-color': v('attacker-line'),
        'line-style': 'solid',
        width: 3,
        opacity: 0.95,
        'arrow-scale': 1,
        'z-index': 15,
      },
    ],
    ['.dim', { opacity: 0.13, 'text-opacity': 0.4 }],
    ['edge.focus', { opacity: 1, width: 3, 'z-index': 30 }],
    ['node.selected', { 'underlay-color': v('accent'), 'underlay-opacity': 0.35, 'underlay-padding': 9 }],
  ];
  return rules.map(([selector, s]) => ({ selector, style: s })) as unknown as StylesheetStyle[];
}

export type Focus = { type: 'item'; item: ItemRef } | { type: 'group'; accounts: string[] } | null;

export class GraphView {
  private readonly cy: Core;
  private graph: Graph | undefined;
  private rounds = new Map<string, number>();
  private timers: ReturnType<typeof setTimeout>[] = [];
  private current: Focus = null;

  constructor(container: HTMLElement, onSelect: (item: ItemRef | null) => void) {
    this.cy = cytoscape({
      container,
      style: style(),
      minZoom: 0.15,
      maxZoom: 2.5,
      autoungrabify: true,
      boxSelectionEnabled: false,
      autounselectify: true,
    });
    this.cy.on('tap', (event) => {
      if (event.target === this.cy) return onSelect(null);
      const node = event.target as NodeSingular;
      if (!node.isNode?.()) return;
      const { type, ref } = node.data() as { type: ItemRef['type']; ref: string };
      onSelect({ type, id: ref });
    });
    // The container changes size with the window and the side panels.
    let size = '';
    new ResizeObserver(() => {
      const next = `${container.clientWidth}x${container.clientHeight}`;
      if (next === size || container.clientWidth === 0) return;
      size = next;
      this.cy.resize();
      this.fit();
    }).observe(container);
  }

  fit(): void {
    this.cy.fit(undefined, 16);
  }

  /** `rounds`: recovery rounds with no loss; they time the steps of a cascade. */
  setGraph(graph: Graph, layout: Layout, rounds: Map<string, number>): void {
    this.stop();
    this.graph = graph;
    this.rounds = rounds;
    this.current = null;
    const elements: ElementDefinition[] = [];
    for (const factor of graph.factors) {
      elements.push({
        data: { id: factorNode(factor.id), type: 'Factor', ref: factor.id, label: factor.name },
        position: { ...layout.factors.get(factor.id)! },
        classes: 'factor',
      });
    }
    for (const account of graph.accounts) {
      elements.push({
        data: { id: accountNode(account.id), type: 'Account', ref: account.id, label: account.name },
        position: { ...layout.accounts.get(account.id)! },
        classes: 'account s-ok',
      });
    }
    const factors = new Set(graph.factors.map((f) => f.id));
    for (const path of graph.paths) {
      const key = pathKey(path);
      const at = layout.paths.get(key);
      if (!at) continue;
      elements.push({
        data: { id: pathNode(key), type: 'Account', ref: path.account, label: '' },
        position: { ...at },
        classes: 'path',
      });
      elements.push({
        data: { id: `H:${key}`, source: pathNode(key), target: accountNode(path.account) },
        classes: 'has',
      });
      for (const need of path.needs) {
        const isFactor = need.type === 'Factor';
        if (isFactor ? !factors.has(need.id) : !layout.accounts.has(need.id)) continue;
        const source = isFactor ? factorNode(need.id) : accountNode(need.id);
        const from = isFactor ? layout.factors.get(need.id)! : layout.accounts.get(need.id)!;
        // A need from the same column bows out to the left, so a cycle reads as a loop.
        const same = from.x === layout.accounts.get(path.account)!.x;
        elements.push({
          data: {
            id: `N:${needKey(path, need.type, need.id)}`,
            source,
            target: pathNode(key),
            ...(same && { bend: Math.sign(at.y - from.y || 1) * BEND }),
          },
          classes: same ? 'need back same' : from.x > at.x ? 'need back' : 'need',
        });
      }
    }
    this.cy.batch(() => {
      this.cy.elements().remove();
      this.cy.add(elements);
    });
    this.fit();
  }

  /**
   * Shows a scenario. With `stepMs` the damage spreads in the order in which the
   * accounts normally come back; with 0 everything changes at once.
   */
  show(view: ScenarioView, stepMs = 0): void {
    const graph = this.graph;
    if (!graph) return;
    this.stop();
    const last = Math.max(0, ...this.rounds.values()) + 1;
    const stepOf = (account: string) => this.rounds.get(account) ?? last;
    const steps = [...new Set(graph.accounts.map((a) => stepOf(a.id)))].sort((a, b) => a - b);

    const apply = (accounts: Set<string>, waiting: boolean) => {
      this.cy.batch(() => {
        for (const account of graph.accounts) {
          if (!accounts.has(account.id)) continue;
          const state = waiting ? 'ok' : (view.accounts.get(account.id) ?? 'ok');
          this.cy
            .getElementById(accountNode(account.id))
            .removeClass(ACCOUNT_STATES)
            .addClass(`s-${state}`)
            .data('label', state === 'ok' ? account.name : `${account.name}\n✕ ${STATE_WORDS[state]}`);
        }
        for (const path of graph.paths) {
          if (!accounts.has(path.account)) continue;
          const key = pathKey(path);
          const state = waiting ? 'open' : (view.paths.get(key) ?? 'open');
          for (const id of [pathNode(key), `H:${key}`]) {
            this.cy.getElementById(id).removeClass(PATH_STATES).addClass(`p-${state}`);
          }
          for (const need of path.needs) {
            const edge = waiting ? 'ok' : (view.needs.get(needKey(path, need.type, need.id)) ?? 'ok');
            this.cy
              .getElementById(`N:${needKey(path, need.type, need.id)}`)
              .removeClass(`${PATH_STATES} ${EDGE_STATES}`)
              .addClass(`p-${state} e-${edge}`);
          }
        }
      });
    };

    this.cy.batch(() => {
      for (const factor of graph.factors) {
        const lost = view.lostFactors.has(factor.id);
        this.cy
          .getElementById(factorNode(factor.id))
          .toggleClass('s-lost', lost)
          .data('label', lost ? `${factor.name}\n✕ lost` : factor.name);
      }
    });

    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (stepMs <= 0 || reduced) {
      apply(new Set(graph.accounts.map((a) => a.id)), false);
      return;
    }
    apply(new Set(graph.accounts.map((a) => a.id)), true);
    steps.forEach((step, i) => {
      const members = new Set(graph.accounts.filter((a) => stepOf(a.id) === step).map((a) => a.id));
      this.timers.push(setTimeout(() => apply(members, false), stepMs * (i + 1)));
    });
  }

  /** Dims everything but an item and what it connects to, or a group such as a cycle. */
  focus(focus: Focus): void {
    this.current = focus;
    const all = this.cy.elements();
    this.cy.batch(() => {
      all.removeClass('dim focus selected');
      if (!focus) return;
      let keep = this.cy.collection();
      let centre = this.cy.collection();
      if (focus.type === 'item') {
        const id = focus.item.type === 'Factor' ? factorNode(focus.item.id) : accountNode(focus.item.id);
        centre = this.cy.getElementById(id);
        if (centre.empty()) return;
        // One step is account -> path -> need: two hops of the drawing.
        const up = centre.incomers();
        const down = centre.outgoers();
        keep = centre.union(up).union(up.incomers()).union(down).union(down.outgoers());
      } else {
        for (const account of focus.accounts) centre = centre.union(this.cy.getElementById(accountNode(account)));
        const paths = centre.incomers('node.path.p-cycle');
        const inside = paths.union(centre);
        keep = inside.union(inside.edgesWith(inside));
      }
      all.not(keep).addClass('dim');
      keep.edges().addClass('focus');
      centre.addClass('selected');
    });
  }

  /** Zooms to the focused group, so a cycle fills the view. */
  zoomTo(accounts: string[]): void {
    let nodes = this.cy.collection();
    for (const account of accounts) nodes = nodes.union(this.cy.getElementById(accountNode(account)));
    nodes = nodes.union(nodes.incomers('node.path.p-cycle'));
    if (nodes.empty()) return;
    this.cy.fit(nodes, 120);
    // Close enough to read, far enough to keep some of the map around it.
    if (this.cy.zoom() > 1.3) {
      this.cy.zoom(1.3);
      this.cy.center(nodes);
    }
  }

  refocus(): void {
    this.focus(this.current);
  }

  private stop(): void {
    for (const timer of this.timers) clearTimeout(timer);
    this.timers = [];
  }
}
