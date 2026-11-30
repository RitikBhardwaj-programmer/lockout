/** Element building. Graph data only ever becomes text nodes, never HTML. */

export type Child = Node | string | number | null | undefined | false | Child[];

type Props = Record<string, unknown>;

/**
 * `class` sets the class; `on...` adds a listener; `disabled`, `checked`,
 * `value`, `hidden`, `open` and `selected` set the property; anything else is an
 * attribute. undefined, null and false are left out.
 */
export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Props = {},
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue;
    if (key === 'class') element.className = String(value);
    else if (key.startsWith('on') && typeof value === 'function') {
      element.addEventListener(key.slice(2).toLowerCase(), value as EventListener);
    } else if (['disabled', 'checked', 'value', 'hidden', 'open', 'selected'].includes(key)) {
      (element as unknown as Props)[key] = value;
    } else element.setAttribute(key, value === true ? '' : String(value));
  }
  append(element, children);
  return element;
}

export function append(parent: Node, children: Child[]): void {
  for (const child of children) {
    if (child === null || child === undefined || child === false) continue;
    if (Array.isArray(child)) append(parent, child);
    else parent.appendChild(child instanceof Node ? child : document.createTextNode(String(child)));
  }
}

export function fill(parent: HTMLElement, ...children: Child[]): void {
  parent.replaceChildren();
  append(parent, children);
}

export const button = (label: Child, onClick: () => void, props: Props = {}): HTMLButtonElement =>
  h('button', { type: 'button', onClick, ...props }, label);

export interface ConfirmOptions {
  title: string;
  body: string;
  confirm: string;
  danger?: boolean;
}

/** A modal yes/no question. Escape means no. */
export function confirmDialog({ title, body, confirm, danger }: ConfirmOptions): Promise<boolean> {
  return new Promise((resolve) => {
    const dialog = h('dialog', { class: 'confirm', 'aria-labelledby': 'confirm-title' });
    const close = (answer: boolean) => {
      dialog.close();
      dialog.remove();
      resolve(answer);
    };
    fill(
      dialog,
      h('h2', { id: 'confirm-title' }, title),
      h('p', {}, body),
      h(
        'div',
        { class: 'actions' },
        button('Cancel', () => close(false)),
        button(confirm, () => close(true), { class: danger ? 'danger' : 'primary' }),
      ),
    );
    dialog.addEventListener('cancel', (event) => {
      event.preventDefault();
      close(false);
    });
    document.body.append(dialog);
    dialog.showModal();
  });
}
