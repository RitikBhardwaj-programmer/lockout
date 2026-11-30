/**
 * FR9: the inspect drawer. Every Cypher statement the app ran, newest first,
 * with the engine's elapsed_ms and a plan on request. PROFILE runs a statement,
 * so only a read is profiled; for a statement that writes, EXPLAIN plans it
 * without running it. Both run against the saved graph.
 */
import { elapsedMs, type CallLog, type LogEntry } from '../app/log';
import { formatPlan } from '../app/plan';
import { canWrite, hasPlanPrefix, splitStatements } from '../app/script';
import type { EngineClient } from '../engine/client';
import { button, fill, h } from './dom';

const SHOWN = 150;

export type Filter = 'all' | 'saved' | 'scratch' | 'failed';

export interface DrawerActions {
  sendBadStatement(): void;
  restartEngine(): void;
  close(): void;
}

const ms = (value: number | undefined): string => (value === undefined ? 'no time' : `${value.toFixed(2)} ms`);

export class Drawer {
  readonly element: HTMLElement;
  private readonly list = h('ol', { class: 'calls' });
  private readonly summary = h('p', { class: 'drawer-summary' });
  private readonly note = h('p', { class: 'drawer-note' });
  /** Focus moves here on open, so a keyboard user starts inside the drawer. */
  private readonly heading = h('h2', { tabindex: '-1' }, 'Cypher the app ran');
  // The advisor runs hundreds of scratch statements; start on the saved graph's
  // own Cypher, so the fixpoint rounds are the first thing a reader sees.
  private filter: Filter = 'saved';
  private pending = false;

  constructor(
    private readonly log: CallLog,
    private readonly engine: EngineClient,
    actions: DrawerActions,
  ) {
    const filters: [Filter, string][] = [
      ['all', 'All'],
      ['saved', 'Saved graph'],
      ['scratch', 'Scratch copy'],
      ['failed', 'Failed'],
    ];
    const filterButtons = filters.map(([value, label]) =>
      button(
        label,
        () => {
          this.filter = value;
          for (const b of filterButtons) b.setAttribute('aria-pressed', String(b.textContent === label));
          this.render();
        },
        { 'aria-pressed': String(value === this.filter), class: 'segment' },
      ),
    );

    this.element = h(
      'section',
      { class: 'drawer', hidden: true, 'aria-label': 'Cypher the app ran' },
      h(
        'header',
        {},
        this.heading,
        h('div', { class: 'segments', role: 'group', 'aria-label': 'Filter' }, filterButtons),
        h(
          'div',
          { class: 'recovery', role: 'group', 'aria-label': 'Test error recovery' },
          h('span', {}, 'Test recovery:'),
          button('Send an invalid statement', actions.sendBadStatement, { class: 'small' }),
          button('Restart the engine', actions.restartEngine, { class: 'small' }),
        ),
        button('Close', actions.close, { class: 'small' }),
      ),
      this.summary,
      this.note,
      this.list,
    );

    log.subscribe(() => this.schedule());
  }

  get open(): boolean {
    return !this.element.hidden;
  }

  setOpen(open: boolean): void {
    this.element.hidden = !open;
    if (open) {
      this.render();
      this.heading.focus();
    }
  }

  /** A line under the summary, e.g. how long the first graph took to appear. */
  setNote(text: string): void {
    this.note.textContent = text;
  }

  /** Many statements arrive at once; draw them together. */
  private schedule(): void {
    if (this.pending || !this.open) return;
    this.pending = true;
    setTimeout(() => {
      this.pending = false;
      this.render();
    }, 200);
  }

  private matches(entry: LogEntry): boolean {
    if (this.filter === 'all') return true;
    if (this.filter === 'failed') return entry.error !== undefined;
    return entry.target === this.filter;
  }

  /** Adds new entries at the top and keeps the ones already drawn, so an open one stays open. */
  private render(): void {
    const wanted = this.log.list().filter((e) => this.matches(e)).slice(-SHOWN).reverse();
    this.summary.textContent =
      `${this.log.total} statements and scripts since the page loaded. ` +
      `Showing the newest ${wanted.length}${this.filter === 'all' ? '' : ' that match'}.`;

    const drawn = new Map([...this.list.children].map((li) => [(li as HTMLElement).dataset.seq!, li as HTMLElement]));
    let before = this.list.firstElementChild;
    for (const entry of wanted) {
      const kept = drawn.get(String(entry.seq));
      if (kept) {
        drawn.delete(String(entry.seq));
        if (kept === before) before = kept.nextElementSibling;
        else this.list.insertBefore(kept, before);
      } else this.list.insertBefore(this.item(entry), before);
    }
    for (const stale of drawn.values()) stale.remove();
  }

