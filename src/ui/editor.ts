/**
 * FR12: the editor dialog. It has no field for a password, code or key, and
 * says so: everything typed here can appear on the break-glass sheet.
 */
import {
  deleteItem,
  DEVICE_ROLES,
  EditError,
  hiddenNeeds,
  NAME_LIMIT,
  pathsRemovedWith,
  PRIMARY_EMAIL,
  saveAccount,
  saveAccountWithPath,
  saveFactor,
  savePath,
  type Deletable,
} from '../app/edit';
import type { Graph, PathNode } from '../app/graph';
import { KIND_LABELS, LOCATION_LABELS, plural } from '../app/labels';
import { FACTOR_KINDS, type ItemRef, type Query } from '../core/model';
import { button, confirmDialog, fill, h, type Child } from './dom';
import { names } from './names';

export interface EditorHost {
  graph(): Graph;
  /** Runs a change on the saved graph and reloads it. */
  write(change: (q: Query) => Promise<unknown>): Promise<void>;
}

type Section = 'account' | 'factor' | 'path';

export class Editor {
  private readonly dialog = h('dialog', { class: 'editor', 'aria-labelledby': 'editor-title' });
  private section: Section = 'account';
  /** '' means a new item. */
  private chosen = '';
  /** For a path: the account it belongs to. */
  private account = '';
  private message = '';
  private failed = false;

  constructor(private readonly host: EditorHost) {
    document.body.append(this.dialog);
  }

  open(item?: ItemRef): void {
    if (item?.type === 'Account') [this.section, this.chosen, this.account] = ['account', item.id, item.id];
    else if (item?.type === 'Factor') [this.section, this.chosen] = ['factor', item.id];
    this.message = '';
    this.failed = false;
    this.render();
    if (!this.dialog.open) this.dialog.showModal();
  }

  private show(section: Section, chosen = ''): void {
    this.section = section;
    this.chosen = chosen;
    this.message = '';
    this.failed = false;
    this.render();
  }

  private render(): void {
    const graph = this.host.graph();
    const tabs: [Section, string][] = [
      ['account', 'Account'],
      ['factor', 'Factor'],
      ['path', 'Recovery path'],
    ];
    const form =
      this.section === 'account'
        ? this.accountForm(graph)
        : this.section === 'factor'
          ? this.factorForm(graph)
          : this.pathForm(graph);

    fill(
      this.dialog,
      h(
        'header',
        {},
        h('h2', { id: 'editor-title' }, 'Edit your graph'),
        button('Close', () => this.dialog.close(), { class: 'small' }),
      ),
      h(
        'p',
        { class: 'warning' },
        h('strong', {}, 'Names and places only. '),
        'Never type a password, PIN, recovery code or key: what you enter here is stored in this browser and printed on the break-glass sheet.',
      ),
      h(
        'div',
        { class: 'segments', role: 'group', 'aria-label': 'What to edit' },
        tabs.map(([value, label]) =>
          button(label, () => this.show(value), { class: 'segment', 'aria-pressed': String(value === this.section) }),
        ),
      ),
      form,
      h('p', { class: this.failed ? 'status failed' : 'status', role: 'status' }, this.message),
    );
  }

  private picker(label: string, options: [string, string][], value: string, onPick: (value: string) => void): HTMLElement {
    return h(
      'label',
      { class: 'field' },
      h('span', {}, label),
      h(
        'select',
        { onChange: (event: Event) => onPick((event.target as HTMLSelectElement).value) },
        options.map(([id, text]) => h('option', { value: id, selected: id === value }, text)),
      ),
    );
  }

  private textField(label: string, name: string, value: string, placeholder: string, list?: string): HTMLElement {
    return h(
      'label',
      { class: 'field' },
      h('span', {}, label),
      h('input', {
        type: 'text',
        name,
        value,
        placeholder,
        maxlength: NAME_LIMIT,
        autocomplete: 'off',
        spellcheck: 'false',
        required: true,
        list,
      }),
    );
  }

  /** The form with Save, and Delete for an existing item. */
  private form(
    fields: Child[],
    save: (q: Query, data: FormData) => Promise<string>,
    remove?: { type: Deletable; id: string; label: string },
  ): HTMLElement {
    return h(
      'form',
      {
        onSubmit: (event: Event) => {
          event.preventDefault();
          const data = new FormData(event.target as HTMLFormElement);
          void this.run(async () => {
            let id = '';
            await this.host.write(async (q) => (id = await save(q, data)));
            this.chosen = id;
            return 'Saved.';
          });
        },
      },
      fields,
      h(
        'div',
        { class: 'actions' },
        remove &&
          button('Delete', () => void this.remove(remove.type, remove.id, remove.label), { class: 'danger' }),
        h('button', { type: 'submit', class: 'primary' }, remove ? 'Save changes' : 'Add'),
      ),
    );
  }

