/**
 * The controller: it owns the engine, the scenario and the screen. A scenario is
 * shown as soon as runScenario answers; the weak points and the advisor follow.
 * A newer scenario or a change to the graph makes older work stop.
 */
import persona from '../../seed/persona.cypher?raw';
import { applyFix, describeFixChanges, EditError } from '../app/edit';
import { EMPTY_GRAPH, loadGraph, type Graph } from '../app/graph';
import { plural } from '../app/labels';
import { layoutGraph } from '../app/layout';
import { CallLog } from '../app/log';
import {
  NO_LOSS,
  presetAvailable,
  scenarioTitle,
  toggle,
  toScenario,
  type ScenarioState,
} from '../app/scenario-state';
import { exportScript, ImportError, MAX_IMPORT_BYTES, prepareImport, replaceGraph } from '../app/transfer';
import { scenarioView } from '../app/view';
import { advise, type FixRef, type ScratchDb } from '../core/advisor';
import { breakGlass } from '../core/breakglass';
import type { ItemRef, Query } from '../core/model';
import { PRESETS, runScenario, type ScenarioResult } from '../core/scenarios';
import { rankSpof } from '../core/spof';
import { createEngine, moduleLoader, WASM_BYTES } from '../engine/browser';
import { EngineError } from '../engine/client';
import { Drawer } from './drawer';
import { button, confirmDialog, fill, h, type Child } from './dom';
import { Editor } from './editor';
import { GraphView } from './graph-view';
import { names, type Names, type PanelActions } from './names';
import {
  renderCard,
  renderFixes,
  renderLossList,
  renderSummary,
  renderWeak,
  renderWhy,
  type Analysis,
  type Tab,
} from './panels';
import { SheetView } from './sheet';

/** A newer scenario or graph made this work useless. */
class Superseded extends Error {}

/** Delay between the steps of a cascade: a preset stays under 1 s, a replay is for watching. */
const CASCADE_MS = 220;
const REPLAY_MS = 900;
const SLOW_OPEN_MS = 2500;
/**
 * The rail starts open only where the graph keeps enough room beside it.
 * 1200, so 1280 and 1440 px laptops see which items a preset lost
 * (measured at 1280: graph 630 px wide beside the rail).
 */
const WIDE = 1200;

type Banner = 'error' | 'ok';

const message = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** The engine refused a statement and still runs. Any other engine error stopped it. */
const isRejection = (error: unknown): boolean =>
  error instanceof EngineError && (error.code === 'query' || error.code === 'engine');

/** After this many engine stops without one finished scenario, the app stops retrying by itself. */
const MAX_STOPS = 2;