  private item(entry: LogEntry): HTMLElement {
    const statements = entry.kind === 'script' ? splitStatements(entry.text) : [entry.text];
    const first = (statements[0] ?? entry.text).replace(/^(\s*\/\/[^\n]*\n)+/, '').replace(/\s+/g, ' ').trim();
    const body = h('div', { class: 'call-body' });
    const details = h(
      'details',
      {},
      h(
        'summary',
        {},
        h('span', { class: 'seq' }, `#${entry.seq}`),
        h('span', { class: `badge ${entry.target}` }, entry.target === 'saved' ? 'saved' : 'scratch'),
        h(
          'span',
          { class: entry.error ? 'elapsed failed' : 'elapsed' },
          entry.error ? 'failed' : ms(elapsedMs(entry)),
        ),
        h(
          'code',
          { class: 'first' },
          entry.kind === 'script' ? `script, ${statements.length} statements: ${first}` : first,
        ),
      ),
      body,
    );
    // The body is built only when somebody opens it.
    details.addEventListener('toggle', () => {
      if (details.open && body.childElementCount === 0) this.fillBody(body, entry, statements);
    });
    return h('li', { 'data-seq': entry.seq }, details);
  }

  private fillBody(body: HTMLElement, entry: LogEntry, statements: string[]): void {
    const error =
      entry.error &&
      h(
        'p',
        { class: 'call-error' },
        `${entry.error.code} error: ${entry.error.message}. The engine sends no elapsed_ms for a failed call.`,
      );
    const params =
      entry.params &&
      h('details', {}, h('summary', {}, 'Parameters'), h('pre', {}, clip(JSON.stringify(entry.params, null, 1))));

    if (entry.kind === 'script') {
      fill(
        body,
        error,
        h(
          'ol',
          { class: 'statements' },
          statements.map((text, i) =>
            h(
              'li',
              {},
              h('span', { class: 'elapsed' }, `elapsed_ms: ${ms(entry.envelopes?.[i]?.elapsed_ms)}`),
              h('pre', {}, text),
              this.planControl(text, entry),
            ),
          ),
        ),
        params,
      );
      return;
    }
    const envelope = entry.envelopes?.[0];
    fill(
      body,
      error,
      h('pre', {}, entry.text),
      envelope &&
        h('p', {}, `elapsed_ms: ${envelope.elapsed_ms ?? 'not sent'}. Rows returned: ${envelope.rows.length}.`),
      params,
      envelope?.plan ? h('pre', { class: 'plan' }, formatPlan(envelope.plan)) : this.planControl(entry.text, entry),
    );
  }

  private planControl(text: string, entry: LogEntry): HTMLElement | null {
    // A failed statement has no plan to show.
    if (entry.error || hasPlanPrefix(text)) return null;
    const writes = canWrite(text);
    const keyword = writes ? 'EXPLAIN' : 'PROFILE';
    const output = h('div', {});
    const run = async () => {
      fill(output, h('p', { class: 'working' }, 'Asking the engine…'));
      try {
        const envelope = await this.engine.execute(`${keyword} ${text}`, entry.params);
        fill(
          output,
          h(
            'p',
            {},
            writes
              ? 'EXPLAIN plans the statement without running it, because it writes.'
              : `PROFILE ran it again. elapsed_ms: ${envelope.elapsed_ms ?? 'not sent'}.`,
            entry.target === 'scratch' ? ' Planned against the saved graph; the scratch copy is gone.' : '',
          ),
          h('pre', { class: 'plan' }, formatPlan(envelope.plan)),
        );
      } catch (error) {
        fill(output, h('p', { class: 'call-error' }, error instanceof Error ? error.message : String(error)));
      }
    };
    return h(
      'div',
      { class: 'plan-control' },
      button(writes ? 'Show EXPLAIN plan' : 'Show PROFILE plan', () => void run(), { class: 'small' }),
      output,
    );
  }
}

const clip = (text: string): string => (text.length > 4000 ? `${text.slice(0, 4000)}\n… (cut)` : text);