  private async run(task: () => Promise<string>): Promise<void> {
    for (const control of this.dialog.querySelectorAll('button, input, select')) {
      (control as HTMLButtonElement).disabled = true;
    }
    try {
      this.message = await task();
      this.failed = false;
    } catch (error) {
      this.failed = true;
      this.message = error instanceof Error ? error.message : String(error);
      // A rejected entry keeps what was typed.
      if (error instanceof EditError) {
        for (const control of this.dialog.querySelectorAll('button, input, select')) {
          (control as HTMLButtonElement).disabled = false;
        }
        const status = this.dialog.querySelector('.status')!;
        status.className = 'status failed';
        status.textContent = this.message;
        return;
      }
    }
    this.render();
  }

  private async remove(type: Deletable, id: string, label: string): Promise<void> {
    const count = pathsRemovedWith(this.host.graph(), type, id);
    const one = count === 1;
    const relation =
      type === 'account'
        ? `${one ? 'belongs' : 'belong'} to it or ${one ? 'needs' : 'need'} it`
        : `${one ? 'needs' : 'need'} it`;
    const body =
      type === 'path'
        ? 'This recovery path is removed from the saved graph.'
        : count === 0
          ? 'No recovery path belongs to it or needs it.'
          : `This also removes ${plural(count, 'recovery path')} that ${relation}. A path that lost a need would look safer than it is.`;
    if (!(await confirmDialog({ title: `Delete ${label}?`, body, confirm: 'Delete', danger: true }))) return;
    await this.run(async () => {
      await this.host.write((q) => deleteItem(q, type, id));
      this.chosen = '';
      return `Deleted ${label}.`;
    });
  }

  private choices(
    legend: string,
    type: 'Factor' | 'Account',
    items: { id: string; name: string }[],
    has?: (type: 'Factor' | 'Account', id: string) => boolean,
  ): HTMLElement {
    const sorted = [...items].sort((a, b) => a.name.localeCompare(b.name));
    return h(
      'fieldset',
      {},
      h('legend', {}, legend),
      sorted.length === 0
        ? h('p', { class: 'hint' }, 'None yet.')
        : sorted.map((item) =>
            h(
              'label',
              { class: 'check' },
              h('input', { type: 'checkbox', name: type, value: item.id, checked: has?.(type, item.id) ?? false }),
              h('span', {}, item.name),
            ),
          ),
    );
  }

  private readNeeds(data: FormData): ItemRef[] {
    return (['Factor', 'Account'] as const).flatMap((type) =>
      data.getAll(type).map((id) => ({ type, id: String(id) })),
    );
  }

  private accountForm(graph: Graph): Child[] {
    const account = graph.accounts.find((a) => a.id === this.chosen);
    return [
      this.picker(
        'Account',
        [
          ['', 'New account'],
          ...[...graph.accounts].sort((a, b) => a.name.localeCompare(b.name)).map((a): [string, string] => [a.id, a.name]),
        ],
        account?.id ?? '',
        (id) => this.show('account', id),
      ),
      this.form(
        [
          this.textField('Account name', 'name', account?.name ?? '', 'for example Bank'),
          h(
            'label',
            { class: 'check' },
            h('input', { type: 'checkbox', name: 'primary', checked: account?.role === PRIMARY_EMAIL }),
            h('span', {}, 'This is my primary email (the takeover scenario uses it)'),
          ),
          !account &&
            h(
              'fieldset',
              { class: 'recovers-with' },
              h('legend', {}, 'Recovers with (optional)'),
              h('p', { class: 'hint' }, 'Ticked items all work together as this account’s first recovery path.'),
              h(
                'div',
                { class: 'needs-picker' },
                this.choices('Factors', 'Factor', graph.factors),
                this.choices('Accounts', 'Account', graph.accounts),
              ),
            ),
          account &&
            button('Edit its recovery paths', () => {
              this.account = account.id;
              this.show('path');
            }),
        ],
        (q, data) => {
          const input = {
            id: account?.id,
            name: String(data.get('name') ?? ''),
            primary: data.get('primary') !== null,
          };
          if (account) return saveAccount(q, this.host.graph(), input);
          return saveAccountWithPath(q, this.host.graph(), input, this.readNeeds(data));
        },
        account && { type: 'account', id: account.id, label: account.name },
      ),
    ];
  }

