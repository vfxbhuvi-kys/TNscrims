export function $<T extends HTMLElement = HTMLElement>(selector: string): T | null {
  return document.querySelector<T>(selector);
}

export function $$<T extends HTMLElement = HTMLElement>(selector: string): T[] {
  return [...document.querySelectorAll<T>(selector)];
}

export function esc(value: unknown = ''): string {
  return String(value ?? '').replace(/[&<>"']/g, (char) => {
    const map: Record<string, string> = {
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;'
    };
    return map[char] ?? char;
  });
}

export function note(message: string, type: '' | 'error' | 'ok' = ''): string {
  if (type === 'error') {
    return `<div class="notice error" role="alert">
      <span class="notice-error-icon" aria-hidden="true">!</span>
      <div class="notice-error-copy">
        <strong class="notice-error-title">We couldn't complete that</strong>
        <p class="notice-error-message">${esc(message)}</p>
      </div>
    </div>`;
  }
  return `<div class="notice ${esc(type)}">${esc(message)}</div>`;
}

export function setNotice(
  el: HTMLElement | null,
  message: string,
  type: '' | 'error' | 'ok' = ''
): void {
  if (el) {
    el.innerHTML = note(message, type);
  }
}

export function money(value: number | string | undefined): string {
  return '₹' + Number(value || 0).toLocaleString('en-IN');
}

export function dateFmt(value: string | Date | null | undefined): string {
  if (!value) return 'To be announced';
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return 'To be announced';
  try {
    return date.toLocaleString('en-IN', {
      dateStyle: 'medium',
      timeStyle: 'short'
    });
  } catch {
    return date.toISOString();
  }
}

export function showModal(title: string, html: string, wide = false): void {
  const modalTitle = $('#modalTitle');
  const modalBody = $('#modalBody');
  const modal = $('#modal');
  if (modalTitle) modalTitle.textContent = title;
  if (modalBody) modalBody.innerHTML = html;
  modal?.querySelector('.modalbox')?.classList.toggle('modalbox-wide', wide);
  if (modal) modal.classList.remove('hidden');
}

export function closeModal(): void {
  const modal = $('#modal');
  modal?.querySelector('.modalbox')?.classList.remove('modalbox-wide');
  if (modal) modal.classList.add('hidden');
}

export async function withButtonLoading<T>(
  button: HTMLButtonElement | null,
  loadingText: string,
  action: () => Promise<T>
): Promise<T> {
  if (!button) return action();
  const originalText = button.textContent ?? '';
  button.disabled = true;
  button.textContent = loadingText;
  try {
    return await action();
  } finally {
    button.disabled = false;
    button.textContent = originalText;
  }
}

export function getErrorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (typeof err === 'object' && err !== null && 'message' in err) {
    return String((err as { message: unknown }).message);
  }
  return 'An unexpected error occurred.';
}