export function startApp(root: HTMLElement): void {
  const log = new CallLog();
  let onProgress: (loaded: number) => void = () => undefined;
  const engine = createEngine({
    loadModule: moduleLoader((loaded) => onProgress(loaded)),
    onCall: (call) => {
      log.add(call);
      inspectCount.textContent = String(log.total);
    },
  });

  let graph: Graph = EMPTY_GRAPH;
  let lookup: Names = names(graph);
  let state: ScenarioState = NO_LOSS;
  let analysis: Analysis | undefined;
  /** The result of the scenario now chosen, once the engine has it. */
  let pending: Promise<ScenarioResult | undefined> = Promise.resolve(undefined);
  let selected: ItemRef | null = null;
  let group: string[] | null = null;
  let tab: Tab = 'why';
  let generation = 0;
  let busy = false;
  /** Above 0 while the saved graph is changing or being read: no scenario runs then. */
  let holds = 0;
  /** Numbers the reads of the saved graph, so only the newest is drawn. */
  let loads = 0;
  /** A graph was drawn and its scenario has not run yet. */
  let unshown = false;
  /** A toggle clicked while the saved graph was changing; run after the read. */
  let queuedFlip: { kind: 'factor' | 'account' | 'takeover'; id: string } | undefined;
  let engineStops = 0;
  let shownAt: number | undefined;

  /* ---------- the engine as the core sees it ---------- */

  const q: Query = async (cypher, params) => (await engine.execute(cypher, params)).rows;

  const current = (token: number) => {
    if (token !== generation) throw new Superseded();
  };

  /** Stops between statements when newer work started. */
  const guarded =
    (token: number, query: Query): Query =>
    async (cypher, params) => {
      current(token);
      const rows = await query(cypher, params);
      current(token);
      return rows;
    };

  const scratch = (token: number) => async (): Promise<ScratchDb> => {
    current(token);
    const session = await engine.openScratch();
    return {
      query: guarded(token, async (cypher, params) => (await session.execute(cypher, params)).rows),
      close: () => session.close(),
    };
  };

  /* ---------- screen ---------- */

  const actions: PanelActions = {
    select: (item) => select(item),
    showGroup: (accounts) => {
      selected = null;
      group = accounts;
      graphView.focus({ type: 'group', accounts });
      graphView.zoomTo(accounts);
      renderSelection();
    },
    toggle: (kind, id) => void flip(kind, id),
    edit: (item) => editor.open(item),
  };

  const bannerBox = h('div', { class: 'banner', hidden: true });
  const toast = h('p', { class: 'toast', role: 'status', hidden: true });
  const overlay = h('div', { class: 'overlay' });

  const inspectCount = h('span', { class: 'count-pill' }, '0');
  const sheetButton = button('Break-glass sheet', () => void openSheet());
  const editButton = button('Edit graph', () => editor.open(selected ?? undefined));
  const inspectButton = button(['Inspect Cypher ', inspectCount], () => setDrawer(!drawer.open), {
    'aria-expanded': 'false',
  });
  const fileInput = h('input', {
    type: 'file',
    accept: '.cypher,.cql,.txt',
    hidden: true,
    id: 'import-file',
    onChange: () => void importFile(),
  });
  const menu = h(
    'details',
    { class: 'menu' },
    h('summary', {}, 'Data'),
    h(
      'div',
      { class: 'menu-list' },
      button('Export as Cypher', () => void menuAction(exportFile)),
      button('Import a Cypher file…', () => void menuAction(async () => fileInput.click())),
      button('Reset to the demo persona…', () => void menuAction(reset)),
      button('Start an empty graph…', () => void menuAction(startEmpty), { class: 'danger' }),
    ),
  );

  const scenarioButtons = new Map<string, HTMLButtonElement>();
  const scenarioButton = (id: string, label: string, next: ScenarioState) => {
    const b = button(label, () => choose(next), { class: 'segment', 'aria-pressed': 'false' });
    scenarioButtons.set(id, b);
    return b;
  };
  const railButton = button('Choose lost items', () => setRail(Boolean(rail.hidden)), { class: 'rail-toggle' });

  const rail = h('aside', { class: 'rail', 'aria-label': 'What is lost' });
  const canvas = h('div', {
    class: 'graph-canvas',
    role: 'img',
    'aria-label': 'Graph of factors, recovery paths and accounts. The panel beside it lists the same facts as text.',
  });
  const card = h('div', { class: 'card', hidden: true });
  const graphTools = h(
    'div',
    { class: 'graph-tools' },
    button('Replay cascade', () => analysis && graphView.show(analysis.view, REPLAY_MS)),
    button('Show all', () => {
      select(null);
      graphView.fit();
    }),
  );
  const emptyState = h(
    'div',
    { class: 'empty-state', hidden: true },
    h('h2', {}, 'Your graph is empty'),
    h('p', {}, 'Load the demo persona to see how it works, or add your own first account.'),
    h(
      'div',
      { class: 'actions' },
      button('Load demo persona', () => void loadDemo(), { class: 'primary' }),
      button('Add your first account', () => editor.open()),
    ),
  );
  const legendItem = (kind: string, text: string) =>
    h('li', {}, h('span', { class: `swatch ${kind}`, 'aria-hidden': 'true' }), text);
  const legend = h(
    'ul',
    { class: 'legend', 'aria-label': 'Legend' },
    legendItem('factor', 'Factor'),
    legendItem('ok', 'Recoverable'),
    legendItem('locked', 'Locked out'),
    legendItem('cycle', 'Lockout cycle'),
    legendItem('lost', 'Lost'),
    legendItem('attacker', 'Attacker'),
    legendItem('reach', 'In attacker’s reach'),
    legendItem('path', 'Dot: a path. Arrows point to what it helps recover'),
  );

  const summary = h('div', { class: 'summary', 'aria-live': 'polite' });
  const tabBody = h('div', { class: 'tab-body' });
  const tabButtons = new Map<Tab, HTMLButtonElement>();
  const tabButton = (id: Tab) => {
    const b = button('', () => setTab(id), { class: 'segment', 'aria-pressed': String(id === tab), 'data-tab': id });
    tabButtons.set(id, b);
    return b;
  };
  const panel = h(
    'aside',
    { class: 'panel', 'aria-label': 'Result' },
    summary,
    h(
      'div',
      { class: 'segments tabs', role: 'group', 'aria-label': 'Details' },
      tabButton('why'),
      tabButton('fixes'),
      tabButton('weak'),
    ),
    tabBody,
  );

  const drawer = new Drawer(log, engine, {
    sendBadStatement: () => void sendBadStatement(),
    restartEngine: () => void restartEngine(),
    close: () => setDrawer(false),
  });
  const sheet = new SheetView(() => sheetButton.focus());

  fill(
    root,
    h(
      'header',
      { class: 'top' },
      h('div', { class: 'brand' }, h('h1', {}, 'Lockout'), h('p', {}, 'Your account recovery map. It stays in this browser.')),
      h('nav', { 'aria-label': 'Tools' }, sheetButton, editButton, menu, inspectButton, fileInput),
    ),
    h(
      'div',
      { class: 'scenarios', role: 'group', 'aria-label': 'Scenario' },
      h('span', { class: 'label' }, 'What if…'),
      h(
        'div',
        { class: 'segments' },
        scenarioButton('none', 'Nothing is lost', NO_LOSS),
        PRESETS.map((p) => scenarioButton(p.id, p.label, { preset: p.id })),
      ),
      railButton,
    ),
    bannerBox,
    h(
      'main',
      {},
      rail,
      h(
        'section',
        { class: 'graph', 'aria-label': 'Graph' },
        h(
          'div',
          { class: 'graph-stage' },
          canvas,
          graphTools,
          card,
          emptyState,
        ),
        legend,
      ),
      panel,
    ),
    drawer.element,
    toast,
  );
  document.body.append(sheet.element, overlay);

  const graphView = new GraphView(canvas, (item) => select(item));
  const editor = new Editor({
    graph: () => graph,
    write: async (change) => {
      await write('save your change', () => change(q));
    },
  });

  function setRail(open: boolean): void {
    rail.hidden = !open;
    railButton.setAttribute('aria-pressed', String(open));
    railButton.textContent = open ? 'Hide the item list' : 'Choose lost items';
  }
  setRail(window.innerWidth >= WIDE);

  function setDrawer(open: boolean): void {
    // Focus inside the drawer would be lost when it hides: give it back to the button.
    const hadFocus = drawer.element.contains(document.activeElement);
    drawer.setOpen(open);
    inspectButton.setAttribute('aria-expanded', String(open));
    if (!open && hadFocus) inspectButton.focus();
  }

  function setTab(next: Tab): void {
    tab = next;
    renderTab();
  }

  function select(item: ItemRef | null): void {
    selected = item && item.type !== 'Other' ? item : null;
    group = null;
    graphView.focus(selected && { type: 'item', item: selected });
    renderSelection();
    if (selected?.type === 'Account' && tab === 'why') {
      tabBody
        .querySelector(`li[data-account="${CSS.escape(selected.id)}"]`)
        ?.scrollIntoView({ block: 'nearest', behavior: 'auto' });
    }
  }

  function renderSelection(): void {
    if (!analysis) {
      card.hidden = true;
      return;
    }
    renderCard(card, lookup, analysis, actions, selected);
    if (tab === 'why') {
      for (const li of tabBody.querySelectorAll<HTMLElement>('li[data-account]')) {
        li.classList.toggle('selected', selected?.type === 'Account' && li.dataset.account === selected.id);
      }
    }
  }

  function renderTab(): void {
    const labels: Record<Tab, string> = {
      why: `Why locked${analysis ? ` (${analysis.result.locked.length})` : ''}`,
      fixes: `Fixes${analysis && !(analysis.failed && !analysis.advice) ? ` (${analysis.advice ? analysis.advice.fixes.length : '…'})` : ''}`,
      weak: 'Weak points',
    };
    for (const [id, b] of tabButtons) {
      b.textContent = labels[id];
      b.setAttribute('aria-pressed', String(id === tab));
    }
    if (!analysis) {
      fill(tabBody);
      return;
    }
    if (tab === 'why') renderWhy(tabBody, lookup, analysis, actions, selected);
    else if (tab === 'fixes') renderFixes(tabBody, lookup, analysis, actions, (fix) => void applyFixAction(fix));
    else renderWeak(tabBody, lookup, analysis, actions);
  }

  function renderScenarioButtons(): void {
    for (const [id, b] of scenarioButtons) {
      const preset = PRESETS.find((p) => p.id === id);
      const chosen = preset ? state.preset === id : state.preset === null && scenarioTitle(state) === 'No loss';
      b.setAttribute('aria-pressed', String(chosen));
      const available = preset ? presetAvailable(preset, graph) : graph.accounts.length > 0;
      b.disabled = !available;
      b.title = !available && preset?.scenario.takeoverRole ? 'Mark one account as your primary email in Edit graph.' : '';
    }
  }

  function renderResult(): void {
    if (!analysis) return;
    renderSummary(summary, lookup, analysis, actions);
    renderLossList(rail, lookup, analysis, actions);
    renderTab();
    renderSelection();
  }

  function showEmpty(): void {
    analysis = undefined;
    emptyState.hidden = false;
    canvas.hidden = true;
    legend.hidden = true;
    graphTools.hidden = true;
    card.hidden = true;
    sheetButton.disabled = true;
    fill(summary, h('p', { class: 'headline' }, 'No accounts yet'));
    fill(rail);
    renderTab();
    renderScenarioButtons();
  }

  let toastToken = 0;
  let toastTimer: ReturnType<typeof setTimeout> | undefined;

  function showToast(content: Child, ms = 5000): void {
    const token = ++toastToken;
    clearTimeout(toastTimer);
    fill(toast, content);
    toast.hidden = false;
    toastTimer = setTimeout(() => {
      if (toastToken === token) toast.hidden = true;
    }, ms);
  }

  function notify(text: string): void {
    showToast(text, 5000);
  }

  function banner(kind: Banner, title: string, detail: string, retry?: () => void): void {
    bannerBox.hidden = false;
    bannerBox.className = `banner ${kind}`;
    bannerBox.setAttribute('role', kind === 'error' ? 'alert' : 'status');
    fill(
      bannerBox,
      h('p', {}, h('strong', {}, title), ' ', detail),
      retry && button('Try again', retry, { class: 'small' }),
      button('Dismiss', () => (bannerBox.hidden = true), { class: 'small' }),
    );
  }

  /* ---------- scenarios ---------- */

  function choose(next: ScenarioState): void {
    state = next;
    selected = null;
    group = null;
    graphView.focus(null);
    refresh(next.preset === null ? 0 : CASCADE_MS);
  }

  async function flip(kind: 'factor' | 'account' | 'takeover', id: string): Promise<void> {
    const started = performance.now();
    // Another toggle may come in while this waits. Take the result of the scenario chosen now.
    let waited: typeof pending;
    let base: ScenarioResult | undefined;
    do {
      waited = pending;
      base = await waited;
    } while (waited !== pending);
    if (!base) {
      // The saved graph is being changed or read: no result to toggle yet.
      // Keep the newest toggle and run it when the read is done (see reload).
      if (holds > 0) {
        queuedFlip = { kind, id };
        notify('Saving… the change you clicked follows in a moment.');
      }
      return;
    }
    state = toggle(state, base, kind, id);
    refresh(0, started);
  }

  /** Runs the chosen scenario, shows it, then fills in the weak points and the fixes. */
  function refresh(stepMs = 0, started = performance.now()): void {
    const token = ++generation;
    // A value from the scenario before would look like this one's.
    delete document.documentElement.dataset.adviceMs;
    if (holds > 0) {
      // The read that follows the change runs the chosen scenario.
      pending = Promise.resolve(undefined);
      renderScenarioButtons();
      return;
    }
    if (graph.accounts.length === 0) {
      pending = Promise.resolve(undefined);
      showEmpty();
      return;
    }
    const preset = PRESETS.find((p) => p.id === state.preset);
    if (preset && !presetAvailable(preset, graph)) state = NO_LOSS;
    const chosen = state;
    const scenario = toScenario(chosen, graph);
    renderScenarioButtons();

    const result = runScenario(guarded(token, q), scenario);
    pending = result.catch(() => undefined);

    void (async () => {
      const next = await result;
      current(token);
      const view = scenarioView(graph, next);
      analysis = { state: chosen, result: next, view, elapsed: 0 };
      emptyState.hidden = true;
      canvas.hidden = false;
      legend.hidden = false;
      graphTools.hidden = false;
      sheetButton.disabled = false;
      graphView.show(view, stepMs);
      if (group) graphView.focus({ type: 'group', accounts: group });
      else graphView.refocus();
      renderResult();
      analysis.elapsed = performance.now() - started;
      renderSummary(summary, lookup, analysis, actions);
      document.documentElement.dataset.resultMs = String(Math.round(analysis.elapsed));
      if (shownAt === undefined) {
        shownAt = performance.now();
        document.documentElement.dataset.graphMs = String(Math.round(shownAt));
        drawer.setNote(`The graph appeared ${(shownAt / 1000).toFixed(1)} s after the page started to load.`);
      }

      const spof = await rankSpof(guarded(token, q), next);
      current(token);
      analysis.spof = spof;
      if (tab === 'weak') renderTab();

      const advice = await advise(guarded(token, q), scratch(token), scenario);
      current(token);
      analysis.advice = advice;
      engineStops = 0;
      document.documentElement.dataset.adviceMs = String(Math.round(performance.now() - started));
      renderTab();
    })().catch((error: unknown) => {
      if (token !== generation || error instanceof Superseded) return;
      // The result may be on screen already: stop the tabs that still wait.
      if (analysis) {
        analysis.failed = true;
        renderTab();
      }
      fail(error, 'work out this scenario');
    });
  }

  /* ---------- the saved graph ---------- */

  /** Reads the saved graph again, redraws it and runs the chosen scenario. */
  async function reload(): Promise<void> {
    const load = ++loads;
    holds++;
    generation++;
    try {
      const next = await loadGraph(q);
      // Positions come from the order of recovery with nothing lost.
      const baseline = next.accounts.length > 0 ? await runScenario(q, {}) : undefined;
      if (load !== loads) return;
      const rounds = new Map(baseline?.recovered.map((r) => [r.id, r.round]));
      graph = next;
      lookup = names(graph);
      if (selected && !(selected.type === 'Account' ? lookup.accounts : lookup.factors).has(selected.id)) {
        selected = null;
      }
      group = null;
      analysis = undefined;
      // The canvas must be visible before it can be fitted.
      canvas.hidden = graph.accounts.length === 0;
      graphView.setGraph(graph, layoutGraph(graph, rounds), rounds);
      unshown = true;
    } finally {
      holds--;
      if (holds === 0 && unshown) {
        unshown = false;
        refresh();
        const next = queuedFlip;
        queuedFlip = undefined;
        // An id the change removed is left out by toScenario.
        if (next) void flip(next.kind, next.id);
      }
    }
  }

  /** One change to the saved graph at a time; the screen follows the saved graph. */
  async function write(doing: string, change: () => Promise<unknown>): Promise<void> {
    if (busy) throw new EditError('Another change is still being saved.');
    busy = true;
    const restartsBefore = restarts;
    document.body.classList.add('busy');
    try {
      holds++;
      generation++;
      try {
        await change();
      } finally {
        holds--;
      }
      await reload();
    } catch (error) {
      // The user restarted the engine during the change: restartEngine() reports
      // it and reads the saved graph again. fail() here would see `recovering`
      // and show the fatal overlay.
      const restarted = restarts !== restartsBefore && error instanceof EngineError && !isRejection(error);
      if (restarted) throw error;
      if (!(error instanceof EditError)) fail(error, doing);
      // Show what is saved now. After an engine stop, fail() already does that.
      if (!(error instanceof EngineError) || isRejection(error)) {
        await reload().catch((e: unknown) => fail(e, 'read your graph'));
      }
      throw error;
    } finally {
      busy = false;
      document.body.classList.remove('busy');
    }
  }

  let recovering = false;
  /** How many times the user restarted the engine (Inspect drawer). */
  let restarts = 0;

  /** Says what happened. After an engine stop it reads the saved graph again. */
  function fail(error: unknown, doing: string): void {
    if (error instanceof Superseded) return;
    if (error instanceof EngineError && error.code === 'locked') return showLocked();
    if (isRejection(error)) {
      banner('error', `The engine could not ${doing}.`, `It said: ${message(error)}.`);
      return;
    }
    if (error instanceof EngineError) {
      if (recovering) return showFatal(error.message);
      if (++engineStops > MAX_STOPS) {
        banner('error', 'The database engine keeps stopping.', `${error.message}.`, () => {
          engineStops = 0;
          void recover(true);
        });
        return;
      }
      banner('error', 'The database engine stopped.', `${error.message}. Opening your saved graph again…`);
      void recover(true);
      return;
    }
    banner('error', `Could not ${doing}.`, message(error), () => void recover(true));
  }

  async function recover(announce: boolean): Promise<void> {
    if (recovering) return;
    recovering = true;
    try {
      await reload();
      const note = `Your saved graph is intact: ${plural(graph.accounts.length, 'account')}.`;
      if (announce) banner('ok', 'The engine is running again.', note);
      else bannerBox.querySelector('p')?.append(` ${note}`);
    } catch (error) {
      if (error instanceof EngineError && error.code === 'locked') showLocked();
      else if (!(error instanceof Superseded)) showFatal(message(error));
    } finally {
      recovering = false;
    }
  }

  /**
   * Set after the first start, so boot loads the persona only into a browser
   * that never had Lockout. Without it, a graph the user emptied on purpose
   * became the persona again on the next reload. Not data: just a flag.
   */
  const SEEDED_KEY = 'lockout.seeded';
  function seeded(): boolean {
    try {
      return localStorage.getItem(SEEDED_KEY) === '1';
    } catch {
      return false; // storage blocked: behave like a first start
    }
  }
  function markSeeded(): void {
    try {
      localStorage.setItem(SEEDED_KEY, '1');
    } catch {
      // Storage blocked: an empty graph gets the persona again on reload.
    }
  }

  async function loadPersona(): Promise<void> {
    await replaceGraph(engine, await prepareImport(engine, persona));
  }

  /** write() reports every error except a refused second change; say that one here. */
  function busyNotice(error: unknown): void {
    if (error instanceof EditError) notify(`${error.message} Try again in a moment.`);
  }

  async function loadDemo(): Promise<void> {
    state = NO_LOSS;
    await write('load the demo persona', loadPersona).then(() => notify('Demo persona loaded.'), busyNotice);
  }

  async function applyFixAction(fix: FixRef): Promise<void> {
    if (busy) {
      notify('Another change is still being saved. Try again in a moment.');
      return;
    }
    const yes = await confirmDialog({
      title: 'Apply this fix?',
      body: describeFixChanges(graph, fix),
      confirm: 'Apply',
    });
    if (!yes) return;
    if (busy) {
      notify('Another change is still being saved. Try again in a moment.');
      return;
    }
    let snapshot: string;
    try {
      snapshot = await exportScript(q, new Date());
    } catch (error) {
      fail(error, 'save a snapshot before applying this fix');
      return;
    }
    try {
      await write('apply the fix', () => applyFix(q, graph, fix));
    } catch (error) {
      if (error instanceof EditError) {
        if (busy) busyNotice(error);
        else banner('error', 'Could not apply this fix.', error.message);
      }
      return;
    }
    let undone = false;
    showToast(
      [
        'Applied. ',
        button(
          'Undo',
          () => {
            if (undone) return;
            undone = true;
            toast.hidden = true;
            toastToken++;
            clearTimeout(toastTimer);
            void write('undo the fix', async () => replaceGraph(engine, await prepareImport(engine, snapshot))).then(
              () => notify('Undone.'),
              (error: unknown) => {
                if (error instanceof EditError) busyNotice(error);
              },
            );
          },
          { class: 'small' },
        ),
      ],
      15_000,
    );
  }

  async function menuAction(action: () => Promise<void>): Promise<void> {
    menu.open = false;
    try {
      await action();
    } catch (error) {
      // write() already reported it.
      if (!(error instanceof EngineError)) banner('error', 'That did not work.', message(error));
    }
  }

  async function exportFile(): Promise<void> {
    const date = new Date();
    let script: string;
    try {
      script = await exportScript(q, date);
    } catch (error) {
      return fail(error, 'export your graph');
    }
    const name = `lockout-graph-${date.toISOString().slice(0, 10)}.cypher`;
    const url = URL.createObjectURL(new Blob([script], { type: 'text/plain' }));
    h('a', { href: url, download: name }).click();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
    notify(`Exported ${plural(graph.accounts.length, 'account')} to ${name}.`);
  }

  async function importFile(): Promise<void> {
    const file = fileInput.files?.[0];
    // Cleared, so choosing the same file again is noticed.
    fileInput.value = '';
    if (!file) return;
    const refuse = (reason: string) =>
      banner('error', `Could not import ${file.name}.`, `${reason}. Your saved graph is unchanged.`);
    if (file.size > MAX_IMPORT_BYTES) return refuse('The file is larger than 2 MB');
    let prepared;
    try {
      prepared = await prepareImport(engine, await file.text());
    } catch (error) {
      if (error instanceof ImportError) return refuse(`The file was not loaded: ${error.message}`);
      return fail(error, `import ${file.name}`);
    }
    const { accounts, factors, paths } = prepared.counts;
    const yes = await confirmDialog({
      title: 'Replace your saved graph?',
      body:
        `${file.name} holds ${plural(accounts, 'account')}, ${plural(factors, 'factor')} and ` +
        `${plural(paths, 'recovery path')}. It replaces the ${plural(graph.accounts.length, 'account')} saved now.`,
      confirm: 'Replace my graph',
      danger: true,
    });
    if (!yes) return;
    state = NO_LOSS;
    await write(`import ${file.name}`, () => replaceGraph(engine, prepared)).then(
      () => {
        bannerBox.hidden = true;
        notify(`Imported ${plural(accounts, 'account')}, ${plural(factors, 'factor')} and ${plural(paths, 'recovery path')}.`);
      },
      busyNotice,
    );
  }

  async function reset(): Promise<void> {
    const yes = await confirmDialog({
      title: 'Reset to the demo persona?',
      body: 'Your saved graph is replaced and your edits are lost. Export it first if you want to keep them.',
      confirm: 'Reset',
      danger: true,
    });
    if (yes) await loadDemo();
  }

  async function startEmpty(): Promise<void> {
    const yes = await confirmDialog({
      title: 'Start an empty graph?',
      body:
        'Everything saved in this browser is removed. Export it first if you want to keep it. ' +
        'The graph stays empty until you add to it, import a file or load the demo persona.',
      confirm: 'Remove everything',
      danger: true,
    });
    if (!yes) return;
    state = NO_LOSS;
    await write('empty your graph', () => engine.execute('MATCH (n) DETACH DELETE n'));
  }

  async function openSheet(): Promise<void> {
    try {
      // Run the scenario again: the sheet must match the graph as it is now.
      const chosen = state;
      const result = await runScenario(q, toScenario(chosen, graph));
      sheet.show(await breakGlass(q, result), scenarioTitle(chosen), new Date());
    } catch (error) {
      fail(error, 'make the break-glass sheet');
    }
  }

  /* ---------- error recovery tests (AC11) ---------- */

  async function sendBadStatement(): Promise<void> {
    try {
      await engine.execute('MATCH (n RETURN n');
    } catch (error) {
      fail(error, 'run the test statement');
      await recover(false);
    }
  }

  async function restartEngine(): Promise<void> {
    restarts++;
    generation++;
    engineStops = 0;
    engine.restart();
    banner('error', 'You restarted the engine.', 'Opening your saved graph again…');
    await recover(true);
  }

  /* ---------- start ---------- */

  function showOverlay(...children: Parameters<typeof fill>[1][]): void {
    overlay.hidden = false;
    root.inert = true;
    fill(overlay, h('div', { class: 'overlay-box', role: 'alertdialog', 'aria-label': 'Lockout status' }, children));
  }

  function hideOverlay(): void {
    overlay.hidden = true;
    root.inert = false;
  }

  function showLocked(): void {
    showOverlay(
      h('h2', {}, 'Lockout is open in another tab'),
      h('p', {}, 'The saved graph can be used by one tab at a time. Close the other tab, then try again. Nothing is lost.'),
      button('Try again', () => void boot(), { class: 'primary' }),
    );
    overlay.querySelector('button')?.focus();
  }

  function showFatal(detail: string): void {
    showOverlay(
      h('h2', {}, 'The database engine could not start'),
      h('p', {}, detail),
      h('p', {}, 'Your saved graph was not changed.'),
      button('Try again', () => void boot(), { class: 'primary' }),
    );
  }

  async function boot(): Promise<void> {
    const progress = h('progress', { max: WASM_BYTES, value: 0, 'aria-label': 'Loading the database engine' });
    const status = h('p', { role: 'status' }, 'Loading the database engine…');
    showOverlay(h('h2', {}, 'Lockout'), status, progress);
    let slow: ReturnType<typeof setTimeout> | undefined;
    const opening = () => {
      status.textContent = 'Opening your saved graph…';
      slow ??= setTimeout(
        () => (status.textContent = 'Still waiting for the saved graph. Is Lockout open in another tab?'),
        SLOW_OPEN_MS,
      );
    };
    onProgress = (loaded) => {
      progress.value = Math.min(loaded, WASM_BYTES);
      const mb = (bytes: number) => (bytes / 1_000_000).toFixed(1);
      status.textContent = `Loading the database engine: ${mb(loaded)} of ${mb(WASM_BYTES)} MB`;
      if (loaded >= WASM_BYTES) opening();
    };
    try {
      const [row] = await q('MATCH (n) RETURN count(n) AS n');
      // Only a first start gets the persona; a graph the user emptied stays empty.
      if (Number(row?.n) === 0 && !seeded()) {
        status.textContent = 'Loading the demo persona…';
        await loadPersona();
      }
      markSeeded();
      await reload();
      hideOverlay();
    } catch (error) {
      if (error instanceof EngineError && error.code === 'locked') showLocked();
      else showFatal(message(error));
    } finally {
      clearTimeout(slow);
    }
  }

  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || document.querySelector('dialog[open]')) return;
    if (!sheet.element.hidden) sheet.hide();
    else if (menu.open) menu.open = false;
    else if (selected || group) select(null);
    else if (drawer.open) setDrawer(false);
  });
  document.addEventListener('click', (event) => {
    if (menu.open && !menu.contains(event.target as Node)) menu.open = false;
  });

  // For checks from the browser console. Not part of the production build.
  if (import.meta.env.DEV) Object.assign(window, { engine });

  void boot();
}
