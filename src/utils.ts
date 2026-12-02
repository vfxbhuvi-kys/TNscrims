export function $<T extends HTMLElement = HTMLElement>(selector: string): T | null {
  return document.querySelector<T>(selector);
}

export type ToastKind = 'success' | 'error' | 'info';

let toastTimer: ReturnType<typeof setTimeout> | null = null;
let toastExitTimer: ReturnType<typeof setTimeout> | null = null;

export function showToast(message: string, kind: ToastKind = 'success'): void {
  const toast = $('#toast');
  const icon = $('#toastIcon');
  const title = $('#toastTitle');
  const content = $('#toastMessage');
  if (!(toast instanceof HTMLDivElement) || !icon || !title || !content) {
    console.error('The notification element is missing from the page.');
    return;
  }

  if (toastTimer) clearTimeout(toastTimer);
  if (toastExitTimer) clearTimeout(toastExitTimer);

  toast.hidden = false;
  toast.dataset.kind = kind;
  toast.setAttribute('aria-live', kind === 'error' ? 'assertive' : 'polite');
  icon.textContent = kind === 'success' ? '✓' : kind === 'error' ? '!' : 'i';
  title.textContent = kind === 'success' ? 'All set' : kind === 'error' ? 'Needs attention' : 'Heads up';
  content.textContent = message;
  toast.classList.remove('toast-visible', 'toast-exiting');
  void toast.offsetWidth;
  toast.classList.add('toast-visible');

  toastTimer = window.setTimeout(() => {
    toast.classList.remove('toast-visible');
    toast.classList.add('toast-exiting');
    toastExitTimer = window.setTimeout(() => {
      toast.hidden = true;
      toast.classList.remove('toast-exiting');
      toastTimer = null;
      toastExitTimer = null;
    }, 240);
  }, 3800);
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
  if (!el) return;
  el.innerHTML = note(message, type);
  showToast(message, type === 'error' ? 'error' : type === 'ok' ? 'success' : 'info');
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

export function showModal(
  title: string,
  html: string,
  wide = false,
  variant: 'auth' | null = null
): void {
  const modalTitle = $('#modalTitle');
  const modalBody = $('#modalBody');
  const modal = $('#modal');
  if (modalTitle) modalTitle.textContent = title;
  if (modalBody) modalBody.innerHTML = html;
  const modalBox = modal?.querySelector('.modalbox');
  modalBox?.classList.toggle('modalbox-wide', wide);
  modalBox?.classList.toggle('auth-modalbox', variant === 'auth');
  if (modal) modal.classList.remove('hidden');
}

export function closeModal(): void {
  const modal = $('#modal');
  modal?.querySelector('.modalbox')?.classList.remove('modalbox-wide', 'auth-modalbox');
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
