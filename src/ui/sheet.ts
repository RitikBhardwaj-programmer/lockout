/**
 * FR8: the break-glass sheet on screen and on paper. It prints what
 * breakGlass() returns: names, kinds and places, in the fixpoint's order.
 */
import { kindLabel, locationLabel, plural } from '../app/labels';
import type { BreakGlassSheet, SheetMethod } from '../core/breakglass';
import type { ExplanationStatus } from '../core/recover';
import { button, fill, h } from './dom';

const REASONS: Record<ExplanationStatus, string> = {
  taken_over: 'An attacker controls it or can reach it',
  blocked: 'Something it needs is missing',
  lost: 'Marked lost',
  no_paths: 'No recovery set up',
};

function method(m: SheetMethod): HTMLElement {
  const detail =
    m.type === 'account'
      ? `your account from step ${m.step}`
      : [kindLabel(m.kind).toLowerCase(), locationLabel(m.location)].filter(Boolean).join(', ');
  return h('li', {}, h('span', { class: 'what' }, m.name), detail === '' ? '' : ` (${detail})`);
}

export class SheetView {
  readonly element = h('section', { id: 'sheet', class: 'sheet', hidden: true, 'aria-label': 'Break-glass sheet' });

  constructor(private readonly onClose: () => void) {}

  show(sheet: BreakGlassSheet, scenario: string, date: Date): void {
    fill(
      this.element,
      h(
        'div',
        { class: 'sheet-tools' },
        button('Print this sheet', () => window.print(), { class: 'primary' }),
        button('Back to the graph', () => this.hide()),
      ),
      h(
        'article',
        {},
        h('h1', {}, 'Break-glass sheet'),
        h(
          'p',
          { class: 'sheet-meta' },
          `Scenario: ${scenario}. Made on ${date.toISOString().slice(0, 10)} by Lockout.`,
        ),
        h(
          'p',
          {},
          'Get your accounts back in this order. A step needs everything listed under it, and uses only things you ',
          'still have and accounts from earlier steps. This sheet holds names, methods and places, never a password ',
          'or a code. Keep it somewhere safe.',
        ),
        sheet.steps.length === 0
          ? h('p', { class: 'empty' }, 'No account can be recovered in this scenario.')
          : h(
              'ol',
              { class: 'steps' },
              sheet.steps.map((step) =>
                h(
                  'li',
                  {},
                  h('span', { class: 'box', 'aria-hidden': 'true' }),
                  h('span', { class: 'number' }, `${step.step}.`),
                  h('div', {}, h('h2', {}, step.account), h('ul', {}, step.methods.map(method))),
                ),
              ),
            ),
        sheet.notRecoverable.length > 0 && [
          h('h2', { class: 'stuck' }, `Cannot be recovered: ${plural(sheet.notRecoverable.length, 'account')}`),
          // One line per reason, so the list stays short on paper.
          h(
            'dl',
            { class: 'not-recoverable' },
            (Object.keys(REASONS) as ExplanationStatus[]).map((reason) => {
              const accounts = sheet.notRecoverable
                .filter((n) => n.reason === reason)
                .map((n) => n.account)
                .sort((a, b) => a.localeCompare(b));
              return (
                accounts.length > 0 && [
                  h('dt', { class: 'what' }, `${REASONS[reason]} (${accounts.length})`),
                  h('dd', {}, accounts.join(', ')),
                ]
              );
            }),
          ),
        ],
      ),
    );
    this.element.hidden = false;
    document.body.classList.add('sheet-open');
    window.scrollTo(0, 0);
    this.element.querySelector('button')?.focus();
  }

  hide(): void {
    if (this.element.hidden) return;
    this.element.hidden = true;
    document.body.classList.remove('sheet-open');
    this.onClose();
  }
}