  private factorForm(graph: Graph): Child[] {
    const factor = graph.factors.find((f) => f.id === this.chosen);
    const places = new Set([
      ...Object.keys(LOCATION_LABELS),
      ...graph.factors.flatMap((f) => (f.location === undefined ? [] : [f.location])),
    ]);
    const role = h(
      'label',
      { class: 'field' },
      h('span', {}, 'Which device is it?'),
      h(
        'select',
        { name: 'role' },
        [
          ['', 'Another device'],
          ...DEVICE_ROLES.map((r) => [r, r === 'phone' ? 'My phone' : 'My laptop']),
          ...(factor?.role && !(DEVICE_ROLES as readonly string[]).includes(factor.role)
            ? [[factor.role, factor.role]]
            : []),
        ].map(([value, text]) => h('option', { value, selected: value === (factor?.role ?? '') }, text)),
      ),
    );
    const kind = h(
      'select',
      {
        name: 'kind',
        onChange: (event: Event) => (role.hidden = (event.target as HTMLSelectElement).value !== 'device'),
      },
      FACTOR_KINDS.map((k) => h('option', { value: k, selected: k === (factor?.kind ?? 'device') }, KIND_LABELS[k])),
    );
    role.hidden = (factor?.kind ?? 'device') !== 'device';

    return [
      this.picker(
        'Factor',
        [
          ['', 'New factor'],
          ...[...graph.factors].sort((a, b) => a.name.localeCompare(b.name)).map((f): [string, string] => [f.id, f.name]),
        ],
        factor?.id ?? '',
        (id) => this.show('factor', id),
      ),
      this.form(
        [
          this.textField('Factor name', 'name', factor?.name ?? '', 'for example Spare phone'),
          h('label', { class: 'field' }, h('span', {}, 'Kind'), kind),
          role,
          this.textField('Where it is', 'location', factor?.location ?? '', 'for example home', 'places'),
          h(
            'datalist',
            { id: 'places' },
            [...places].map((p) => h('option', { value: p }, LOCATION_LABELS[p] ?? p)),
          ),
          h('p', { class: 'hint' }, 'Scenarios lose everything at "phone", "laptop" and "home".'),
        ],
        (q, data) =>
          saveFactor(q, this.host.graph(), {
            id: factor?.id,
            name: String(data.get('name') ?? ''),
            kind: String(data.get('kind') ?? ''),
            location: String(data.get('location') ?? ''),
            role: String(data.get('role') ?? ''),
          }),
        factor && { type: 'factor', id: factor.id, label: factor.name },
      ),
    ];
  }

  private pathForm(graph: Graph): Child[] {
    if (graph.accounts.length === 0) return [h('p', { class: 'empty' }, 'Add an account first.')];
    const all = names(graph);
    const accounts = [...graph.accounts].sort((a, b) => a.name.localeCompare(b.name));
    if (!all.accounts.has(this.account)) this.account = accounts[0]!.id;
    const own = graph.paths.filter((p) => p.account === this.account);
    const path: PathNode | undefined = own.find((p) => p.id === this.chosen);
    const describe = (p: PathNode, i: number) =>
      `Path ${i + 1}: ${p.needs.map((n) => all.item(n)).join(' + ') || 'no requirements'}`;
    const has = (type: ItemRef['type'], id: string) => path?.needs.some((n) => n.type === type && n.id === id) ?? false;

    return [
      this.picker(
        'Account',
        accounts.map((a): [string, string] => [a.id, a.name]),
        this.account,
        (id) => {
          this.account = id;
          this.show('path');
        },
      ),
      this.picker(
        'Recovery path',
        [['', 'New path'], ...own.map((p, i): [string, string] => [p.id, describe(p, i)])],
        path?.id ?? '',
        (id) => this.show('path', id),
      ),
      this.form(
        [
          h('p', { class: 'hint' }, 'A path needs all of its ticked items together. Another path is another way in.'),
          path && hiddenNeeds(path).length > 0
            ? h(
                'p',
                { class: 'warning' },
                h('strong', {}, 'This path also needs: '),
                hiddenNeeds(path).map((n) => all.item(n)).join(', '),
                '. This form cannot show that need, so it cannot save this path. Delete it and add a new one.',
              )
            : null,
          h(
            'div',
            { class: 'needs-picker' },
            this.choices('Factors it needs', 'Factor', graph.factors, has),
            this.choices(
              'Accounts it needs',
              'Account',
              graph.accounts.filter((a) => a.id !== this.account),
              has,
            ),
          ),
        ],
        (q, data) =>
          savePath(q, this.host.graph(), {
            id: path?.id,
            account: this.account,
            needs: this.readNeeds(data),
          }),
        path && { type: 'path', id: path.id, label: `this path of ${all.account(this.account)}` },
      ),
    ];
  }
}
