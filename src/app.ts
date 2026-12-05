import { createClient, type SupabaseClient, type User } from '@supabase/supabase-js';
import { SUPABASE_PUBLISHABLE_KEY, SUPABASE_URL } from './supabase-config.js';
import type {
  Database,
  EventSlot,
  EventType,
  GameFilter,
  HostPublicProfile,
  PageName,
  Tournament,
  UserProfile
} from './types.js';
import {
  $,
  $$,
  closeModal,
  dateFmt,
  esc,
  getErrorMessage,
  money,
  note,
  setNotice,
  showModal,
  showToast,
  withButtonLoading
} from './utils.js';

let supabase: SupabaseClient<Database> | null = null;
let currentUser: User | null = null;
let userData: UserProfile | null = null;
let allTournaments: Tournament[] = [];
let publicHostProfiles: HostDirectoryProfile[] = [];
let hostDirectoryLoaded = false;
let hostDirectoryError: string | null = null;
let hostDirectoryRequestGeneration = 0;
let filter: GameFilter = 'All';
let eventFilter: 'all' | EventType = 'all';
let activePage: PageName = 'home';
let myBookingsRefreshTimer: ReturnType<typeof setTimeout> | null = null;
let myBookingsCountdownTimer: ReturnType<typeof setInterval> | null = null;
let navigationTransitionTimer: ReturnType<typeof setTimeout> | null = null;
let scrollRevealObserver: IntersectionObserver | null = null;
let sessionGeneration = 0;
let pageRenderGeneration = 0;
let tournamentLoadError: string | null = null;
let pendingSlotBooking: { tournament: Tournament; slotNumber: number } | null = null;
let hostDetailsRequestGeneration = 0;
let hostLinksEditorGeneration = 0;
let slotBookingModalGeneration = 0;
const roomReleaseNoticesShown = new Set<string>();

const PAYMENT_QR_BUCKET = 'payment-qr';
const PAYMENT_QR_MAX_BYTES = 5 * 1024 * 1024;
const PAYMENT_PROOF_BUCKET = 'payment-proofs';
const PAYMENT_PROOF_MAX_BYTES = 5 * 1024 * 1024;
const EVENT_MEDIA_BUCKET = 'event-media';
const EVENT_MEDIA_MAX_BYTES = 5 * 1024 * 1024;
const ROOM_CODE_RELEASE_WINDOW_MS = 10 * 60 * 1000;

const configured = Boolean(SUPABASE_URL && SUPABASE_PUBLISHABLE_KEY);

type ViewGuard = () => boolean;

function dismissModal(): void {
  if ($('#authForm')) pendingSlotBooking = null;
  hostDetailsRequestGeneration += 1;
  hostLinksEditorGeneration += 1;
  slotBookingModalGeneration += 1;
  closeModal();
}

function capturePageGuard(page: PageName = activePage): ViewGuard {
  const renderGeneration = pageRenderGeneration;
  const currentSessionGeneration = sessionGeneration;
  const userId = currentUser?.id || null;
  return () =>
    activePage === page &&
    pageRenderGeneration === renderGeneration &&
    sessionGeneration === currentSessionGeneration &&
    (currentUser?.id || null) === userId;
}

function beginPageRender(page: PageName): ViewGuard {
  pageRenderGeneration += 1;
  return capturePageGuard(page);
}

function getSupabaseErrorCode(err: unknown): string {
  return typeof err === 'object' && err !== null && 'code' in err ? String(err.code) : '';
}

function isSupabaseSchemaError(err: unknown): boolean {
  return ['PGRST202', 'PGRST204', 'PGRST205'].includes(getSupabaseErrorCode(err));
}

function appErrorMessage(err: unknown): string {
  const message = getErrorMessage(err);
  if (isSupabaseSchemaError(err)) {
    const code = getSupabaseErrorCode(err);
    return `Supabase reported a schema error${code ? ` (${code})` : ''}. Refresh this page; if it continues, confirm the latest migrations were applied to this project. Details: ${message}`;
  }
  if (/bucket not found/i.test(message)) {
    return 'Payment storage bucket is not configured in Supabase yet. Run the SQL migration supabase/migrations/20261205125000_booking_modal_payment_proof.sql in your Supabase SQL Editor.';
  }
  return message;
}

function validateChannelUrl(value: string, channel: 'YouTube' | 'Instagram'): string {
  const trimmed = value.trim();
  if (!trimmed) return '';

  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new Error(`Enter a valid ${channel} channel URL.`);
  }

  const allowedHosts =
    channel === 'YouTube'
      ? ['youtube.com', 'www.youtube.com', 'youtu.be']
      : ['instagram.com', 'www.instagram.com'];
  if (
    url.protocol !== 'https:' ||
    !allowedHosts.includes(url.hostname.toLowerCase()) ||
    url.pathname === '/'
  ) {
    throw new Error(`Enter a channel URL from ${channel}.`);
  }
  return url.toString();
}

async function adminCreationErrorMessage(err: unknown): Promise<string> {
  if (typeof err === 'object' && err !== null && 'context' in err && err.context instanceof Response) {
    try {
      const body: unknown = await err.context.clone().json();
      if (typeof body === 'object' && body !== null && 'error' in body && typeof body.error === 'string') {
        return body.error;
      }
    } catch (parseError) {
      console.error('Could not read the admin creation error response:', parseError);
    }
  }
  return appErrorMessage(err);
}

function getDisplayName(): string {
  const metadataName = currentUser?.user_metadata?.display_name;
  return (
    userData?.displayName ||
    (typeof metadataName === 'string' ? metadataName.trim() : '') ||
    currentUser?.email ||
    'Player'
  );
}

function getProfileInitial(name: string): string {
  return name.trim().charAt(0).toUpperCase() || '👤';
}

function setAccountMenuOpen(open: boolean): void {
  const menu = $('#accountMenu');
  const button = $('#authBtn');
  menu?.classList.toggle('hidden', !open);
  button?.setAttribute('aria-expanded', String(open));
}

async function signOut(): Promise<void> {
  if (!supabase) return;
  try {
    const { error } = await supabase.auth.signOut();
    if (error) throw error;
    showToast('You have been signed out.');
  } catch (err) {
    showToast(appErrorMessage(err), 'error');
  }
}

async function syncUserProfile(user: User, requestGeneration: number): Promise<void> {
  if (!supabase) return;
  const isCurrentRequest = () =>
    sessionGeneration === requestGeneration && currentUser?.id === user.id;
  try {
    const { data, error } = await supabase
      .from('profiles')
      .select('*')
      .eq('id', user.id)
      .maybeSingle();
    if (error) throw error;
    if (!isCurrentRequest()) return;
    userData = data
      ? {
        uid: data.id,
        email: data.email,
        displayName: data.display_name,
        role: data.role,
        hostName: data.host_name || '',
        hostLogoPath: data.host_logo_path,
        hostAbout: data.host_about
        }
      : null;
  } catch (err) {
    if (isCurrentRequest()) userData = null;
    console.error('Failed to load Supabase profile:', err);
  }
}

function renderAuth(): void {
  const authBtn = $('#authBtn');
  const profileInitial = $('#profileInitial');
  const profileMenuInitial = $('#profileMenuInitial');
  const profileName = $('#profileName');
  const profileEmail = $('#profileEmail');
  const profileRole = $('#profileRole');
  const accountMenu = $('#accountMenu');
  const userLabel = $('#userLabel');
  const adminNav = $('#adminNav');
  const profileAdmin = $('#profileAdmin');
  const profileOwner = $('#profileOwner');

  if (!configured) {
    if (authBtn) {
      authBtn.title = 'Setup required';
    }
    if (userLabel) {
      userLabel.textContent = 'Preview mode';
      userLabel.classList.remove('hidden');
    }
    if (adminNav) adminNav.classList.add('hidden');
    accountMenu?.classList.add('hidden');
    return;
  }

  const isLoggedIn = Boolean(currentUser);
  const displayName = getDisplayName();
  const initial = isLoggedIn ? getProfileInitial(displayName) : '👤';
  authBtn?.classList.toggle('is-authenticated', isLoggedIn);
  if (authBtn) {
    authBtn.title = isLoggedIn ? 'Open account menu' : 'Login or register';
    authBtn.setAttribute(
      'aria-label',
      isLoggedIn ? `Account menu for ${displayName}` : 'Login or register'
    );
  }
  if (profileInitial) {
    profileInitial.textContent = isLoggedIn ? initial : '';
    profileInitial.classList.toggle('hidden', !isLoggedIn);
  }
  if (profileMenuInitial) profileMenuInitial.textContent = initial;
  if (profileName) profileName.textContent = displayName;
  if (profileEmail) profileEmail.textContent = currentUser?.email || 'Sign in to manage your account';
  if (profileRole) {
    const role = userData?.role || 'player';
    profileRole.textContent = role.charAt(0).toUpperCase() + role.slice(1);
  }
  if (!isLoggedIn) setAccountMenuOpen(false);
  if (userLabel) {
    userLabel.textContent = isLoggedIn ? displayName : '';
    userLabel.classList.toggle('hidden', !isLoggedIn);
  }
  if (adminNav) {
    adminNav.classList.toggle('hidden', !(userData && ['admin', 'owner'].includes(userData.role)));
  }
  profileAdmin?.classList.toggle('hidden', !(userData && ['admin', 'owner'].includes(userData.role)));
  const ownerNav = $('#ownerNav');
  if (ownerNav) ownerNav.classList.toggle('hidden', userData?.role !== 'owner');
  profileOwner?.classList.toggle('hidden', userData?.role !== 'owner');
}

function openDisplayNameEditor(): void {
  if (!currentUser || !supabase) {
    openAuth('login');
    return;
  }

  const currentName = getDisplayName();
  showModal(
    'Edit player name',
    `
      <form id="displayNameForm">
        <div class="field">
          <label for="displayNameInput">Display name</label>
          <input id="displayNameInput" name="displayName" maxlength="40" value="${esc(currentName)}" required>
        </div>
        <div id="displayNameNotice"></div>
        <button type="submit" class="primary" style="width:100%;margin-top:14px">Save name</button>
      </form>
    `
  );

  const form = $<HTMLFormElement>('#displayNameForm');
  const input = $<HTMLInputElement>('#displayNameInput');
  input?.focus();
  input?.select();

  if (!form) return;
  form.onsubmit = async (event) => {
    event.preventDefault();
    const submitBtn = form.querySelector<HTMLButtonElement>('button[type="submit"]');
    const nextName = String(new FormData(form).get('displayName') || '').trim();
    if (!nextName || nextName.length > 40) {
      setNotice($('#displayNameNotice'), 'Enter a display name between 1 and 40 characters.', 'error');
      return;
    }

    await withButtonLoading(submitBtn, 'Saving...', async () => {
      try {
        if (!supabase || !currentUser) throw new Error('Please sign in first.');
        const { error: profileError } = await supabase
          .from('profiles')
          .update({
            display_name: nextName,
            updated_at: new Date().toISOString()
          })
          .eq('id', currentUser.id);
        if (profileError) throw profileError;

        const { error: authError } = await supabase.auth.updateUser({
          data: { display_name: nextName }
        });
        if (authError) console.warn('Could not sync auth display_name metadata:', authError);

        if (userData) userData.displayName = nextName;
        renderAuth();
        dismissModal();
        showToast('Display name updated.');
      } catch (err) {
        setNotice($('#displayNameNotice'), appErrorMessage(err), 'error');
      }
    });
  };
}

function openAuth(mode: 'login' | 'register' = 'login'): void {
  if (!configured) {
    showModal(
      'Supabase Setup Required',
      note('Set SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY for the target project, then run npm run build.')
    );
    return;
  }

  const isRegister = mode === 'register';
  showModal(
    isRegister ? 'Create player account' : 'Welcome back',
    `
      <div class="tabs">
        <button type="button" class="chip ${!isRegister ? 'active' : ''}" data-auth-mode="login">Login</button>
        <button type="button" class="chip ${isRegister ? 'active' : ''}" data-auth-mode="register">Register</button>
      </div>
      <form id="authForm">
        <div class="field">
          <label>Email</label>
          <input type="email" name="email" required autocomplete="email">
        </div>
        <div class="field" style="margin-top:12px">
          <label>Password</label>
          <input type="password" name="password" minlength="${isRegister ? 8 : 1}" required autocomplete="${
            isRegister ? 'new-password' : 'current-password'
          }">
        </div>
        ${
          isRegister
            ? `<div class="field" style="margin-top:12px">
                 <label>Player / squad name</label>
                 <input name="displayName" maxlength="40" required>
               </div>`
            : ''
        }
        <div id="authError"></div>
        <button type="submit" class="primary" style="width:100%;margin-top:16px">
          ${isRegister ? 'Create account' : 'Login'}
        </button>
      </form>
      ${
        !isRegister
          ? '<button type="button" class="secondary" id="forgotPasswordBtn" style="margin-top:12px">Forgot password?</button>'
          : ''
      }
      <p class="muted small">New accounts may need to confirm their email before signing in.</p>
    `,
    false,
    'auth'
  );

  $$<HTMLButtonElement>('[data-auth-mode]').forEach((btn) => {
    btn.onclick = () => openAuth(btn.dataset.authMode === 'register' ? 'register' : 'login');
  });

  const form = $<HTMLFormElement>('#authForm');
  if (!form) return;

  const forgotPasswordBtn = $('#forgotPasswordBtn');
  if (forgotPasswordBtn instanceof HTMLButtonElement) {
    forgotPasswordBtn.onclick = async () => {
      const emailInput = form.querySelector<HTMLInputElement>('input[name="email"]');
      if (!emailInput || !emailInput.reportValidity()) return;

      await withButtonLoading(forgotPasswordBtn, 'Sending...', async () => {
        try {
          const { error } = await supabase!.auth.resetPasswordForEmail(emailInput.value.trim(), {
            redirectTo: window.location.origin
          });
          if (error) throw error;
          setNotice(
            $('#authError'),
            'If an account exists for this email, a password reset link has been sent.',
            'ok'
          );
        } catch (err) {
          setNotice($('#authError'), appErrorMessage(err), 'error');
        }
      });
    };
  }

  form.onsubmit = async (e) => {
    e.preventDefault();
    if (!supabase) return;

    const submitBtn = form.querySelector<HTMLButtonElement>('button[type="submit"]');
    const formData = new FormData(form);
    const email = String(formData.get('email') || '').trim();
    const password = String(formData.get('password') || '');

    await withButtonLoading(submitBtn, isRegister ? 'Creating account...' : 'Logging in...', async () => {
      try {
        if (isRegister) {
          const displayName = String(formData.get('displayName') || '').trim();
          const { data, error } = await supabase!.auth.signUp({
            email,
            password,
            options: { data: { display_name: displayName } }
          });
          if (error) throw error;
          if (!data.session) {
            setNotice(
              $('#authError'),
              'If this is a new account, check your inbox for a confirmation link. If you have registered before, switch to Login or use Forgot password.',
              'ok'
            );
            return;
          }
          showToast('Your account is ready. Welcome to ScrimBook.');
        } else {
          const { error } = await supabase!.auth.signInWithPassword({ email, password });
          if (error) throw error;
          showToast('Welcome back to ScrimBook.');
        }
        closeModal();
      } catch (err) {
        setNotice($('#authError'), appErrorMessage(err), 'error');
      }
    });
  };
}

function openPasswordUpdate(): void {
  if (!supabase) return;

  showModal(
    'Set a new password',
    `
      <form id="passwordUpdateForm">
        <div class="field">
          <label>New password</label>
          <input type="password" name="password" minlength="8" required autocomplete="new-password">
        </div>
        <div id="passwordUpdateError"></div>
        <button type="submit" class="primary" style="width:100%;margin-top:16px">Update password</button>
      </form>
    `
  );

  const form = $<HTMLFormElement>('#passwordUpdateForm');
  if (!form) return;

  form.onsubmit = async (event) => {
    event.preventDefault();
    const submitBtn = form.querySelector<HTMLButtonElement>('button[type="submit"]');
    const password = String(new FormData(form).get('password') || '');

    await withButtonLoading(submitBtn, 'Updating...', async () => {
      try {
        const { error } = await supabase!.auth.updateUser({ password });
        if (error) throw error;
        setNotice($('#passwordUpdateError'), 'Password updated successfully.', 'ok');
      } catch (err) {
        setNotice($('#passwordUpdateError'), appErrorMessage(err), 'error');
      }
    });
  };
}

function mapTournament(row: Database['public']['Tables']['tournaments']['Row']): Tournament {
  return {
    id: row.id,
    title: row.title,
    eventType: row.event_type,
    game: row.game,
    mode: row.mode,
    map: row.map,
    entryFee: row.entry_fee,
    prizePool: row.prize_pool,
    maxTeams: row.max_teams,
    bookedTeams: row.booked_teams,
    playersPerTeam: row.players_per_team,
    startAt: row.start_at,
    rules: row.rules,
    hostId: row.host_id,
    hostName: row.host_name,
    hostLogoPath: row.host_logo_path,
    hostAbout: row.host_about,
    eventPosterPath: row.event_poster_path,
    invitedSlotsPosterPath: row.invited_slots_poster_path,
    rulesPosterPath: row.rules_poster_path,
    status: row.status,
    createdAt: row.created_at
  };
}

async function loadTournaments(): Promise<void> {
  if (!supabase) {
    tournamentLoadError = 'Supabase is not configured.';
    renderTournaments();
    return;
  }

  try {
    const now = new Date().toISOString();
    const { data, error } = await supabase
      .from('tournaments')
      .select('*')
      .in('status', ['open', 'full'])
      .gte('start_at', now)
      .order('start_at')
      .limit(100);
    if (error) throw error;
    allTournaments = data.map(mapTournament);
    tournamentLoadError = null;
    renderTournaments();
  } catch (err) {
    console.error(err);
    const message = appErrorMessage(err);
    const prefix = isSupabaseSchemaError(err) ? '' : 'Could not load tournaments: ';
    tournamentLoadError = prefix + message;
    renderTournaments();
  }
}

function photoUploadMarkup(options: {
  id?: string;
  name: string;
  accept?: string;
  required?: boolean;
  maxBytes?: number;
  placeholder?: string;
  alt?: string;
}): string {
  const {
    id,
    name,
    accept = 'image/png,image/jpeg,image/webp',
    required = false,
    maxBytes = EVENT_MEDIA_MAX_BYTES,
    placeholder = 'No file selected',
    alt = 'Selected image preview'
  } = options;
  return `
    <div class="photo-upload" data-photo-upload>
      <input
        ${id ? `id="${esc(id)}"` : ''}
        class="photo-upload-input"
        name="${esc(name)}"
        type="file"
        accept="${esc(accept)}"
        ${required ? 'required' : ''}
        data-max-bytes="${maxBytes}"
      >
      <div class="photo-upload-preview" aria-hidden="true">
        <div class="photo-upload-preview-inner">
          <div class="photo-upload-preview-frame">
            <img class="photo-upload-thumb" alt="${esc(alt)}">
          </div>
        </div>
      </div>
      <div class="photo-upload-bar">
        <button type="button" class="photo-upload-btn" data-photo-upload-trigger>
          <span class="photo-upload-btn-label">Choose</span>
          <span class="photo-upload-spinner" aria-hidden="true"></span>
        </button>
        <span class="photo-upload-filename" data-photo-upload-name data-placeholder="${esc(placeholder)}">${esc(placeholder)}</span>
      </div>
      <p class="photo-upload-error hidden" role="alert" data-photo-upload-error></p>
      <div class="photo-upload-progress" aria-hidden="true"><span class="photo-upload-progress-fill"></span></div>
    </div>
  `;
}

function wirePhotoUploaders(container: ParentNode | null): void {
  if (!container) return;
  const uploaders = container.querySelectorAll<HTMLElement>('[data-photo-upload]');
  const allowedTypes = new Set(['image/jpeg', 'image/png', 'image/webp']);
  const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;

  uploaders.forEach((root) => {
    if (root.dataset.photoUploadWired === 'true') return;
    root.dataset.photoUploadWired = 'true';

    const input = root.querySelector<HTMLInputElement>('.photo-upload-input');
    const trigger = root.querySelector<HTMLButtonElement>('[data-photo-upload-trigger]');
    const labelEl = root.querySelector<HTMLElement>('.photo-upload-btn-label');
    const nameEl = root.querySelector<HTMLElement>('[data-photo-upload-name]');
    const errorEl = root.querySelector<HTMLElement>('[data-photo-upload-error]');
    const thumb = root.querySelector<HTMLImageElement>('.photo-upload-thumb');
    const previewWrap = root.querySelector<HTMLElement>('.photo-upload-preview');
    const progressFill = root.querySelector<HTMLElement>('.photo-upload-progress-fill');
    if (!input || !trigger || !labelEl || !nameEl || !thumb) return;

    const placeholder = nameEl.dataset.placeholder || 'No file selected';
    const maxBytes = Number(input.dataset.maxBytes || EVENT_MEDIA_MAX_BYTES);
    let activeObjectUrl = '';
    let generation = 0;

    const revokeActiveUrl = (): void => {
      if (activeObjectUrl) {
        URL.revokeObjectURL(activeObjectUrl);
        activeObjectUrl = '';
      }
    };

    const setError = (message: string): void => {
      if (!errorEl) return;
      errorEl.textContent = message;
      errorEl.classList.toggle('hidden', !message);
    };

    const resetState = (clearInput = false): void => {
      generation += 1;
      revokeActiveUrl();
      if (clearInput) input.value = '';
      root.classList.remove('is-uploading', 'is-ready');
      labelEl.textContent = 'Choose';
      nameEl.textContent = placeholder;
      nameEl.classList.remove('has-file');
      thumb.removeAttribute('src');
      previewWrap?.setAttribute('aria-hidden', 'true');
      trigger.disabled = false;
    };

    const loadSelectedFile = async (file: File | undefined): Promise<void> => {
      setError('');
      if (!file) {
        resetState(false);
        return;
      }
      if (!allowedTypes.has(file.type)) {
        resetState(true);
        setError('Choose a PNG, JPG, or WebP image.');
        return;
      }
      if (!file.size || file.size > maxBytes) {
        resetState(true);
        setError('Each image must be 5 MB or smaller.');
        return;
      }

      const currentGeneration = ++generation;
      revokeActiveUrl();
      const nextUrl = URL.createObjectURL(file);
      activeObjectUrl = nextUrl;

      root.classList.remove('is-ready');
      root.classList.add('is-uploading');
      previewWrap?.setAttribute('aria-hidden', 'true');
      trigger.disabled = true;
      labelEl.textContent = 'Uploading…';
      nameEl.textContent = file.name;
      nameEl.classList.add('has-file');

      if (progressFill) {
        progressFill.style.transition = 'none';
        progressFill.style.width = '0%';
        void progressFill.offsetWidth;
        progressFill.style.transition = reducedMotion
          ? 'none'
          : 'width 420ms cubic-bezier(0.22, 1, 0.36, 1)';
        progressFill.style.width = '100%';
      }

      const imageLoad = new Promise<void>((resolve, reject) => {
        const loader = new Image();
        loader.onload = () => resolve();
        loader.onerror = () => reject(new Error('Could not preview the selected image.'));
        loader.src = nextUrl;
      });
      const minTransition = reducedMotion
        ? Promise.resolve()
        : new Promise<void>((resolve) => window.setTimeout(resolve, 440));

      try {
        await Promise.all([imageLoad, minTransition]);
        if (currentGeneration !== generation || !root.isConnected) return;
        thumb.src = nextUrl;
        root.classList.remove('is-uploading');
        root.classList.add('is-ready');
        previewWrap?.setAttribute('aria-hidden', 'false');
        labelEl.textContent = 'Replace';
        trigger.disabled = false;
      } catch (err) {
        if (currentGeneration !== generation || !root.isConnected) return;
        resetState(true);
        setError(appErrorMessage(err));
      }
    };

    trigger.addEventListener('click', () => {
      if (!trigger.disabled) input.click();
    });

    input.addEventListener('change', () => {
      void loadSelectedFile(input.files?.[0]);
    });

    root.addEventListener('dragover', (event) => {
      event.preventDefault();
      if (!trigger.disabled) root.classList.add('is-dragover');
    });

    root.addEventListener('dragleave', (event) => {
      if (!root.contains(event.relatedTarget as Node | null)) {
        root.classList.remove('is-dragover');
      }
    });

    root.addEventListener('drop', (event) => {
      event.preventDefault();
      root.classList.remove('is-dragover');
      if (trigger.disabled) return;
      const droppedFile = event.dataTransfer?.files?.[0];
      if (!droppedFile) return;
      try {
        const transfer = new DataTransfer();
        transfer.items.add(droppedFile);
        input.files = transfer.files;
      } catch {
        setError('Use Choose to select an image file.');
        return;
      }
      if (input.files?.[0]) {
        void loadSelectedFile(input.files[0]);
      }
    });

    input.form?.addEventListener('reset', () => {
      window.setTimeout(() => {
        setError('');
        resetState(false);
      }, 0);
    });
  });
}

function eventMediaExtension(file: File): string {
  const extensions: Record<string, string> = {
    'image/jpeg': 'jpg',
    'image/png': 'png',
    'image/webp': 'webp'
  };
  const extension = extensions[file.type];
  if (!extension) throw new Error('Choose a PNG, JPG, or WebP image.');
  if (!file.size || file.size > EVENT_MEDIA_MAX_BYTES) {
    throw new Error('Each image must be 5 MB or smaller.');
  }
  return extension;
}

function paymentProofExtension(file: File): string {
  const extensions: Record<string, string> = {
    'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp'
  };
  const extension = extensions[file.type];
  if (!extension) throw new Error('Choose a PNG, JPG, or WebP payment proof image.');
  if (!file.size || file.size > PAYMENT_PROOF_MAX_BYTES) throw new Error('The payment proof image must be 5 MB or smaller.');
  return extension;
}

function paymentQrExtension(file: File): string {
  const extensions: Record<string, string> = {
    'image/jpeg': 'jpg',
    'image/png': 'png',
    'image/webp': 'webp'
  };
  const extension = extensions[file.type];
  if (!extension) throw new Error('Choose a PNG, JPG, or WebP payment QR image.');
  if (!file.size || file.size > PAYMENT_QR_MAX_BYTES) {
    throw new Error('The payment QR image must be 5 MB or smaller.');
  }
  return extension;
}

function scheduleMyBookingsRefresh(delayMs: number): void {
  if (myBookingsRefreshTimer) clearTimeout(myBookingsRefreshTimer);
  myBookingsRefreshTimer = window.setTimeout(() => {
    myBookingsRefreshTimer = null;
    if (activePage === 'mybookings') void renderMyBookings();
  }, Math.max(1000, Math.min(delayMs, 2147483647)));
}

function publicMediaUrl(path: string): string {
  if (!supabase || !path) return '';
  return supabase.storage.from(EVENT_MEDIA_BUCKET).getPublicUrl(path).data.publicUrl;
}

function hostLogoMarkup(path: string, hostName: string, className = 'host-logo'): string {
  const url = publicMediaUrl(path);
  return url
    ? `<img class="${className}" src="${esc(url)}" alt="${esc(hostName)} logo">`
    : `<span class="host-logo-placeholder ${esc(className)}" aria-hidden="true">${esc(
        getProfileInitial(hostName)
      )}</span>`;
}

interface MotionPosterItem {
  url: string;
  label: string;
  shortLabel: string;
}

function tournamentPostersList(tournament: Tournament): MotionPosterItem[] {
  const entries: Array<[string, string, string]> = [
    [tournament.eventPosterPath, 'Tournament Poster', 'Tournament'],
    [tournament.invitedSlotsPosterPath, 'Invited Slots Poster', 'Invited Slots'],
    [tournament.rulesPosterPath, 'Rules & Regulations', 'Rules']
  ];
  return entries
    .map(([path, label, shortLabel]) => ({ url: publicMediaUrl(path), label, shortLabel }))
    .filter((item): item is MotionPosterItem => Boolean(item.url));
}

function motionPosterMarkup(
  posters: MotionPosterItem[],
  options: { compact?: boolean } = {}
): string {
  if (!posters.length) return '';
  const { compact = false } = options;
  const total = posters.length;

  return `
    <div
      class="motion-poster-stage ${compact ? 'is-compact' : 'is-modal'} ${total === 1 ? 'is-single' : ''}"
      data-motion-posters
      tabindex="0"
      aria-roledescription="carousel"
      aria-label="Event motion posters"
    >
      <div class="motion-poster-head">
        <span class="motion-poster-kicker">MOTION POSTERS</span>
        <span class="motion-poster-active-title" data-mp-active-title>${esc(posters[0].label)}</span>
        <span class="motion-poster-counter" data-mp-counter>1 / ${total}</span>
      </div>
      <div class="motion-poster-track">
        ${posters
          .map(
            (poster, index) => `
              <div
                class="motion-poster-slide ${index === 0 ? 'is-active' : index === 1 ? 'is-next' : index === total - 1 ? 'is-prev' : 'is-hidden'}"
                data-mp-slide="${index}"
                data-mp-label="${esc(poster.label)}"
              >
                <button
                  type="button"
                  class="motion-poster-card-btn"
                  data-mp-open="${index}"
                  aria-label="${esc(poster.label)}"
                >
                  <img src="${esc(poster.url)}" alt="${esc(poster.label)}" loading="lazy">
                  <span class="motion-poster-pill">${esc(poster.shortLabel)}</span>
                </button>
              </div>
            `
          )
          .join('')}
      </div>
      ${
        total > 1
          ? `<div class="motion-poster-controls">
              <button type="button" class="motion-poster-arrow" data-mp-prev aria-label="Previous poster">‹</button>
              <div class="motion-poster-tabs" role="tablist" aria-label="Choose poster">
                ${posters
                  .map(
                    (poster, index) => `
                      <button
                        type="button"
                        role="tab"
                        aria-selected="${index === 0 ? 'true' : 'false'}"
                        class="motion-poster-tab ${index === 0 ? 'active' : ''}"
                        data-mp-goto="${index}"
                      >${esc(poster.shortLabel)}</button>
                    `
                  )
                  .join('')}
              </div>
              <button type="button" class="motion-poster-arrow" data-mp-next aria-label="Next poster">›</button>
            </div>`
          : ''
      }
    </div>
  `;
}

function openPosterLightbox(url: string, label: string): void {
  const existing = $('#posterLightbox');
  existing?.remove();

  const overlay = document.createElement('div');
  overlay.id = 'posterLightbox';
  overlay.className = 'poster-lightbox';
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');
  overlay.setAttribute('aria-label', label);
  overlay.innerHTML = `
    <div class="poster-lightbox-dialog">
      <div class="poster-lightbox-head">
        <strong>${esc(label)}</strong>
        <button type="button" class="close poster-lightbox-close" aria-label="Close poster preview">×</button>
      </div>
      <img class="poster-lightbox-img" src="${esc(url)}" alt="${esc(label)}">
    </div>
  `;

  const close = (): void => {
    document.removeEventListener('keydown', onKeyDown);
    overlay.remove();
  };
  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key === 'Escape') close();
  };

  overlay.addEventListener('click', (event) => {
    if (event.target === overlay || (event.target as HTMLElement | null)?.closest('.poster-lightbox-close')) {
      close();
    }
  });
  document.addEventListener('keydown', onKeyDown);
  document.body.appendChild(overlay);
  overlay.querySelector<HTMLButtonElement>('.poster-lightbox-close')?.focus();
}

function wireMotionPosters(container: ParentNode | null): void {
  if (!container) return;
  const stages = container.querySelectorAll<HTMLElement>('[data-motion-posters]');
  const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;

  stages.forEach((stage) => {
    if (stage.dataset.motionPostersWired === 'true') return;
    stage.dataset.motionPostersWired = 'true';

    const slides = Array.from(stage.querySelectorAll<HTMLElement>('[data-mp-slide]'));
    const tabs = Array.from(stage.querySelectorAll<HTMLButtonElement>('[data-mp-goto]'));
    const titleEl = stage.querySelector<HTMLElement>('[data-mp-active-title]');
    const counterEl = stage.querySelector<HTMLElement>('[data-mp-counter]');
    const total = slides.length;
    if (!total) return;

    let activeIndex = 0;
    let paused = false;
    let autoTimer: number | null = null;
    let touchStartX: number | null = null;

    const applyIndex = (nextIndex: number): void => {
      activeIndex = ((nextIndex % total) + total) % total;
      const prevIndex = (activeIndex - 1 + total) % total;
      const nextPosIndex = (activeIndex + 1) % total;

      slides.forEach((slide, idx) => {
        slide.classList.remove('is-active', 'is-prev', 'is-next', 'is-hidden');
        if (idx === activeIndex) {
          slide.classList.add('is-active');
        } else if (total === 2) {
          slide.classList.add('is-next');
        } else if (idx === prevIndex) {
          slide.classList.add('is-prev');
        } else if (idx === nextPosIndex) {
          slide.classList.add('is-next');
        } else {
          slide.classList.add('is-hidden');
        }
      });

      tabs.forEach((tab, idx) => {
        const selected = idx === activeIndex;
        tab.classList.toggle('active', selected);
        tab.setAttribute('aria-selected', String(selected));
      });

      const activeSlide = slides[activeIndex];
      if (titleEl && activeSlide) titleEl.textContent = activeSlide.dataset.mpLabel || '';
      if (counterEl) counterEl.textContent = `${activeIndex + 1} / ${total}`;
    };

    const stopAuto = (): void => {
      if (autoTimer !== null) {
        window.clearInterval(autoTimer);
        autoTimer = null;
      }
    };

    const startAuto = (): void => {
      stopAuto();
      if (reducedMotion || total <= 1) return;
      autoTimer = window.setInterval(() => {
        if (!stage.isConnected) {
          stopAuto();
          return;
        }
        if (!paused && !document.hidden) applyIndex(activeIndex + 1);
      }, 3400);
    };

    slides.forEach((slide, idx) => {
      const btn = slide.querySelector<HTMLButtonElement>('[data-mp-open]');
      btn?.addEventListener('click', () => {
        if (idx !== activeIndex) {
          applyIndex(idx);
          startAuto();
          return;
        }
        const img = slide.querySelector<HTMLImageElement>('img');
        if (img?.src) openPosterLightbox(img.src, slide.dataset.mpLabel || 'Event poster');
      });
    });

    stage.querySelector<HTMLButtonElement>('[data-mp-prev]')?.addEventListener('click', () => {
      applyIndex(activeIndex - 1);
      startAuto();
    });
    stage.querySelector<HTMLButtonElement>('[data-mp-next]')?.addEventListener('click', () => {
      applyIndex(activeIndex + 1);
      startAuto();
    });
    tabs.forEach((tab) => {
      tab.addEventListener('click', () => {
        const target = Number(tab.dataset.mpGoto);
        if (Number.isInteger(target)) {
          applyIndex(target);
          startAuto();
        }
      });
    });

    stage.addEventListener('keydown', (event) => {
      if (total <= 1) return;
      if (event.key === 'ArrowLeft') {
        event.preventDefault();
        applyIndex(activeIndex - 1);
        startAuto();
      } else if (event.key === 'ArrowRight') {
        event.preventDefault();
        applyIndex(activeIndex + 1);
        startAuto();
      }
    });

    stage.addEventListener('mouseenter', () => {
      paused = true;
    });
    stage.addEventListener('mouseleave', () => {
      paused = false;
    });
    stage.addEventListener('focusin', () => {
      paused = true;
    });
    stage.addEventListener('focusout', () => {
      paused = false;
    });
    stage.addEventListener(
      'touchstart',
      (event) => {
        touchStartX = event.changedTouches[0]?.clientX ?? null;
      },
      { passive: true }
    );
    stage.addEventListener(
      'touchend',
      (event) => {
        if (touchStartX === null || total <= 1) return;
        const deltaX = (event.changedTouches[0]?.clientX ?? touchStartX) - touchStartX;
        touchStartX = null;
        if (Math.abs(deltaX) > 36) {
          applyIndex(activeIndex + (deltaX < 0 ? 1 : -1));
          startAuto();
        }
      },
      { passive: true }
    );

    applyIndex(0);
    startAuto();
  });
}

function applicationChannelLink(url: string, label: string): string {
  return url
      ? `<br><a class="application-channel-link" href="${esc(url)}" target="_blank" rel="noopener noreferrer">${esc(label)} ↗</a>`
      : '';
}

function publicChannelLinkMarkup(url: string, channel: 'YouTube' | 'Instagram'): string {
  if (!url) return '';
  const validUrl = validateChannelUrl(url, channel);
  return `<a class="host-social-link" href="${esc(validUrl)}" target="_blank" rel="noopener noreferrer">${channel} <span aria-hidden="true">↗</span></a>`;
}

function applicationWhatsAppLink(phone: string): string {
  const digits = phone.replace(/\D/g, '');
  const whatsappNumber = digits.length === 10 ? `91${digits}` : digits;
  const contact = esc(phone);
  return whatsappNumber.length >= 8 && whatsappNumber.length <= 15
      ? `<a class="application-contact-link" href="https://wa.me/${whatsappNumber}" target="_blank" rel="noopener noreferrer">WhatsApp: ${contact}</a>`
      : `WhatsApp: ${contact}`;
}

interface HostDirectoryEntry {
  hostId: string;
  hostName: string;
  hostLogoPath: string;
  hostAbout: string;
  artworkUrl: string;
  eventCount: number;
  primaryGame?: Tournament['game'];
}

interface HostDirectoryProfile {
  hostId: string;
  hostName: string;
  hostLogoPath: string;
  hostAbout: string;
}

async function loadPublicHostDirectory(): Promise<void> {
  const requestGeneration = ++hostDirectoryRequestGeneration;
  const client = supabase;
  if (!client) {
    publicHostProfiles = [];
    hostDirectoryError = 'Supabase is not configured.';
    hostDirectoryLoaded = true;
    renderHostDirectory();
    return;
  }

  try {
    const { data, error } = await client
      .from('host_public_profiles')
      .select('host_id,host_name,host_logo_path,host_about')
      .order('host_name')
      .limit(100);
    if (error) throw error;
    if (requestGeneration !== hostDirectoryRequestGeneration) return;
    publicHostProfiles = data.map((profile) => ({
      hostId: profile.host_id,
      hostName: profile.host_name || 'Community host',
      hostLogoPath: profile.host_logo_path,
      hostAbout: profile.host_about
    }));
    hostDirectoryError = null;
  } catch (err) {
    if (requestGeneration !== hostDirectoryRequestGeneration) return;
    publicHostProfiles = [];
    hostDirectoryError = appErrorMessage(err);
    console.error('Failed to load public host directory:', err);
  }

  if (requestGeneration !== hostDirectoryRequestGeneration) return;
  hostDirectoryLoaded = true;
  renderHostDirectory();
}

function renderHostDirectory(): void {
  const hostGrid = $('#hostGrid');
  if (!hostGrid) return;

  const hosts = new Map<string, HostDirectoryEntry>(
    publicHostProfiles.map((profile) => [
      profile.hostId,
      {
        ...profile,
        artworkUrl: publicMediaUrl(profile.hostLogoPath) || './images/scrims-logo.jpeg',
        eventCount: 0
      }
    ])
  );
  allTournaments.forEach((tournament) => {
    const existing = hosts.get(tournament.hostId);
    const posterUrl = publicMediaUrl(tournament.eventPosterPath);
    if (!existing) {
      const fallbackArt =
        tournament.game === 'Free Fire'
          ? './images/free-fire-game.png'
          : './images/pubg-mobile-game.png';
      hosts.set(tournament.hostId, {
        hostId: tournament.hostId,
        hostName: tournament.hostName,
        hostLogoPath: tournament.hostLogoPath,
        hostAbout: tournament.hostAbout,
        artworkUrl: posterUrl || publicMediaUrl(tournament.hostLogoPath) || fallbackArt,
        eventCount: 1,
        primaryGame: tournament.game
      });
      return;
    }

    if (posterUrl && existing.eventCount === 0) existing.artworkUrl = posterUrl;
    if (!existing.primaryGame) existing.primaryGame = tournament.game;
    existing.eventCount += 1;
    if (!existing.hostLogoPath && tournament.hostLogoPath) {
      existing.hostLogoPath = tournament.hostLogoPath;
    }
    if (!existing.hostAbout && tournament.hostAbout) existing.hostAbout = tournament.hostAbout;
  });

  const sortedHosts = Array.from(hosts.values()).sort((a, b) =>
    a.hostName.localeCompare(b.hostName)
  );
  if (!sortedHosts.length) {
    hostGrid.innerHTML = !hostDirectoryLoaded
      ? '<div class="empty">Loading community hosts…</div>'
      : hostDirectoryError
        ? '<div class="empty">Community hosts are temporarily unavailable.</div>'
        : '<div class="empty">No community hosts yet.</div>';
    return;
  }

  hostGrid.innerHTML = sortedHosts
    .map((host) => {
      const displayName = host.hostName || 'Community host';
      const gameClass = host.primaryGame
        ? host.primaryGame === 'Free Fire'
          ? 'is-freefire'
          : 'is-pubg'
        : '';
      const eventLabel = host.eventCount
        ? `${host.eventCount} upcoming ${host.eventCount === 1 ? 'event' : 'events'}`
        : 'No upcoming events';
      return `
        <button
          type="button"
          class="host-card ${gameClass}"
          data-host-id="${esc(host.hostId)}"
          aria-label="View profile for ${esc(displayName)}"
        >
          <span class="host-card-art" aria-hidden="true">
            <img src="${esc(host.artworkUrl)}" alt="" loading="lazy" decoding="async">
            <span class="host-card-scrim"></span>
          </span>
          <span class="host-card-meta">${esc(eventLabel)}</span>
          <span class="host-card-identity">
            ${hostLogoMarkup(host.hostLogoPath, displayName)}
            <span class="host-card-name">${esc(displayName)}</span>
          </span>
          <span class="host-card-cta">View profile <span class="host-card-arrow" aria-hidden="true">→</span></span>
        </button>
      `;
    })
    .join('');
}

function bindEventDateButtons(root: ParentNode): void {
  root.querySelectorAll<HTMLButtonElement>('[data-event-date-id]').forEach((button) => {
    button.onclick = () => {
      const tournamentId = button.dataset.eventDateId;
      if (tournamentId) void openEventDetails(tournamentId);
    };
  });
}

async function openHostDetails(hostId: string): Promise<void> {
  const hostEvents = allTournaments
    .filter((event) => event.hostId === hostId)
    .sort((a, b) => Date.parse(a.startAt) - Date.parse(b.startAt));
  const host = hostEvents[0];
  const publicProfile = publicHostProfiles.find((profile) => profile.hostId === hostId);
  if (!host && !publicProfile) return;
  const hostName = publicProfile?.hostName || host?.hostName || 'Community host';
  const hostLogoPath = publicProfile?.hostLogoPath || host?.hostLogoPath || '';
  const hostAbout = publicProfile?.hostAbout || host?.hostAbout || '';
  const requestGeneration = ++hostDetailsRequestGeneration;
  const requestSessionGeneration = sessionGeneration;
  const viewerId = currentUser?.id || null;
  const scrimCount = hostEvents.filter((event) => event.eventType === 'scrim').length;
  const tournamentCount = hostEvents.filter((event) => event.eventType === 'tournament').length;
  const client = supabase;

  showModal(hostName, '<div class="panel">Loading host profile…</div>', true);
  if (!client) {
    showModal('Host profile unavailable', note('Supabase is not configured.', 'error'), true);
    return;
  }

  try {
    let publicLinks: HostPublicProfile = {
      hostId,
      youtubeUrl: '',
      instagramUrl: ''
    };
    let ratingCount = 0;
    let averageRating = 0;
    let linksUnavailable = false;
    let ratingsUnavailable = false;
    let ratingStatusUnavailable = false;
    const profileLoadErrors: string[] = [];

    const [linksResult, ratingResult] = await Promise.all([
      client
        .from('host_public_profiles')
        .select('host_id,youtube_url,instagram_url')
        .eq('host_id', hostId)
        .maybeSingle(),
      client
        .from('host_rating_summaries')
        .select('host_id,average_rating,rating_count')
        .eq('host_id', hostId)
        .maybeSingle()
    ]);
    if (linksResult.error) {
      linksUnavailable = true;
      profileLoadErrors.push(appErrorMessage(linksResult.error));
      console.error('Failed to load public host links:', linksResult.error);
    } else if (linksResult.data) {
      publicLinks = {
        hostId: linksResult.data.host_id,
        youtubeUrl: linksResult.data.youtube_url,
        instagramUrl: linksResult.data.instagram_url
      };
    }

    if (ratingResult.error) {
      ratingsUnavailable = true;
      ratingStatusUnavailable = true;
      profileLoadErrors.push(appErrorMessage(ratingResult.error));
      console.error('Failed to load host rating summary:', ratingResult.error);
    } else if (ratingResult.data) {
      ratingCount = ratingResult.data.rating_count;
      averageRating = ratingResult.data.average_rating;
    }

    let ratingStatus: { has_rated: boolean; can_rate: boolean } | null = null;
    if (viewerId && viewerId !== hostId) {
      const { data, error } = await client.rpc('get_host_rating_status', { p_host_id: hostId });
      if (error) {
        ratingStatusUnavailable = true;
        profileLoadErrors.push(appErrorMessage(error));
        console.error('Failed to load host rating eligibility:', error);
      } else {
        ratingStatus = data[0] || null;
        ratingStatusUnavailable = !ratingStatus;
      }
    }

    if (
      requestGeneration !== hostDetailsRequestGeneration ||
      requestSessionGeneration !== sessionGeneration ||
      $('#modal')?.classList.contains('hidden')
    ) {
      return;
    }

    const ratingStars = ratingsUnavailable
      ? '<span class="host-rating-empty">Rating details unavailable</span>'
      : ratingCount
        ? `<div class="host-rating-stars" role="img" aria-label="${averageRating.toFixed(1)} out of 5 from ${ratingCount} verified bookings">
          ${Array.from({ length: 5 }, (_, index) =>
            `<span class="${index < Math.round(averageRating) ? 'is-filled' : ''}">★</span>`
          ).join('')}
        </div>`
        : '<span class="host-rating-empty">No ratings yet</span>';
    const socialLinks = [
      publicChannelLinkMarkup(publicLinks.youtubeUrl, 'YouTube'),
      publicChannelLinkMarkup(publicLinks.instagramUrl, 'Instagram')
    ].filter(Boolean);
    let ratingAction = '';
    if (!viewerId) {
      ratingAction =
        '<p class="muted small">Sign in after a booking for a past event to rate this host.</p>';
    } else if (viewerId !== hostId) {
      if (ratingStatusUnavailable) {
        ratingAction = '<p class="muted small">Rating eligibility is currently unavailable.</p>';
      } else if (ratingStatus?.has_rated) {
        ratingAction = '<p class="muted small">You have rated this host.</p>';
      } else if (ratingStatus?.can_rate) {
        ratingAction = `<form id="hostRatingForm" class="host-rating-form">
          <fieldset class="host-rating-fieldset">
            <legend>Rate your experience</legend>
            <div class="host-rating-options">
              ${[1, 2, 3, 4, 5]
                .map(
                  (rating) => `
                    <label class="host-rating-choice">
                      <input type="radio" name="rating" value="${rating}" aria-label="${rating} ${rating === 1 ? 'star' : 'stars'}" required>
                      <span aria-hidden="true">★</span>
                    </label>
                  `
                )
                .join('')}
            </div>
          </fieldset>
          <div id="hostRatingError"></div>
          <button type="submit" class="secondary">Submit rating</button>
        </form>`;
      } else {
        ratingAction =
          '<p class="muted small">A booking for a past, non-cancelled event is required to rate this host.</p>';
      }
    }

    showModal(
      hostName,
      `
        <section class="host-profile-panel">
          <div class="host-detail-head">
            ${hostLogoMarkup(hostLogoPath, hostName, 'host-logo host-profile-avatar')}
            <div class="host-profile-identity">
              <span class="host-profile-badge">Community host</span>
              <strong>${esc(hostName)}</strong>
              <div class="muted small">${hostEvents.length} upcoming ${hostEvents.length === 1 ? 'event' : 'events'}</div>
            </div>
          </div>
          <p>${esc(hostAbout || 'This host has not added an organization description yet.')}</p>
          <div class="host-profile-meta">
            <div class="host-profile-rating">
              <span class="eyebrow">Player rating</span>
              <div class="host-rating-display">
                ${ratingStars}
                ${ratingCount && !ratingsUnavailable ? `<strong>${averageRating.toFixed(1)}</strong>` : ''}
              </div>
              <small class="muted">${
                ratingsUnavailable
                  ? 'Unable to load current ratings.'
                  : `${ratingCount} verified ${ratingCount === 1 ? 'booking' : 'bookings'}`
              }</small>
              ${ratingAction}
            </div>
            <div class="host-profile-socials">
              <span class="eyebrow">Follow host</span>
              <div class="host-social-links">
                ${
                  socialLinks.length
                    ? socialLinks.join('')
                    : `<span class="muted small">${
                        linksUnavailable ? 'Public links are currently unavailable.' : 'No public links added yet.'
                      }</span>`
                }
              </div>
            </div>
          </div>
        </section>
        ${profileLoadErrors.length ? note(profileLoadErrors.join(' '), 'error') : ''}
        <div class="host-event-summary" role="group" aria-label="Upcoming event types">
          <span><strong>${scrimCount}</strong><small>${scrimCount === 1 ? 'Scrim' : 'Scrims'}</small></span>
          <span><strong>${tournamentCount}</strong><small>${tournamentCount === 1 ? 'Tournament' : 'Tournaments'}</small></span>
        </div>
        <h3 class="host-events-title">Upcoming scrims and tournaments</h3>
        <div class="host-event-list">
          ${hostEvents
            .map((event) => {
              const eventType = event.eventType === 'scrim' ? 'Scrim' : 'Tournament';
              const slotSummary = `${event.bookedTeams} / ${event.maxTeams} slots booked`;
              return `
                <article class="host-event-card">
                  <div class="host-event-top">
                    <span class="host-event-type">${eventType} · ${esc(event.game)}</span>
                    <span class="status ${event.status === 'full' ? 'full' : ''}">${esc(event.status)}</span>
                  </div>
                  <h4>${esc(event.title)}</h4>
                  <div class="host-event-meta">
                    <span>${esc(dateFmt(event.startAt))}</span>
                    <span>${esc(event.mode || 'Squad')} · ${esc(event.map || 'TBA')}</span>
                    <span>${slotSummary}</span>
                  </div>
                  <div class="host-event-footer">
                    <strong>${event.entryFee === 0 ? 'Free entry' : `${money(event.entryFee)} entry`}</strong>
                    <button
                      type="button"
                      class="primary"
                      data-event-date-id="${esc(event.id)}"
                      aria-label="View slots for ${esc(event.title)}"
                    >View slots</button>
                  </div>
                </article>
              `;
            })
            .join('')}
        </div>
      `,
      true
    );

    const modalBody = $('#modalBody');
    if (modalBody) bindEventDateButtons(modalBody);
    const ratingForm = $<HTMLFormElement>('#hostRatingForm');
    ratingForm?.querySelectorAll<HTMLInputElement>('input[name="rating"]').forEach((input) => {
      input.addEventListener('change', () => {
        const selectedRating = Number(input.value);
        ratingForm.querySelectorAll('.host-rating-choice').forEach((choice, index) => {
          choice.classList.toggle('is-selected', index < selectedRating);
        });
      });
    });
    ratingForm?.addEventListener('submit', async (event) => {
      event.preventDefault();
      const submitButton = ratingForm.querySelector<HTMLButtonElement>('button[type="submit"]');
      const rating = Number(new FormData(ratingForm).get('rating'));
      await withButtonLoading(submitButton, 'Submitting...', async () => {
        try {
          const { error } = await client.rpc('submit_host_rating', {
            p_host_id: hostId,
            p_rating: rating
          });
          if (error) throw error;
          showToast('Thanks for rating this host.');
          void openHostDetails(hostId);
        } catch (err) {
          setNotice($('#hostRatingError'), appErrorMessage(err), 'error');
        }
      });
    });
  } catch (err) {
    if (
      requestGeneration === hostDetailsRequestGeneration &&
      !$('#modal')?.classList.contains('hidden')
    ) {
      showModal('Host profile unavailable', note(appErrorMessage(err), 'error'), true);
    }
  }
}

async function openHostPublicLinksEditor(): Promise<void> {
  const account = currentUser;
  const client = supabase;
  if (!account || !client) return;

  const requestGeneration = ++hostLinksEditorGeneration;
  showModal('Public social links', '<div class="panel">Loading public profile…</div>');
  try {
    const { data, error } = await client
      .from('host_public_profiles')
      .select('host_id,youtube_url,instagram_url')
      .eq('host_id', account.id)
      .maybeSingle();
    if (error) throw error;
    if (
      requestGeneration !== hostLinksEditorGeneration ||
      currentUser?.id !== account.id ||
      $('#modal')?.classList.contains('hidden')
    ) {
      return;
    }

    showModal(
      'Public social links',
      `
        <p class="muted">These optional links appear on your public host profile. Links submitted with your host application remain private.</p>
        <form id="hostPublicLinksForm">
          <div class="field">
            <label for="hostYoutubeUrl">YouTube channel URL</label>
            <input id="hostYoutubeUrl" name="youtubeUrl" type="url" maxlength="2048" placeholder="https://youtube.com/@yourchannel" value="${esc(data?.youtube_url || '')}">
          </div>
          <div class="field" style="margin-top:12px">
            <label for="hostInstagramUrl">Instagram channel URL</label>
            <input id="hostInstagramUrl" name="instagramUrl" type="url" maxlength="2048" placeholder="https://instagram.com/yourchannel" value="${esc(data?.instagram_url || '')}">
          </div>
          <div id="hostPublicLinksError"></div>
          <button type="submit" class="primary" style="width:100%;margin-top:16px">Save public links</button>
        </form>
      `
    );

    const form = $<HTMLFormElement>('#hostPublicLinksForm');
    form?.addEventListener('submit', async (event) => {
      event.preventDefault();
      const submitButton = form.querySelector<HTMLButtonElement>('button[type="submit"]');
      const values = new FormData(form);
      await withButtonLoading(submitButton, 'Saving...', async () => {
        try {
          const youtubeUrl = validateChannelUrl(String(values.get('youtubeUrl') || ''), 'YouTube');
          const instagramUrl = validateChannelUrl(
            String(values.get('instagramUrl') || ''),
            'Instagram'
          );
          const { error: saveError } = await client.from('host_public_profiles').upsert(
            {
              host_id: account.id,
              youtube_url: youtubeUrl,
              instagram_url: instagramUrl
            },
            { onConflict: 'host_id' }
          );
          if (saveError) throw saveError;
          showToast('Public host links updated.');
          closeModal();
        } catch (err) {
          setNotice($('#hostPublicLinksError'), appErrorMessage(err), 'error');
        }
      });
    });
  } catch (err) {
    if (
      requestGeneration === hostLinksEditorGeneration &&
      !$('#modal')?.classList.contains('hidden')
    ) {
      showModal('Public social links unavailable', note(appErrorMessage(err), 'error'));
    }
  }
}

function renderTournaments(): void {
  const list = allTournaments.filter(
    (t) =>
      (filter === 'All' || t.game === filter) &&
      (eventFilter === 'all' || t.eventType === eventFilter)
  );
  renderHostDirectory();
  const statEl = $('#statTournaments');
  if (statEl) {
    statEl.textContent = String(list.filter((t) => t.status === 'open').length);
  }

  const pubgCount = $('#pubgCount');
  const ffCount = $('#ffCount');
  const pubgOpen = allTournaments.filter(
    (t) => t.game === 'PUBG Mobile' && t.status === 'open'
  ).length;
  const ffOpen = allTournaments.filter(
    (t) => t.game === 'Free Fire' && t.status === 'open'
  ).length;
  if (pubgCount) pubgCount.textContent = `${pubgOpen} upcoming ${pubgOpen === 1 ? 'event' : 'events'}`;
  if (ffCount) ffCount.textContent = `${ffOpen} upcoming ${ffOpen === 1 ? 'event' : 'events'}`;

  const grid = $('#tournamentGrid');
  if (!grid) return;

  if (tournamentLoadError) {
    grid.innerHTML = note(tournamentLoadError, 'error');
    return;
  }

  if (!list.length) {
    grid.innerHTML = '<div class="empty">No upcoming events match these filters. Check back soon or host an event.</div>';
    return;
  }

  grid.innerHTML = list
    .map((t, index) => {
      const startDate = new Date(t.startAt);
      const schedule = Number.isNaN(startDate.getTime())
        ? { date: 'To be announced', day: 'To be announced', time: 'To be announced' }
        : {
            date: startDate.toLocaleDateString('en-IN', {
              day: 'numeric',
              month: 'short',
              year: 'numeric'
            }),
            day: startDate.toLocaleDateString('en-IN', { weekday: 'long' }),
            time: startDate.toLocaleTimeString('en-IN', {
              hour: 'numeric',
              minute: '2-digit'
            })
          };
      const isFull = t.status === 'full';
      const bookingLabel = isFull ? 'View Slots' : 'Book Slot';
      const bookingAction = isFull ? 'View slots for' : 'Book a slot for';
      const posters = tournamentPostersList(t);

      return `
        <article class="card tournament-card" style="--card-index:${index}">
          <div class="cardtop">
            <span class="game">${t.eventType === 'scrim' ? 'SCRIM' : 'TOURNAMENT'} · ${esc(t.game || 'ESPORTS').toUpperCase()}</span>
            <span class="status ${t.status === 'full' ? 'full' : ''}">${esc(t.status || 'open')}</span>
          </div>
          <div class="tournament-layout ${posters.length ? '' : 'tournament-layout--no-posters'}">
            <section class="event-overview">
              <h3>${esc(t.title)}</h3>
              <div class="event-meta-grid">
                <div><small>MODE</small><strong>${esc(t.mode || 'Squad')} · ${esc(t.map || 'TBA')}</strong></div>
                <div><small>ENTRY</small><strong>${t.entryFee === 0 ? 'Free' : money(t.entryFee)}</strong></div>
                <div><small>PRIZE POOL</small><strong>${money(t.prizePool)}</strong></div>
                <div><small>SLOTS</small><strong>${Number(t.bookedTeams || 0)} / ${Number(t.maxTeams || 0)} booked</strong></div>
              </div>
              <button
                type="button"
                class="primary event-book-slot"
                data-event-date-id="${esc(t.id)}"
                aria-label="${bookingAction} ${esc(t.title)}"
              >${bookingLabel}</button>
            </section>
            <div class="event-schedule" aria-label="Event schedule">
              <div><small>DATE</small><strong>${esc(schedule.date)}</strong></div>
              <div><small>DAY</small><strong>${esc(schedule.day)}</strong></div>
              <div><small>TIME</small><strong>${esc(schedule.time)}</strong></div>
            </div>
            ${posters.length ? motionPosterMarkup(posters, { compact: true }) : ''}
          </div>
          <details class="event-info">
            <summary>Info</summary>
            <p>${esc(t.rules || 'No additional event information provided.')}</p>
          </details>
        </article>
      `;
    })
    .join('');

  wireMotionPosters(grid);
}

async function openEventDetails(
  tournamentId: string,
  confirmationMessage = ''
): Promise<void> {
  const tournament = allTournaments.find((event) => event.id === tournamentId);
  if (!tournament) return;

  const eventLabel = tournament.eventType === 'scrim' ? 'Scrim' : 'Tournament';
  showModal(`${eventLabel} details`, '<p class="muted">Loading event slots…</p>', true);
  try {
    if (!supabase) throw new Error('Supabase is not configured.');
    const { data, error } = await supabase.rpc('get_event_slots', {
      p_tournament_id: tournament.id
    });
    if (error) throw error;

    const posters = tournamentPostersList(tournament);
    const slots = data || [];
    showModal(
      `${eventLabel}: ${tournament.title}`,
      `
        ${confirmationMessage ? note(confirmationMessage, 'ok') : ''}
        <div class="host-detail-head">
          ${hostLogoMarkup(tournament.hostLogoPath, tournament.hostName)}
          <div>
            <strong>${esc(tournament.hostName || 'Community host')}</strong>
            <div class="muted small">${esc(dateFmt(tournament.startAt))} · ${esc(tournament.game)}</div>
          </div>
        </div>
        <p>${esc(tournament.hostAbout || 'No host information has been provided.')}</p>
        ${posters.length ? motionPosterMarkup(posters) : ''}
        ${
          tournament.rules.trim()
            ? `<section class="event-rules"><h3>Rules and regulations</h3><div>${esc(tournament.rules).replace(/\n/g, '<br>')}</div></section>`
            : ''
        }
        <div class="rowitem">
          <strong>Available slots</strong>
          <span class="muted small">${tournament.bookedTeams} / ${tournament.maxTeams} booked</span>
        </div>
        <div class="slot-grid">
          ${slots
            .map((slot: EventSlot) =>
              slot.is_booked
                ? `<div class="slot-tile booked"><small>SLOT ${slot.slot_number} · BOOKED</small><strong>${esc(slot.booker_name || 'Player')}</strong><span>${esc(slot.team_name || 'Team')}</span></div>`
                : `<button type="button" class="slot-tile" data-book-slot="${slot.slot_number}"><small>SLOT ${slot.slot_number} · AVAILABLE</small><strong>Book this slot</strong></button>`
            )
            .join('')}
        </div>
      `,
      true
    );

    const modalBody = $('#modalBody');
    wireMotionPosters(modalBody);
    modalBody?.querySelectorAll<HTMLButtonElement>('[data-book-slot]').forEach((button) => {
      button.onclick = () => {
        const slotNumber = Number(button.dataset.bookSlot);
        if (Number.isInteger(slotNumber) && slotNumber > 0) {
          openTournamentSlotBooking(tournament, slotNumber);
        }
      };
    });
  } catch (err) {
    showModal(`${eventLabel}: ${tournament.title}`, note(appErrorMessage(err), 'error'), true);
  }
}

async function loadBookingPaymentDetails(
  tournamentId: string,
  requestGeneration: number
): Promise<void> {
  const container = $('#bookPaymentQrContainer');
  const client = supabase;
  if (!container || !client) return;

  const isCurrentRequest = () =>
    requestGeneration === slotBookingModalGeneration && !$('#modal')?.classList.contains('hidden');

  try {
    const { data: ops, error: opsError } = await client
      .from('tournament_operations')
      .select('payment_instructions,payment_qr_path')
      .eq('tournament_id', tournamentId)
      .maybeSingle();
    if (opsError) throw opsError;
    if (!isCurrentRequest()) return;

    if (!ops?.payment_qr_path) {
      container.innerHTML = note(
        'The payment QR is not available yet. Please contact the event admin before booking.',
        'error'
      );
      return;
    }
    const { data: signedUrl, error: signError } = await client.storage
      .from(PAYMENT_QR_BUCKET)
      .createSignedUrl(ops.payment_qr_path, 3600);
    if (signError) throw signError;
    if (!isCurrentRequest()) return;
    const instructions = ops?.payment_instructions?.trim() || '';

    container.innerHTML = `
      <div class="payment-qr booking-payment-qr"><img class="payment-qr-image" src="${esc(
        signedUrl.signedUrl
      )}" alt="Payment QR code for this event"></div>
      ${
        instructions
          ? `<p class="payment-instructions small">${esc(instructions)}</p>`
          : ''
      }
    `;
    const submitButton = $<HTMLButtonElement>('#bookForm button[type="submit"]');
    if (submitButton) submitButton.disabled = false;
  } catch (err) {
    if (isCurrentRequest()) {
      container.innerHTML = note(appErrorMessage(err), 'error');
    }
  }
}

function openTournamentSlotBooking(tournament: Tournament, slotNumber: number): void {
  if (!currentUser) {
    if (configured) pendingSlotBooking = { tournament, slotNumber };
    openAuth('login');
    return;
  }

  const requestGeneration = ++slotBookingModalGeneration;
  const isPaid = tournament.entryFee > 0;

  showModal(
    `Book slot ${slotNumber}`,
    `
      <p class="muted">${esc(tournament.title)} · ${isPaid ? `${money(tournament.entryFee)} entry fee` : 'Free entry'}</p>
      <form id="bookForm">
        ${
          tournament.rules.trim()
            ? `<section class="booking-rules">
                <h3>Event rules</h3>
                <div>${esc(tournament.rules).replace(/\n/g, '<br>')}</div>
                <label class="rules-ack"><input name="acceptRules" type="checkbox" required> I have read and agree to these rules.</label>
              </section>`
            : ''
        }
        <div class="field">
          <label for="bookTeamName">Team name</label>
          <input id="bookTeamName" name="teamName" maxlength="50" required>
        </div>
        <div class="field" style="margin-top:12px">
          <label for="bookGameId">IGL in-game name / ID</label>
          <input id="bookGameId" name="gameId" maxlength="40" required>
        </div>
        <div class="field" style="margin-top:12px">
          <label for="bookPhoneNumber">Contact phone number</label>
          <input id="bookPhoneNumber" name="phoneNumber" type="tel" inputmode="tel" minlength="8" maxlength="20" placeholder="Enter phone number" required>
        </div>
        ${
          isPaid
            ? `<section class="booking-payment-section">
                <h3>Payment QR &amp; proof</h3>
                <div id="bookPaymentQrContainer">
                  <p class="muted small">Loading payment QR…</p>
                </div>
                <div class="field" style="margin-top:12px">
                  <label for="bookPaymentProof">Payment screenshot / proof (PNG, JPG, WebP · max 5 MB)</label>
                  ${photoUploadMarkup({
                    id: 'bookPaymentProof',
                    name: 'paymentProof',
                    required: true,
                    maxBytes: PAYMENT_PROOF_MAX_BYTES,
                    alt: 'Selected payment proof screenshot'
                  })}
                </div>
              </section>`
            : ''
        }
        <div id="bookError"></div>
        <button type="submit" class="primary" style="width:100%;margin-top:15px">Book slot</button>
      </form>
      <p class="muted small">
        Slot availability is checked again by the database when you confirm. Room details appear in My Bookings 10 minutes before the event.
      </p>
    `
  );

  wirePhotoUploaders($('#modalBody'));

  if (isPaid) {
    const submitButton = $<HTMLButtonElement>('#bookForm button[type="submit"]');
    if (submitButton) submitButton.disabled = true;
    void loadBookingPaymentDetails(tournament.id, requestGeneration);
  }

  const form = $<HTMLFormElement>('#bookForm');
  if (!form) return;

  form.onsubmit = async (e) => {
    e.preventDefault();
    const submitBtn = form.querySelector<HTMLButtonElement>('button[type="submit"]');
    const formData = new FormData(form);
    const teamName = String(formData.get('teamName') || '').trim();
    const gameId = String(formData.get('gameId') || '').trim();
    const phone = String(formData.get('phoneNumber') || '').trim();
    const proofFile = form.querySelector<HTMLInputElement>('input[name="paymentProof"]')?.files?.[0];

    const phoneDigits = phone.replace(/[^0-9]/g, '');
    if (phoneDigits.length < 8 || phoneDigits.length > 15) {
      setNotice(
        $('#bookError'),
        'Enter a valid phone number including country code if needed.',
        'error'
      );
      return;
    }

    if (isPaid) {
      if (!proofFile) {
        setNotice($('#bookError'), 'Upload your payment screenshot / proof image.', 'error');
        return;
      }
    }

    await withButtonLoading(submitBtn, isPaid ? 'Uploading & booking...' : 'Booking...', async () => {
      let uploadedPath = '';
      try {
        if (!supabase || !currentUser) throw new Error('Supabase is not configured.');

        if (isPaid && proofFile) {
          const extension = paymentProofExtension(proofFile);
          uploadedPath = `${currentUser.id}/${tournament.id}/${crypto.randomUUID()}.${extension}`;
          const { error: uploadError } = await supabase.storage
            .from(PAYMENT_PROOF_BUCKET)
            .upload(uploadedPath, proofFile, {
              cacheControl: '3600',
              contentType: proofFile.type,
              upsert: false
            });
          if (uploadError) throw uploadError;
        }

        const { data: bookingId, error } = await supabase.rpc('book_tournament_slot', {
          p_tournament_id: tournament.id,
          p_slot_number: slotNumber,
          p_team_name: teamName,
          p_game_id: gameId,
          p_phone_number: phone,
          ...(isPaid
            ? {
                p_payment_proof_path: uploadedPath
              }
            : {})
        });
        if (error) throw error;
        uploadedPath = '';

        await loadTournaments();
        showToast(`Slot ${slotNumber} booked successfully.`);
        await openEventDetails(
          tournament.id,
          `Slot ${slotNumber} booked successfully. Booking ID: ${bookingId}`
        );
      } catch (err) {
        if (uploadedPath && supabase) {
          const { error: cleanupError } = await supabase.storage
            .from(PAYMENT_PROOF_BUCKET)
            .remove([uploadedPath]);
          if (cleanupError) {
            console.error('Could not clean up rejected payment proof upload:', cleanupError);
          }
        }
        setNotice($('#bookError'), appErrorMessage(err), 'error');
      }
    });
  };
}

function clearMyBookingsCountdown(): void {
  if (myBookingsCountdownTimer) {
    clearInterval(myBookingsCountdownTimer);
    myBookingsCountdownTimer = null;
  }
}

function formatCountdownBadge(startAt: string | undefined, now: number): string {
  if (!startAt) return 'Scheduled';
  const startMs = Date.parse(startAt);
  if (Number.isNaN(startMs)) return 'Scheduled';
  const diff = startMs - now;
  if (diff <= 0) return 'Match started';
  const totalMinutes = Math.floor(diff / 60_000);
  const days = Math.floor(totalMinutes / (60 * 24));
  const hours = Math.floor((totalMinutes % (60 * 24)) / 60);
  const mins = totalMinutes % 60;
  const secs = Math.floor((diff % 60_000) / 1000);
  if (days > 0) return `Starts in ${days}d ${hours}h`;
  if (hours > 0) return `Starts in ${hours}h ${mins}m`;
  return `Starts in ${String(mins).padStart(2, '0')}m ${String(secs).padStart(2, '0')}s`;
}

async function renderMyBookings(): Promise<void> {
  const isCurrent = beginPageRender('mybookings');
  const root = $('#pageContent');
  const client = supabase;
  const userId = currentUser?.id;
  if (!root || !client || !userId || !isCurrent()) return;
  if (myBookingsRefreshTimer) clearTimeout(myBookingsRefreshTimer);
  myBookingsRefreshTimer = null;
  clearMyBookingsCountdown();

  root.innerHTML = '<h2>MY BOOKINGS</h2><div class="panel">Loading your bookings…</div>';

  try {
    const { data, error } = await client
      .from('bookings')
      .select('*')
      .eq('player_id', userId)
      .order('created_at', { ascending: false })
      .limit(50);
    if (error) throw error;
    if (!isCurrent()) return;

    if (!data.length) {
      root.innerHTML = `
        <h2>MY BOOKINGS</h2>
        <div class="panel empty-bookings-panel">
          <p class="muted">You have no bookings yet. Explore upcoming events to reserve a slot.</p>
          <button type="button" class="primary" id="browseEventsFromBookings">Explore upcoming events</button>
        </div>
      `;
      $('#browseEventsFromBookings')?.addEventListener('click', () => {
        navigate('home');
        window.setTimeout(() => $('#tournaments')?.scrollIntoView({ behavior: 'smooth' }), 60);
      });
      return;
    }

    const tournamentIds = data.map((booking) => booking.tournament_id);
    const [scheduleResult, roomDetailsResult] = await Promise.all([
      client.from('tournaments').select('id,start_at').in('id', tournamentIds),
      client
        .from('tournament_room_details')
        .select('tournament_id,room_id,room_password')
        .in('tournament_id', tournamentIds)
    ]);
    if (scheduleResult.error) throw scheduleResult.error;
    if (roomDetailsResult.error) throw roomDetailsResult.error;
    if (!isCurrent()) return;
    const schedules = new Map(scheduleResult.data.map((item) => [item.id, item.start_at]));
    const roomDetails = new Map(roomDetailsResult.data.map((item) => [item.tournament_id, item]));

    const now = Date.now();
    const newlyReleasedBookings = data.filter((booking) => {
      const startAt = schedules.get(booking.tournament_id);
      const room = roomDetails.get(booking.tournament_id);
      if (
        !startAt ||
        (!room?.room_id && !room?.room_password) ||
        roomReleaseNoticesShown.has(booking.id)
      ) {
        return false;
      }
      const startsAtMs = Date.parse(startAt);
      const releaseAt = startsAtMs - ROOM_CODE_RELEASE_WINDOW_MS + 5000;
      return startsAtMs > now && releaseAt <= now;
    });
    const nextReleaseAt = data.reduce((nearest, booking) => {
      const startAt = schedules.get(booking.tournament_id);
      if (!startAt) return nearest;
      const releaseAt = Date.parse(startAt) - ROOM_CODE_RELEASE_WINDOW_MS + 5000;
      return releaseAt > now ? Math.min(nearest, releaseAt) : nearest;
    }, Number.POSITIVE_INFINITY);
    const hasPendingPaidBookings = data.some((booking) => {
      const startAt = schedules.get(booking.tournament_id);
      return booking.entry_fee > 0 && booking.payment_status === 'unpaid' && !!startAt && Date.parse(startAt) > now;
    });
    const untilNextRelease = nextReleaseAt - now;
    const refreshDelay = Math.min(
      Number.isFinite(untilNextRelease) ? untilNextRelease : Number.POSITIVE_INFINITY,
      hasPendingPaidBookings ? 60_000 : Number.POSITIVE_INFINITY
    );
    if (Number.isFinite(refreshDelay) && isCurrent()) scheduleMyBookingsRefresh(refreshDelay);

    const paidCount = data.filter((b) => b.entry_fee === 0 || b.payment_status === 'paid').length;
    const pendingCount = data.filter((b) => b.entry_fee > 0 && b.payment_status === 'unpaid').length;
    const upcomingCount = data.filter((b) => {
      const startAt = schedules.get(b.tournament_id);
      return startAt ? Date.parse(startAt) > now : false;
    }).length;

    if (!isCurrent()) return;
    root.innerHTML = `
      <div class="dash-head">
        <div>
          <h2>MY BOOKINGS</h2>
          <p class="muted small">Track payment confirmations, live match countdowns, and room credentials.</p>
        </div>
        <button type="button" class="secondary" id="refreshBookingsBtn">↻ Refresh</button>
      </div>
      <div class="dash-stats-grid">
        <div class="dash-stat-card"><small>TOTAL BOOKINGS</small><strong>${data.length}</strong></div>
        <div class="dash-stat-card"><small>CONFIRMED / PAID</small><strong>${paidCount}</strong></div>
        <div class="dash-stat-card"><small>PENDING PAYMENT</small><strong>${pendingCount}</strong></div>
        <div class="dash-stat-card"><small>UPCOMING MATCHES</small><strong>${upcomingCount}</strong></div>
      </div>
      <div class="dash-filter-bar" role="tablist" aria-label="Filter your bookings">
        <button type="button" class="chip active" data-booking-filter="all">All (${data.length})</button>
        <button type="button" class="chip" data-booking-filter="upcoming">Upcoming (${upcomingCount})</button>
        <button type="button" class="chip" data-booking-filter="confirmed">Confirmed (${paidCount})</button>
        <button type="button" class="chip" data-booking-filter="pending">Pending (${pendingCount})</button>
      </div>
      <div class="bookings-list" id="bookingsList">
        ${data
          .map((booking, index) => {
            const room = roomDetails.get(booking.tournament_id);
            const isFree = booking.entry_fee === 0;
            const isConfirmed = isFree || booking.payment_status === 'paid';
            const startAt = schedules.get(booking.tournament_id);
            const isUpcoming = Boolean(startAt && Date.parse(startAt) > now);
            const hasEventInCache = allTournaments.some((event) => event.id === booking.tournament_id);
            return `
              <section
                class="panel booking-dash-card"
                style="--card-index:${index}"
                data-booking-upcoming="${isUpcoming ? 'true' : 'false'}"
                data-booking-confirmed="${isConfirmed ? 'true' : 'false'}"
              >
                <div class="rowitem">
                  <div>
                    <strong>${esc(booking.tournament_title || 'Tournament booking')}</strong>
                    <div class="muted small">Slot ${booking.slot_number} · ${esc(booking.team_name)} · ${esc(dateFmt(booking.created_at))}</div>
                  </div>
                  <div class="booking-badges">
                    ${
                      startAt
                        ? `<span class="countdown-pill" data-countdown-start="${esc(startAt)}">${esc(
                            formatCountdownBadge(startAt, now)
                          )}</span>`
                        : ''
                    }
                    <span class="status">${isFree ? 'Free' : esc(booking.payment_status)}</span>
                  </div>
                </div>
                ${
                  isFree
                    ? '<p>No payment is needed for this event.</p>'
                    : `<p>Payment: ${booking.payment_status === 'paid' ? 'Paid' : 'Awaiting admin confirmation'}${
                        booking.phone_number ? ` · ${esc(booking.phone_number)}` : ''
                      }</p>`
                }
                ${
                  room?.room_id || room?.room_password
                    ? `<div class="notice room-credentials-box">
                        <div class="room-credential-row">
                          <span><strong>Room ID:</strong> ${esc(room.room_id || 'Not set')}</span>
                          ${
                            room.room_id
                              ? `<button type="button" class="secondary copy-credential-btn" data-copy-text="${esc(
                                  room.room_id
                                )}">Copy ID</button>`
                              : ''
                          }
                        </div>
                        <div class="room-credential-row">
                          <span><strong>Room password:</strong> ${esc(room.room_password || 'Not set')}</span>
                          ${
                            room.room_password
                              ? `<button type="button" class="secondary copy-credential-btn" data-copy-text="${esc(
                                  room.room_password
                                )}">Copy Pass</button>`
                              : ''
                          }
                        </div>
                      </div>`
                    : `<p class="muted small">${
                        isFree
                          ? 'Room ID and password will appear here 10 minutes before the event.'
                          : booking.payment_status === 'paid'
                            ? 'Room ID and password will appear here 10 minutes before the event.'
                            : 'Room ID and password will appear here after the admin confirms payment and 10 minutes before the event.'
                      }</p>`
                }
                ${
                  hasEventInCache
                    ? `<div class="booking-card-actions">
                        <button type="button" class="secondary" data-event-date-id="${esc(booking.tournament_id)}">View event &amp; posters</button>
                      </div>`
                    : ''
                }
              </section>
            `;
          })
          .join('')}
      </div>
      <div class="panel muted hidden" id="bookingsFilterEmpty">No bookings match this filter.</div>
    `;

    if (newlyReleasedBookings.length) {
      newlyReleasedBookings.forEach((booking) => roomReleaseNoticesShown.add(booking.id));
      const eventNames = [...new Set(newlyReleasedBookings.map((booking) => booking.tournament_title || 'your event'))];
      const message = eventNames.length === 1
        ? 'Room details are ready for ' + eventNames[0] + '.'
        : 'Room details are ready for ' + eventNames.length + ' events.';
      showToast(message);
      if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
        try {
          new Notification('Room details are ready', { body: message });
        } catch {
          // The in-app notification remains available when browser notifications are unsupported.
        }
      }
    }

    $('#refreshBookingsBtn')?.addEventListener('click', () => {
      void renderMyBookings();
    });

    root.querySelectorAll<HTMLButtonElement>('[data-booking-filter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const mode = btn.dataset.bookingFilter || 'all';
        root.querySelectorAll<HTMLButtonElement>('[data-booking-filter]').forEach((chip) => {
          chip.classList.toggle('active', chip === btn);
        });
        let visibleCount = 0;
        root.querySelectorAll<HTMLElement>('.booking-dash-card').forEach((card) => {
          const isUpcoming = card.dataset.bookingUpcoming === 'true';
          const isConfirmed = card.dataset.bookingConfirmed === 'true';
          const show =
            mode === 'all' ||
            (mode === 'upcoming' && isUpcoming) ||
            (mode === 'confirmed' && isConfirmed) ||
            (mode === 'pending' && !isConfirmed);
          card.classList.toggle('hidden', !show);
          if (show) visibleCount += 1;
        });
        $('#bookingsFilterEmpty')?.classList.toggle('hidden', visibleCount > 0);
      });
    });

    root.querySelectorAll<HTMLButtonElement>('[data-copy-text]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const text = btn.dataset.copyText || '';
        if (!text) return;
        try {
          await navigator.clipboard.writeText(text);
          const original = btn.textContent || 'Copy';
          btn.textContent = '✓ Copied';
          btn.classList.add('is-copied');
          showToast('Copied to clipboard.');
          window.setTimeout(() => {
            if (btn.isConnected) {
              btn.textContent = original;
              btn.classList.remove('is-copied');
            }
          }, 1600);
        } catch {
          showToast('Copy failed. Please copy the text manually.', 'error');
        }
      });
    });

    const tickCountdowns = (): void => {
      if (!isCurrent()) {
        clearMyBookingsCountdown();
        return;
      }
      const currentMs = Date.now();
      root.querySelectorAll<HTMLElement>('[data-countdown-start]').forEach((el) => {
        el.textContent = formatCountdownBadge(el.dataset.countdownStart, currentMs);
      });
    };
    myBookingsCountdownTimer = window.setInterval(tickCountdowns, 1000);
  } catch (err) {
    if (isCurrent()) {
      root.innerHTML = `<div class="panel">${note(appErrorMessage(err), 'error')}</div>`;
    }
  }
}

function renderHost(): void {
  const isCurrent = beginPageRender('host');
  const root = $('#pageContent');
  if (!root) return;

  const approved = Boolean(userData && ['host', 'admin', 'owner'].includes(userData.role));
  const myEvents = allTournaments
    .filter((event) => event.hostId === currentUser?.id)
    .sort((a, b) => Date.parse(a.startAt) - Date.parse(b.startAt));
  const totalHostBooked = myEvents.reduce((sum, event) => sum + Number(event.bookedTeams || 0), 0);
  const openHostEvents = myEvents.filter((event) => event.status === 'open').length;

  root.innerHTML = `
    <div class="sectionhead">
      <div>
        <div class="eyebrow">Build your lobby</div>
        <h2>HOST DASHBOARD</h2>
        <p class="muted">Hosts can publish scrims. Administrators create tournaments and upload their posters.</p>
      </div>
    </div>
    ${
      approved
        ? `
          <div class="dash-stats-grid" style="margin-bottom:16px">
            <div class="dash-stat-card"><small>MY EVENTS</small><strong>${myEvents.length}</strong></div>
            <div class="dash-stat-card"><small>OPEN LOBBIES</small><strong>${openHostEvents}</strong></div>
            <div class="dash-stat-card"><small>TEAMS BOOKED</small><strong>${totalHostBooked}</strong></div>
          </div>
          <div class="panel">
            <h3>Host profile</h3>
            <p class="muted small">Your host name, logo, and organization information appear on your public event cards.</p>
            <form id="hostProfileForm" class="formgrid">
              <div class="field full">
                <label for="hostLogo">Host logo (PNG, JPG, or WebP; max 5 MB)</label>
                ${photoUploadMarkup({
                  id: 'hostLogo',
                  name: 'hostLogo',
                  maxBytes: EVENT_MEDIA_MAX_BYTES,
                  alt: 'Selected host logo preview'
                })}
                ${
                  userData?.hostLogoPath
                    ? `<div class="host-profile-logo">${hostLogoMarkup(userData.hostLogoPath, userData.hostName || 'Host')}</div>
                       <label class="remove-qr"><input name="removeHostLogo" type="checkbox"> Remove current logo</label>`
                    : '<p class="muted small">No host logo uploaded.</p>'
                }
              </div>
              <div class="field full">
                <label for="hostAbout">About your organization (up to 1000 characters)</label>
                <textarea id="hostAbout" name="hostAbout" rows="3" maxlength="1000">${esc(userData?.hostAbout || '')}</textarea>
              </div>
              <div class="field full">
                <div id="hostProfileNotice"></div>
                <button type="submit" class="secondary">Save host profile</button>
              </div>
            </form>
            <div class="host-profile-links-action">
              <p class="muted small">Choose which social links are shown publicly on your host profile.</p>
              <button type="button" class="secondary" id="editHostPublicLinks">Manage public social links</button>
            </div>
          </div>
          <div class="panel" style="margin-top:16px">
            <h3>Create a scrim</h3>
            <form id="createTournament" class="formgrid">
              <div class="field">
                <label>Event name</label>
                <input name="title" maxlength="70" required>
              </div>
              <div class="field">
                <label>Game</label>
                <select name="game">
                  <option>PUBG Mobile</option>
                  <option>Free Fire</option>
                </select>
              </div>
              <div class="field">
                <label>Mode</label>
                <select name="mode">
                  <option>Squad TPP</option>
                  <option>Squad FPP</option>
                  <option>Duo</option>
                  <option>Solo</option>
                </select>
              </div>
              <div class="field">
                <label>Map</label>
                <input name="map" value="Erangel" required>
              </div>
              <div class="field">
                <label>Entry fee (₹; 0 = free)</label>
                <input name="entryFee" type="number" min="0" max="100000" value="0" required>
              </div>
              <div class="field">
                <label>Prize pool (₹)</label>
                <input name="prizePool" type="number" min="0" max="10000000" value="0" required>
              </div>
              <div class="field">
                <label>Available slots</label>
                <input name="maxTeams" type="number" min="2" max="100" value="25" required>
                <div class="preset-chips" aria-label="Slot presets">
                  <button type="button" class="preset-chip" data-slot-preset="16">16</button>
                  <button type="button" class="preset-chip active" data-slot-preset="25">25</button>
                  <button type="button" class="preset-chip" data-slot-preset="50">50</button>
                  <button type="button" class="preset-chip" data-slot-preset="100">100</button>
                </div>
              </div>
              <div class="field">
                <label>Players per team</label>
                <select name="playersPerTeam">
                  <option value="4">4</option>
                  <option value="2">2</option>
                  <option value="1">1</option>
                </select>
              </div>
              <div class="field full">
                <label>Start date and time</label>
                <input name="startAt" type="datetime-local" required>
              </div>
              <div class="field full">
                <label>Rules / notes</label>
                <textarea name="rules" rows="3" maxlength="2000"></textarea>
              </div>
              <div class="field full">
                <div class="live-scrim-preview" id="hostScrimPreview" aria-live="polite">
                  <div class="live-preview-head">
                    <span class="game" id="previewGameLabel">SCRIM · PUBG MOBILE</span>
                    <span class="status">Preview</span>
                  </div>
                  <strong id="previewTitleLabel">Untitled scrim</strong>
                  <div class="muted small" id="previewMetaLabel">Squad TPP · Erangel · Free · ₹0 prize · 25 slots</div>
                </div>
              </div>
              <div class="field full">
                <div id="createError"></div>
                <button type="submit" class="primary">Publish scrim</button>
              </div>
            </form>
          </div>
          <h3>My upcoming events (${myEvents.length})</h3>
          <section class="panel">
            ${
              myEvents.length
                ? myEvents
                    .map(
                      (event) => `
                        <div class="rowitem">
                          <div>
                            <strong>${esc(event.title)}</strong>
                            <div class="muted small">${event.eventType === 'scrim' ? 'Scrim' : 'Tournament'} · ${esc(event.game)} · ${event.bookedTeams}/${event.maxTeams} slots booked</div>
                          </div>
                          <button type="button" class="secondary event-date-button" data-event-date-id="${esc(event.id)}">${esc(dateFmt(event.startAt))}</button>
                        </div>
                      `
                    )
                    .join('')
                : '<p class="muted">Your upcoming events will appear here.</p>'
            }
          </section>
        `
        : `
          <div class="panel">
            <h3>Become a host</h3>
            <p class="muted">
              Apply to publish community scrims. Tournaments are created by administrators.
            </p>
            <p class="muted small">Your WhatsApp number and the channel links submitted here are private and visible only to the owner during review. If approved, you can separately choose links to show on your public profile.</p>
            <form id="hostApply" class="formgrid">
              <div class="field">
                <label>Display / organization name</label>
                <input name="hostName" maxlength="50" required>
              </div>
              <div class="field">
                <label>WhatsApp number</label>
                <input name="phone" maxlength="20" placeholder="+91 98765 43210" required>
              </div>
              <div class="field">
                <label>YouTube channel URL (optional)</label>
                <input name="youtubeUrl" type="url" maxlength="2048" placeholder="https://youtube.com/@yourchannel">
              </div>
              <div class="field">
                <label>Instagram channel URL (optional)</label>
                <input name="instagramUrl" type="url" maxlength="2048" placeholder="https://instagram.com/yourchannel">
              </div>
              <div class="field full">
                <label>About your organization for application review</label>
                <textarea name="about" rows="3" maxlength="1000" required></textarea>
              </div>
              <div class="field full">
                <div id="hostError"></div>
                <button type="submit" class="primary">Submit host application</button>
              </div>
            </form>
          </div>
        `
    }
  `;

  wirePhotoUploaders(root);

  if (approved) {
    const profileForm = $<HTMLFormElement>('#hostProfileForm');
    const form = $<HTMLFormElement>('#createTournament');
  $('#editHostPublicLinks')?.addEventListener('click', () => {
    void openHostPublicLinksEditor();
  });
  if (!profileForm || !form) return;

  const updateHostPreview = (): void => {
    const data = new FormData(form);
    const title = String(data.get('title') || '').trim() || 'Untitled scrim';
    const game = String(data.get('game') || 'PUBG Mobile').toUpperCase();
    const mode = String(data.get('mode') || 'Squad TPP');
    const map = String(data.get('map') || 'Erangel').trim() || 'TBA';
    const fee = Number(data.get('entryFee') || 0);
    const prize = Number(data.get('prizePool') || 0);
    const maxTeams = Number(data.get('maxTeams') || 25);
    const gameEl = $('#previewGameLabel');
    const titleEl = $('#previewTitleLabel');
    const metaEl = $('#previewMetaLabel');
    if (gameEl) gameEl.textContent = `SCRIM · ${game}`;
    if (titleEl) titleEl.textContent = title;
    if (metaEl) {
      metaEl.textContent = `${mode} · ${map} · ${fee > 0 ? money(fee) : 'Free'} · ${money(prize)} prize · ${maxTeams} slots`;
    }
    form.querySelectorAll<HTMLButtonElement>('[data-slot-preset]').forEach((chip) => {
      chip.classList.toggle('active', Number(chip.dataset.slotPreset) === maxTeams);
    });
  };
  form.addEventListener('input', updateHostPreview);
  form.addEventListener('change', updateHostPreview);
  form.querySelectorAll<HTMLButtonElement>('[data-slot-preset]').forEach((chip) => {
    chip.addEventListener('click', () => {
      const slotsInput = form.querySelector<HTMLInputElement>('input[name="maxTeams"]');
      if (slotsInput && chip.dataset.slotPreset) {
        slotsInput.value = chip.dataset.slotPreset;
        updateHostPreview();
      }
    });
  });
  updateHostPreview();

  profileForm.onsubmit = async (event) => {
    event.preventDefault();
    const submitBtn = profileForm.querySelector<HTMLButtonElement>('button[type="submit"]');
    const values = new FormData(profileForm);
    await withButtonLoading(submitBtn, 'Saving...', async () => {
      const uploadedPaths: string[] = [];
      let saved = false;
      try {
        const client = supabase;
        const account = currentUser;
        const profile = userData;
        if (!client || !account || !profile) {
          throw new Error('Please sign in with an approved host account.');
        }
        const selectedFile = profileForm.querySelector<HTMLInputElement>('input[name="hostLogo"]')?.files?.[0];
        let hostLogoPath = profile.hostLogoPath;
        if (selectedFile) {
          const extension = eventMediaExtension(selectedFile);
          hostLogoPath = `${account.id}/hosts/${crypto.randomUUID()}.${extension}`;
          const { error } = await client.storage
            .from(EVENT_MEDIA_BUCKET)
            .upload(hostLogoPath, selectedFile, {
              cacheControl: '3600',
              contentType: selectedFile.type,
              upsert: false
            });
          if (error) throw error;
          uploadedPaths.push(hostLogoPath);
        } else if (values.has('removeHostLogo')) {
          hostLogoPath = '';
        }

        const hostAbout = String(values.get('hostAbout') || '').trim();
        const { error } = await client.rpc('set_host_profile', {
          p_host_about: hostAbout,
          p_host_logo_path: hostLogoPath
        });
        if (error) throw error;
        saved = true;

        profile.hostAbout = hostAbout;
        profile.hostLogoPath = hostLogoPath;
        if (isCurrent()) {
          renderHost();
          setNotice($('#hostProfileNotice'), 'Host profile saved.', 'ok');
        }
      } catch (err) {
        let message = appErrorMessage(err);
        if (!saved && uploadedPaths.length && supabase) {
          try {
            const { error } = await supabase.storage.from(EVENT_MEDIA_BUCKET).remove(uploadedPaths);
            if (error) throw error;
          } catch (cleanupError) {
            console.error('Could not remove an unused host logo:', cleanupError);
            message += ` Logo cleanup failed: ${appErrorMessage(cleanupError)}`;
          }
        }
        if (isCurrent()) setNotice($('#hostProfileNotice'), message, 'error');
      }
    });
  };

  form.onsubmit = async (e) => {
    e.preventDefault();
    const submitBtn = form.querySelector<HTMLButtonElement>('button[type="submit"]');
    const formData = new FormData(form);

    await withButtonLoading(submitBtn, 'Publishing...', async () => {
      const client = supabase;
      const account = currentUser;
      try {
        const startAt = new Date(String(formData.get('startAt') || ''));
        if (Number.isNaN(startAt.getTime()) || startAt <= new Date()) {
          throw new Error('Choose a future start time.');
        }
        if (!client || !account) throw new Error('Please sign in with an approved host account.');
        const { error } = await client.rpc('create_event', {
            p_event_type: 'scrim',
            p_title: String(formData.get('title') || '').trim(),
            p_game: String(formData.get('game') || '') as Tournament['game'],
            p_mode: String(formData.get('mode') || '').trim(),
            p_map: String(formData.get('map') || '').trim(),
            p_entry_fee: Number(formData.get('entryFee')),
            p_prize_pool: Number(formData.get('prizePool')),
            p_max_teams: Number(formData.get('maxTeams')),
            p_players_per_team: Number(formData.get('playersPerTeam')),
            p_start_at: startAt.toISOString(),
            p_rules: String(formData.get('rules') || ''),
              p_event_poster_path: '',
              p_invited_slots_poster_path: '',
              p_rules_poster_path: ''
        });
        if (error) throw error;
        form.reset();
        await loadTournaments();
        if (isCurrent()) {
            renderHost();
            setNotice($('#createError'), 'Scrim published successfully.', 'ok');
        }
      } catch (err) {
        if (isCurrent()) setNotice($('#createError'), appErrorMessage(err), 'error');
      }
    });
  };
  } else {
    const form = $<HTMLFormElement>('#hostApply');
    if (!form) return;

    form.onsubmit = async (e) => {
      e.preventDefault();
      const submitBtn = form.querySelector<HTMLButtonElement>('button[type="submit"]');
      const formData = new FormData(form);

      await withButtonLoading(submitBtn, 'Submitting...', async () => {
        try {
          if (!supabase || !currentUser) throw new Error('Please log in to apply as a host.');
          const { error } = await supabase.from('host_applications').insert({
            user_id: currentUser.id,
            email: currentUser.email || '',
            host_name: String(formData.get('hostName') || '').trim(),
            phone: String(formData.get('phone') || '').trim(),
            about: String(formData.get('about') || '').trim(),
            youtube_url: validateChannelUrl(String(formData.get('youtubeUrl') || ''), 'YouTube'),
            instagram_url: validateChannelUrl(
              String(formData.get('instagramUrl') || ''),
              'Instagram'
            ),
            status: 'pending'
          });
          if (error) throw error;
          if (!isCurrent()) return;
          setNotice($('#hostError'), 'Application submitted. You will be notified after review.', 'ok');
          form.reset();
        } catch (err) {
          if (isCurrent()) setNotice($('#hostError'), appErrorMessage(err), 'error');
        }
      });
    };
  }
}

async function loadTournamentBookings(
  client: SupabaseClient<Database>,
  tournamentId: string
): Promise<Database['public']['Tables']['bookings']['Row'][]> {
  const pageSize = 100;
  const bookings: Database['public']['Tables']['bookings']['Row'][] = [];
  for (let from = 0; ; from += pageSize) {
    const { data, error } = await client
      .from('bookings')
      .select('*')
      .eq('tournament_id', tournamentId)
      .order('created_at', { ascending: false })
      .order('id', { ascending: false })
      .range(from, from + pageSize - 1);
    if (error) throw error;
    bookings.push(...data);
    if (data.length < pageSize) return bookings;
  }
}

async function renderAdmin(
  notice?: { message: string; kind: 'ok' | 'error' }
): Promise<void> {
  const isCurrent = beginPageRender('admin');
  const root = $('#pageContent');
  const client = supabase;
  if (!root || !client || !isCurrent()) return;
  if (notice) showToast(notice.message, notice.kind === 'ok' ? 'success' : 'error');

  if (!userData || !['admin', 'owner'].includes(userData.role)) {
    if (isCurrent()) root.innerHTML = '<div class="panel">Administrator access only.</div>';
    return;
  }

  if (isCurrent()) {
    root.innerHTML = '<h2>ADMIN DASHBOARD</h2><div class="panel">Loading scrims and bookings…</div>';
  }

  try {
    const tournamentsResult = await client
      .from('tournaments')
      .select('*')
      .order('created_at', { ascending: false })
      .limit(50);
    if (tournamentsResult.error) throw tournamentsResult.error;
    const tournaments = tournamentsResult.data.map(mapTournament);
    const tournamentIds = tournaments.map((tournament) => tournament.id);
    const bookingsByTournament = new Map<
      string,
      Database['public']['Tables']['bookings']['Row'][]
    >();
    let operationsData: Pick<
      Database['public']['Tables']['tournament_operations']['Row'],
      'tournament_id' | 'payment_instructions' | 'payment_qr_path' | 'updated_by' | 'updated_at'
    >[] = [];
    let roomDetailsData: Database['public']['Tables']['tournament_room_details']['Row'][] = [];

    if (tournamentIds.length) {
      const [bookingResults, operationsResult, roomDetailsResult] = await Promise.all([
        Promise.all(
          tournamentIds.map(async (tournamentId) => [
            tournamentId,
            await loadTournamentBookings(client, tournamentId)
          ] as const)
        ),
        client
          .from('tournament_operations')
          .select('tournament_id,payment_instructions,payment_qr_path,updated_by,updated_at')
          .in('tournament_id', tournamentIds),
        client
          .from('tournament_room_details')
          .select('*')
          .in('tournament_id', tournamentIds)
      ]);
      if (operationsResult.error) throw operationsResult.error;
      if (roomDetailsResult.error) throw roomDetailsResult.error;
      bookingResults.forEach(([tournamentId, bookings]) => {
        bookingsByTournament.set(tournamentId, bookings);
      });
      operationsData = operationsResult.data;
      roomDetailsData = roomDetailsResult.data;
    }

    if (!isCurrent()) return;
    const operations = new Map(operationsData.map((item) => [item.tournament_id, item]));
    const roomDetails = new Map(roomDetailsData.map((item) => [item.tournament_id, item]));
    const paymentQrUrls = new Map<string, string>();
    const paymentProofUrls = new Map<string, string>();
    await Promise.all(
      operationsData
        .filter((item) => item.payment_qr_path)
        .map(async (item) => {
          const { data: signedUrl, error } = await client.storage
            .from(PAYMENT_QR_BUCKET)
            .createSignedUrl(item.payment_qr_path, 3600);
          if (error) throw error;
          paymentQrUrls.set(item.tournament_id, signedUrl.signedUrl);
        })
    );
    const allAdminBookings = Array.from(bookingsByTournament.values()).flat();
    await Promise.all(allAdminBookings.filter((booking) => booking.payment_proof_path).map(async (booking) => {
      const { data: signedUrl, error } = await client.storage
        .from(PAYMENT_PROOF_BUCKET)
        .createSignedUrl(booking.payment_proof_path, 3600);
      if (error) throw error;
      paymentProofUrls.set(booking.id, signedUrl.signedUrl);
    }));
    if (!isCurrent()) return;

    root.innerHTML = `
      ${notice ? note(notice.message, notice.kind) : ''}
      <h2>ADMIN DASHBOARD</h2>
      <p class="muted">Create and manage events, payments, and match details.</p>
      <div class="admin-overview" aria-label="Event overview">
        <div class="admin-overview-card"><span>Total events</span><strong>${tournaments.length}</strong></div>
        <div class="admin-overview-card"><span>Open events</span><strong>${tournaments.filter((tournament) => tournament.status === 'open').length}</strong></div>
        <div class="admin-overview-card"><span>Total bookings</span><strong>${allAdminBookings.length}</strong></div>
      </div>
      <details class="panel admin-create-section">
        <summary class="admin-disclosure-header"><span><strong>Create an event</strong><small>Publish a scrim or tournament</small></span></summary>
        <div class="admin-disclosure-body">
          <form id="adminCreateTournament" class="formgrid">
          <div class="field"><label>Event type</label><select name="eventType" id="adminEventType"><option value="scrim">Scrim</option><option value="tournament">Tournament</option></select></div>
          <div class="field"><label>Event name</label><input name="title" maxlength="70" required></div>
          <div class="field"><label>Game</label><select name="game"><option>PUBG Mobile</option><option>Free Fire</option></select></div>
          <div class="field"><label>Mode</label><input name="mode" value="Squad TPP" maxlength="40" required></div>
          <div class="field"><label>Map</label><input name="map" value="Erangel" maxlength="60" required></div>
          <div class="field"><label for="adminEntryMode">Entry type</label><select name="entryMode" id="adminEntryMode"><option value="free">Free</option><option value="paid">Paid</option></select></div>
          <div class="field full hidden" id="adminPaidFields">
            <div class="formgrid">
              <div class="field"><label for="adminEntryFee">Entry fee (₹)</label><input name="entryFee" id="adminEntryFee" type="number" min="1" max="100000" value="1"></div>
              <div class="field full">
                <label for="adminPaymentQr">Payment QR image (PNG, JPG, or WebP; max 5 MB)</label>
                ${photoUploadMarkup({
                  id: 'adminPaymentQr',
                  name: 'paymentQr',
                  maxBytes: PAYMENT_QR_MAX_BYTES,
                  alt: 'Selected payment QR preview'
                })}
              </div>
              <div class="field full"><label for="adminPaymentInstructions">Payment instructions</label><textarea name="paymentInstructions" id="adminPaymentInstructions" rows="2" maxlength="2000" placeholder="Optional payment instructions for players"></textarea></div>
            </div>
            <p class="muted small">Paid events require a payment QR before they can be published.</p>
          </div>
          <div class="field"><label>Prize pool (₹)</label><input name="prizePool" type="number" min="0" max="10000000" value="0" required></div>
          <div class="field"><label>Maximum teams</label><input name="maxTeams" type="number" min="2" max="100" value="25" required></div>
          <div class="field"><label>Players per team</label><select name="playersPerTeam"><option value="4">4</option><option value="2">2</option><option value="1">1</option></select></div>
          <div class="field full"><label>Start date and time</label><input name="startAt" type="datetime-local" required></div>
          <div class="field full"><label>Rules / notes</label><textarea name="rules" rows="3" maxlength="2000"></textarea></div>
          <div class="field full hidden" id="adminPosterFields">
            <h4>Tournament posters (all three are required)</h4>
            <div class="formgrid">
              <div class="field">
                <label for="adminEventPoster">Main tournament poster</label>
                ${photoUploadMarkup({
                  id: 'adminEventPoster',
                  name: 'eventPoster',
                  maxBytes: EVENT_MEDIA_MAX_BYTES,
                  alt: 'Selected main tournament poster preview'
                })}
              </div>
              <div class="field">
                <label for="adminInvitedSlotsPoster">Invited slots poster</label>
                ${photoUploadMarkup({
                  id: 'adminInvitedSlotsPoster',
                  name: 'invitedSlotsPoster',
                  maxBytes: EVENT_MEDIA_MAX_BYTES,
                  alt: 'Selected invited slots poster preview'
                })}
              </div>
              <div class="field full">
                <label for="adminRulesPoster">Rules and regulations poster</label>
                ${photoUploadMarkup({
                  id: 'adminRulesPoster',
                  name: 'rulesPoster',
                  maxBytes: EVENT_MEDIA_MAX_BYTES,
                  alt: 'Selected rules and regulations poster preview'
                })}
              </div>
            </div>
            <p class="muted small">Only administrators can upload these images. PNG, JPG, or WebP; max 5 MB each.</p>
          </div>
          <div class="field full"><div id="adminCreateNotice"></div><button type="submit" class="primary">Publish event</button></div>
          </form>
        </div>
      </details>
      <div class="admin-list-heading"><h3>Manage events</h3><span>${tournaments.length}</span></div>
      <div class="admin-event-list">
        ${
          !tournaments.length
            ? '<div class="panel muted">No events created yet.</div>'
            : tournaments
                .map((t) => {
                  const isClosed = ['closed', 'cancelled'].includes(t.status);
                  const isPaidEvent = t.entryFee > 0;
                  const details = operations.get(t.id);
                  const room = roomDetails.get(t.id);
                  const paymentQrUrl = paymentQrUrls.get(t.id);
                  const tournamentBookings = bookingsByTournament.get(t.id) || [];
                  return `
                    <details class="panel admin-event-card">
                      <summary class="admin-event-summary">
                        <span><strong>${esc(t.title)}</strong><small>${esc(t.game)} · ${esc(t.status)} · ${t.bookedTeams}/${t.maxTeams} teams</small></span>
                        <span class="admin-event-bookings">${tournamentBookings.length} booking${tournamentBookings.length === 1 ? '' : 's'}</span>
                      </summary>
                      <div class="admin-event-details">
                        <div class="rowitem admin-event-controls">
                          <span class="muted small">Event controls</span>
                          <div class="row-actions">
                          ${isClosed ? `<button type="button" class="secondary" data-reopen-id="${esc(t.id)}">Reopen</button>` : `<button type="button" class="danger" data-close-id="${esc(t.id)}">Close</button>`}
                          </div>
                        </div>
                        <details class="admin-subsection">
                          <summary class="admin-subsection-summary">Payment and room details</summary>
                          <div class="admin-subsection-body">
                            <form class="formgrid" data-operations-form="${esc(t.id)}">
                        ${
                          isPaidEvent
                            ? `<div class="field full">
                                <label for="paymentQr-${esc(t.id)}">Payment QR image (PNG, JPG, or WebP; max 5 MB)</label>
                                ${photoUploadMarkup({
                                  id: `paymentQr-${t.id}`,
                                  name: 'paymentQr',
                                  maxBytes: PAYMENT_QR_MAX_BYTES,
                                  alt: 'Selected payment QR preview'
                                })}
                                <input name="currentPaymentQrPath" type="hidden" value="${esc(details?.payment_qr_path || '')}">
                                ${
                                  paymentQrUrl
                                    ? `<div class="payment-qr-current">
                                        <img class="payment-qr-image" src="${esc(paymentQrUrl)}" alt="Current payment QR code">
                                      </div>`
                                    : '<p class="muted small">No payment QR image uploaded.</p>'
                                }
                              </div>
                              <div class="field full"><label>Payment instructions</label><textarea name="paymentInstructions" rows="2" maxlength="2000">${esc(details?.payment_instructions || '')}</textarea></div>`
                            : '<p class="muted small">This is a free event; no payment QR is needed.</p>'
                        }
                        <div class="field"><label>Room ID</label><input name="roomId" value="${esc(room?.room_id || '')}" maxlength="100"></div>
                        <div class="field"><label>Room password</label><input name="roomPassword" value="${esc(room?.room_password || '')}" maxlength="100" autocomplete="off"></div>
                        <div class="field full"><div id="operationsNotice-${esc(t.id)}"></div><button type="submit" class="primary">Save payment / room details</button></div>
                            </form>
                          </div>
                        </details>
                        <details class="admin-subsection">
                          <summary class="admin-subsection-summary">Bookings (${tournamentBookings.length})</summary>
                          <div class="admin-subsection-body">
                      ${
                        tournamentBookings.length
                          ? tournamentBookings.map((booking) => `
                              <div class="rowitem">
                                <div><strong>Slot ${booking.slot_number} · ${esc(booking.team_name)}</strong><div class="muted small">${esc(booking.player_email)} · ${esc(booking.phone_number || 'Phone not provided')} · ${esc(booking.game_id)} · ${esc(dateFmt(booking.created_at))}</div>${paymentProofUrls.has(booking.id) ? `<div class="payment-proof-review"><a href="${esc(paymentProofUrls.get(booking.id) || '')}" target="_blank" rel="noopener noreferrer" aria-label="Open full payment proof image"><img src="${esc(paymentProofUrls.get(booking.id) || '')}" alt="Uploaded payment proof for ${esc(booking.team_name)}" loading="lazy" style="display:block;width:150px;max-height:180px;object-fit:contain;border-radius:10px;margin-top:8px;border:1px solid var(--line,#334155)"></a><a href="${esc(paymentProofUrls.get(booking.id) || '')}" target="_blank" rel="noopener noreferrer">View full payment proof</a></div>` : booking.entry_fee > 0 ? '<span class="muted small">Payment proof not submitted</span>' : ''}</div>
                                ${
                                  booking.entry_fee === 0
                                    ? '<span class="status">Free</span>'
                                    : booking.payment_status === 'paid'
                                      ? `<button type="button" class="secondary" data-booking-payment="${esc(booking.id)}" data-payment-status="unpaid">Mark unpaid · paid</button>`
                                      : paymentProofUrls.has(booking.id)
                                        ? `<button type="button" class="secondary" data-booking-payment="${esc(booking.id)}" data-payment-status="paid">Confirm payment</button>`
                                        : '<span class="status">Awaiting payment proof</span>'
                                }
                              </div>
                            `).join('')
                          : '<p class="muted small">No bookings yet.</p>'
                      }
                          </div>
                        </details>
                      </div>
                    </details>
                  `;
                })
                .join('')
        }
      </div>
    `;

    wirePhotoUploaders(root);

    const createForm = $<HTMLFormElement>('#adminCreateTournament');
    const eventTypeInput = $<HTMLSelectElement>('#adminEventType');
    const posterFields = $('#adminPosterFields');
    const entryModeInput = $<HTMLSelectElement>('#adminEntryMode');
    const paidFields = $('#adminPaidFields');
    const entryFeeInput = $<HTMLInputElement>('#adminEntryFee');
    const paymentQrInput = createForm?.querySelector<HTMLInputElement>('input[name="paymentQr"]');
    const updatePaidFields = (): void => {
      const isPaid = entryModeInput?.value === 'paid';
      paidFields?.classList.toggle('hidden', !isPaid);
      if (entryFeeInput) {
        entryFeeInput.disabled = !isPaid;
        entryFeeInput.required = Boolean(isPaid);
      }
      if (paymentQrInput) paymentQrInput.required = Boolean(isPaid);
    };
    const updatePosterRequirements = (): void => {
      const required = eventTypeInput?.value === 'tournament';
      posterFields?.classList.toggle('hidden', !required);
      posterFields?.querySelectorAll<HTMLInputElement>('input[type="file"]').forEach((input) => {
        input.required = Boolean(required);
      });
    };
    eventTypeInput?.addEventListener('change', updatePosterRequirements);
    entryModeInput?.addEventListener('change', updatePaidFields);
    updatePosterRequirements();
    updatePaidFields();

    createForm?.addEventListener('submit', async (event) => {
      if (!isCurrent()) return;
      event.preventDefault();
      const submitBtn = createForm.querySelector<HTMLButtonElement>('button[type="submit"]');
      const values = new FormData(createForm);
      await withButtonLoading(submitBtn, 'Publishing...', async () => {
        const uploadedPaths: string[] = [];
        let uploadedPaymentQrPath = '';
        let published = false;
        try {
          const startAt = new Date(String(values.get('startAt') || ''));
          if (Number.isNaN(startAt.getTime()) || startAt <= new Date()) throw new Error('Choose a future start time.');
          const account = currentUser;
          if (!account) throw new Error('Please sign in with administrator access.');
          const selectedEventType = String(values.get('eventType') || 'scrim');
          if (selectedEventType !== 'scrim' && selectedEventType !== 'tournament') {
            throw new Error('Choose a valid event type.');
          }
          const eventType: EventType = selectedEventType;
          const isPaid = String(values.get('entryMode') || 'free') === 'paid';
          const entryFee = isPaid ? Number(values.get('entryFee')) : 0;
          if (isPaid && (!Number.isInteger(entryFee) || entryFee < 1 || entryFee > 100000)) {
            throw new Error('Enter a paid entry fee between ₹1 and ₹100,000.');
          }
          const paymentQrFile = createForm.querySelector<HTMLInputElement>('input[name="paymentQr"]')?.files?.[0];
          if (isPaid && !paymentQrFile) {
            throw new Error('Upload the payment QR image before publishing a paid event.');
          }
          const eventId = crypto.randomUUID();
          const uploadPoster = async (name: string, inputName: string): Promise<string> => {
            const file = createForm.querySelector<HTMLInputElement>(`input[name="${inputName}"]`)?.files?.[0];
            if (!file) return '';
            const extension = eventMediaExtension(file);
            const path = `${account.id}/events/${eventId}/${name}.${extension}`;
            const { error } = await client.storage
              .from(EVENT_MEDIA_BUCKET)
              .upload(path, file, {
                cacheControl: '3600',
                contentType: file.type,
                upsert: false
              });
            if (error) throw error;
            uploadedPaths.push(path);
            return path;
          };
          let eventPosterPath = '';
          let invitedSlotsPosterPath = '';
          let rulesPosterPath = '';
          if (eventType === 'tournament') {
            eventPosterPath = await uploadPoster('poster', 'eventPoster');
            invitedSlotsPosterPath = await uploadPoster('invited-slots', 'invitedSlotsPoster');
            rulesPosterPath = await uploadPoster('rules', 'rulesPoster');
          }
          let paymentQrPath = '';
          if (isPaid && paymentQrFile) {
            const extension = paymentQrExtension(paymentQrFile);
            paymentQrPath = eventId + '/' + crypto.randomUUID() + '.' + extension;
            const { error } = await client.storage
              .from(PAYMENT_QR_BUCKET)
              .upload(paymentQrPath, paymentQrFile, {
                cacheControl: '3600',
                contentType: paymentQrFile.type,
                upsert: false
              });
            if (error) throw error;
            uploadedPaymentQrPath = paymentQrPath;
          }
          const { error } = await client.rpc('create_event', {
            p_event_type: eventType,
            p_title: String(values.get('title') || '').trim(),
            p_game: String(values.get('game') || '') as Tournament['game'],
            p_mode: String(values.get('mode') || '').trim(),
            p_map: String(values.get('map') || '').trim(),
            p_entry_fee: entryFee,
            p_prize_pool: Number(values.get('prizePool')),
            p_max_teams: Number(values.get('maxTeams')),
            p_players_per_team: Number(values.get('playersPerTeam')),
            p_start_at: startAt.toISOString(),
            p_rules: String(values.get('rules') || ''),
            p_event_poster_path: eventPosterPath,
            p_invited_slots_poster_path: invitedSlotsPosterPath,
            p_rules_poster_path: rulesPosterPath,
            p_event_id: eventId,
            p_payment_qr_path: paymentQrPath,
            p_payment_instructions: isPaid
              ? String(values.get('paymentInstructions') || '').trim()
              : ''
          });
          if (error) throw error;
          published = true;
          createForm.reset();
          updatePosterRequirements();
          updatePaidFields();
          if (!isCurrent()) return;
          await loadTournaments();
          if (!isCurrent()) return;
          await renderAdmin({ message: 'Event published successfully.', kind: 'ok' });
        } catch (err) {
          let message = appErrorMessage(err);
          if (!published && uploadedPaymentQrPath) {
            try {
              const { error } = await client.storage
                .from(PAYMENT_QR_BUCKET)
                .remove([uploadedPaymentQrPath]);
              if (error) throw error;
            } catch (cleanupError) {
              console.error('Could not remove unused payment QR image:', cleanupError);
              message += ' Payment QR cleanup failed: ' + appErrorMessage(cleanupError);
            }
          }
          if (!published && uploadedPaths.length) {
            try {
              const { error } = await client.storage.from(EVENT_MEDIA_BUCKET).remove(uploadedPaths);
              if (error) throw error;
            } catch (cleanupError) {
              console.error('Could not remove unused event posters:', cleanupError);
              message += ` Poster cleanup failed: ${appErrorMessage(cleanupError)}`;
            }
          }
          if (isCurrent()) setNotice($('#adminCreateNotice'), message, 'error');
        }
      });
    });

    $$<HTMLFormElement>('[data-operations-form]').forEach((form) => {
      form.addEventListener('submit', async (event) => {
        if (!isCurrent()) return;
        event.preventDefault();
        const tournamentId = form.dataset.operationsForm;
        if (!tournamentId) return;
        const values = new FormData(form);
        const submitBtn = form.querySelector<HTMLButtonElement>('button[type="submit"]');
        const previousQrPath = String(values.get('currentPaymentQrPath') || '');
        await withButtonLoading(submitBtn, 'Saving...', async () => {
          let uploadedQrPath = '';
          let saved = false;
          try {
            const fileInput = form.querySelector<HTMLInputElement>('input[name="paymentQr"]');
            const selectedFile = fileInput?.files?.[0];
            let paymentQrPath = previousQrPath;

            if (selectedFile) {
              const extension = paymentQrExtension(selectedFile);
              const nextQrPath = `${tournamentId}/${crypto.randomUUID()}.${extension}`;
              const { error: uploadError } = await client.storage
                .from(PAYMENT_QR_BUCKET)
                .upload(nextQrPath, selectedFile, {
                  cacheControl: '3600',
                  contentType: selectedFile.type,
                  upsert: false
                });
              if (uploadError) throw uploadError;
              uploadedQrPath = nextQrPath;
              paymentQrPath = nextQrPath;
            } else if (values.has('removePaymentQr')) {
              paymentQrPath = '';
            }

            const { error } = await client.rpc('set_tournament_operations', {
              p_tournament_id: tournamentId,
              p_payment_instructions: String(values.get('paymentInstructions') || '').trim(),
              p_payment_qr_path: paymentQrPath,
              p_room_id: String(values.get('roomId') || '').trim(),
              p_room_password: String(values.get('roomPassword') || '')
            });
            if (error) throw error;
            saved = true;

            const oldQrPath = previousQrPath && previousQrPath !== paymentQrPath ? previousQrPath : '';
            let cleanupMessage = '';
            if (oldQrPath) {
              try {
                const { error: removeError } = await client.storage
                  .from(PAYMENT_QR_BUCKET)
                  .remove([oldQrPath]);
                if (removeError) throw removeError;
              } catch (removeError) {
                console.error('Could not remove the previous payment QR image:', removeError);
                cleanupMessage = `Details were saved, but the previous QR image could not be removed: ${appErrorMessage(removeError)}`;
              }
            }

            if (!isCurrent()) return;
            await renderAdmin({
              message: cleanupMessage || 'Payment and room details saved.',
              kind: cleanupMessage ? 'error' : 'ok'
            });
          } catch (err) {
            let message = appErrorMessage(err);
            if (!saved && uploadedQrPath) {
              try {
                const { error: cleanupError } = await client.storage
                  .from(PAYMENT_QR_BUCKET)
                  .remove([uploadedQrPath]);
                if (cleanupError) throw cleanupError;
              } catch (cleanupError) {
                console.error('Could not clean up an unused payment QR image:', cleanupError);
                message += ` Upload cleanup failed: ${appErrorMessage(cleanupError)}`;
              }
            }
            if (isCurrent()) {
              setNotice($(`#operationsNotice-${CSS.escape(tournamentId)}`), message, 'error');
            }
          }
        });
      });
    });
  } catch (err) {
    if (isCurrent()) root.innerHTML = note(appErrorMessage(err), 'error');
  }
}

async function renderOwner(successMessage?: string): Promise<void> {
  const isCurrent = beginPageRender('owner');
  const root = $('#pageContent');
  const client = supabase;
  if (!root || !client || !isCurrent()) return;
  if (successMessage) showToast(successMessage);
  if (userData?.role !== 'owner') {
    if (isCurrent()) root.innerHTML = '<div class="panel">Owner access only.</div>';
    return;
  }

  if (isCurrent()) {
    root.innerHTML = '<h2>OWNER DASHBOARD</h2><div class="panel">Loading account management…</div>';
  }
  try {
    const [adminsResult, applicationsResult] = await Promise.all([
      client.from('profiles').select('id, display_name, email').eq('role', 'admin').limit(100),
      client.from('host_applications').select('*').eq('status', 'pending').limit(50)
    ]);
    if (adminsResult.error) throw adminsResult.error;
    if (applicationsResult.error) throw applicationsResult.error;
    if (!isCurrent()) return;
    const admins = adminsResult.data;
    const applications = applicationsResult.data;

    root.innerHTML = `
      ${successMessage ? note(successMessage, 'ok') : ''}
      <h2>OWNER DASHBOARD</h2>
      <p class="muted">Create admin login accounts and manage who has access to the Admin Dashboard.</p>
      <section class="panel">
        <h3>Create an admin account</h3>
        <p class="muted small">Use the admin's email as their login name. Share the password with them privately; never reuse your own password.</p>
        <form id="createAdminForm" class="formgrid">
          <div class="field"><label>Admin username</label><input name="username" minlength="2" maxlength="40" required></div>
          <div class="field"><label>Admin email (login)</label><input name="email" type="email" autocomplete="email" required></div>
          <div class="field"><label>Initial password</label><input name="password" type="password" minlength="8" maxlength="72" autocomplete="new-password" required></div>
          <div class="field full"><div id="createAdminNotice"></div><button type="submit" class="primary">Create admin account</button></div>
        </form>
      </section>
      <h3>Pending host applications (${applications.length})</h3>
      <section class="panel">
        ${
          applications.length
            ? applications.map((application) => `
                <div class="rowitem">
                  <div><strong>${esc(application.host_name)}</strong><div class="muted small">${esc(application.email)} · ${applicationWhatsAppLink(application.phone)}<br>${esc(application.about)}${applicationChannelLink(application.youtube_url, 'YouTube channel')}${applicationChannelLink(application.instagram_url, 'Instagram channel')}</div></div>
                  <div class="row-actions">
                    <button type="button" class="primary" data-approve-id="${esc(application.id)}">Approve</button>
                    <button type="button" class="danger" data-reject-id="${esc(application.id)}">Reject</button>
                  </div>
                </div>
              `).join('')
            : '<p class="muted">No pending applications.</p>'
        }
      </section>
      <h3>Admin accounts (${admins.length})</h3>
      <section class="panel">
        ${
          admins.length
            ? admins.map((admin) => `
                <div class="rowitem">
                  <div><strong>${esc(admin.display_name || admin.email)}</strong><div class="muted small">${esc(admin.email)}</div></div>
                  <button type="button" class="danger" data-revoke-admin="${esc(admin.id)}">Remove admin access</button>
                </div>
              `).join('')
            : '<p class="muted">No admin accounts created yet.</p>'
        }
      </section>
    `;

    const form = $<HTMLFormElement>('#createAdminForm');
    form?.addEventListener('submit', async (event) => {
      if (!isCurrent()) return;
      event.preventDefault();
      const values = new FormData(form);
      const submitBtn = form.querySelector<HTMLButtonElement>('button[type="submit"]');
      const password = String(values.get('password') || '');
      await withButtonLoading(submitBtn, 'Creating account...', async () => {
        try {
          const { error } = await client.functions.invoke('create-admin', {
            body: {
              username: String(values.get('username') || '').trim(),
              email: String(values.get('email') || '').trim(),
              password
            }
          });
          if (error) throw error;
          if (!isCurrent()) return;
          await renderOwner('Admin account created. The admin can now sign in with that email and password.');
        } catch (err) {
          const message = await adminCreationErrorMessage(err);
          if (isCurrent()) setNotice($('#createAdminNotice'), message, 'error');
        } finally {
          if (isCurrent()) form.reset();
        }
      });
    });

    $$<HTMLButtonElement>('[data-revoke-admin]').forEach((button) => {
      button.onclick = async () => {
        if (!isCurrent()) return;
        const userId = button.dataset.revokeAdmin;
        if (!userId || !confirm('Remove admin access from this account?')) return;
        await withButtonLoading(button, 'Removing...', async () => {
          try {
            const { error } = await client.rpc('set_admin_access', {
              p_target_user_id: userId,
              p_enabled: false
            });
            if (error) throw error;
            if (!isCurrent()) return;
            showToast('Admin access removed.');
            await renderOwner();
          } catch (err) {
            if (isCurrent()) showToast(appErrorMessage(err), 'error');
          }
        });
      };
    });
  } catch (err) {
    if (isCurrent()) root.innerHTML = note(appErrorMessage(err), 'error');
  }
}

async function renderCurrentStaffDashboard(isCurrent: ViewGuard): Promise<void> {
  if (!isCurrent()) return;
  if (activePage === 'owner') await renderOwner();
  else if (activePage === 'admin') await renderAdmin();
}

function navigate(page: PageName): void {
  if (navigationTransitionTimer) {
    window.clearTimeout(navigationTransitionTimer);
    navigationTransitionTimer = null;
    $('#homePage')?.classList.remove('page-view-leaving', 'page-view-entering');
    $('#appPage')?.classList.remove('page-view-leaving', 'page-view-entering');
  }

  const renderPage = (): void => {
    pageRenderGeneration += 1;
    if (page !== 'mybookings') {
      if (myBookingsRefreshTimer) {
        clearTimeout(myBookingsRefreshTimer);
        myBookingsRefreshTimer = null;
      }
      clearMyBookingsCountdown();
    }
    activePage = page;
    $('#homePage')?.classList.toggle('hidden', page !== 'home');
    $('#appPage')?.classList.toggle('hidden', page === 'home');
    $$('[data-page]').forEach((btn) => btn.classList.toggle('active', btn.dataset.page === page));
    window.scrollTo({
      top: 0,
      behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth'
    });

    if (page === 'home') return;

    if (!currentUser) {
      const root = $('#pageContent');
      if (root) {
        root.innerHTML = `
          <div class="panel">
            <h2>Login required</h2>
            <p class="muted">${
              page === 'mybookings'
                ? 'Register or sign in to view your bookings. Reservations are saved to your account and will be here whenever you return.'
                : 'Sign in to access this section.'
            }</p>
            <button type="button" class="primary" id="loginPromptBtn">Login / Register</button>
          </div>
        `;
        const loginPromptBtn = $('#loginPromptBtn');
        if (loginPromptBtn) loginPromptBtn.onclick = () => openAuth('login');
      }
      return;
    }

    if (page === 'admin' && (!userData || !['admin', 'owner'].includes(userData.role))) {
      const root = $('#pageContent');
      if (root) root.innerHTML = '<div class="panel">Administrator access only.</div>';
      return;
    }
    if (page === 'owner' && userData?.role !== 'owner') {
      const root = $('#pageContent');
      if (root) root.innerHTML = '<div class="panel">Owner access only.</div>';
      return;
    }

    if (page === 'mybookings') void renderMyBookings();
    if (page === 'host') renderHost();
    if (page === 'admin') void renderAdmin();
    if (page === 'owner') void renderOwner();
  };

  if (
    page === activePage ||
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  ) {
    renderPage();
    return;
  }

  const currentView = activePage === 'home' ? $('#homePage') : $('#appPage');
  if (!currentView || currentView.classList.contains('hidden')) {
    renderPage();
    return;
  }

  currentView.classList.add('page-view-leaving');
  navigationTransitionTimer = window.setTimeout(() => {
    navigationTransitionTimer = null;
    currentView.classList.remove('page-view-leaving');
    renderPage();
    const nextView = page === 'home' ? $('#homePage') : $('#appPage');
    if (!nextView) return;
    nextView.classList.add('page-view-entering');
    nextView.addEventListener(
      'animationend',
      (event) => {
        if (event.target === nextView) nextView.classList.remove('page-view-entering');
      },
      { once: true }
    );
  }, 160);
}

function observeScrollReveals(root: ParentNode = document): void {
  const elements = root.querySelectorAll<HTMLElement>(
    '.scroll-reveal:not([data-reveal-initialized])'
  );
  if (!('IntersectionObserver' in window)) {
    elements.forEach((element) => element.classList.add('is-visible'));
    return;
  }

  if (!scrollRevealObserver) {
    scrollRevealObserver = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          entry.target.classList.toggle('is-visible', entry.isIntersecting);
        });
      },
      { threshold: 0.12, rootMargin: '0px 0px -24px 0px' }
    );
  }

  elements.forEach((element) => {
    element.dataset.revealInitialized = 'true';
    scrollRevealObserver?.observe(element);
  });
}

function initScrollReveals(): void {
  observeScrollReveals();
  const pageContent = $('#pageContent');
  if (!pageContent) return;

  const observePageSections = (): void => {
    Array.from(pageContent.children).forEach((child) => {
      if (child instanceof HTMLElement) child.classList.add('scroll-reveal');
    });
    observeScrollReveals(pageContent);
  };

  new MutationObserver(observePageSections).observe(pageContent, { childList: true });
  observePageSections();
}

function bindEvents(): void {
  const modalClose = $('#modalClose');
  if (modalClose) modalClose.onclick = dismissModal;

  $('#modal')?.addEventListener('click', (e) => {
    if ((e.target as HTMLElement | null)?.id === 'modal') dismissModal();
  });

  const brand = $('.brand');
  if (brand) brand.onclick = () => navigate('home');

  $$('[data-filter]').forEach((btn) => {
    btn.onclick = () => {
      $$('[data-filter]').forEach((x) => x.classList.toggle('active', x === btn));
      filter = (btn.dataset.filter as GameFilter) || 'All';
      renderTournaments();
      if (btn.classList.contains('game-tile')) {
        $('#tournaments')?.scrollIntoView();
      }
    };
  });

  $$('[data-event-filter]').forEach((btn) => {
    btn.onclick = () => {
      $$('[data-event-filter]').forEach((item) => item.classList.toggle('active', item === btn));
      const selected = btn.dataset.eventFilter;
      eventFilter = selected === 'scrim' || selected === 'tournament' ? selected : 'all';
      renderTournaments();
    };
  });

  $$('[data-page]').forEach((btn) => {
    btn.onclick = () => navigate((btn.dataset.page as PageName) || 'home');
  });

  const exploreBtn = $('#exploreBtn');
  if (exploreBtn) {
    exploreBtn.onclick = () => {
      $('#tournaments')?.scrollIntoView();
    };
  }

  const hostCta = $('#hostCta');
  const heroHost = $('#heroHost');
  if (hostCta) hostCta.onclick = () => navigate('host');
  if (heroHost) heroHost.onclick = () => navigate('host');

  const authBtn = $('#authBtn');
  if (authBtn) {
    authBtn.onclick = () => {
      if (!currentUser) {
        openAuth('login');
        return;
      }
      const menu = $('#accountMenu');
      setAccountMenuOpen(Boolean(menu?.classList.contains('hidden')));
    };
  }

  $('#profileBookings')?.addEventListener('click', () => {
    setAccountMenuOpen(false);
    navigate('mybookings');
  });
  $('#profileEditName')?.addEventListener('click', () => {
    setAccountMenuOpen(false);
    openDisplayNameEditor();
  });
  $('#profileHost')?.addEventListener('click', () => {
    setAccountMenuOpen(false);
    navigate('host');
  });
  $('#profileAdmin')?.addEventListener('click', () => {
    setAccountMenuOpen(false);
    navigate('admin');
  });
  $('#profileOwner')?.addEventListener('click', () => {
    setAccountMenuOpen(false);
    navigate('owner');
  });
  $('#profileLogout')?.addEventListener('click', () => {
    setAccountMenuOpen(false);
    void signOut();
  });

  document.addEventListener('click', (event) => {
    const wrap = $('#accountMenuWrap');
    if (wrap && event.target instanceof Node && !wrap.contains(event.target)) {
      setAccountMenuOpen(false);
    }
  });
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    const menu = $('#accountMenu');
    if (!menu || menu.classList.contains('hidden')) return;
    setAccountMenuOpen(false);
    $('#authBtn')?.focus();
  });

  const menuBtn = $('#menuBtn');
  if (menuBtn) {
    menuBtn.onclick = () => {
      const isAdmin = Boolean(userData && ['admin', 'owner'].includes(userData.role));
      const isOwner = userData?.role === 'owner';
      showModal(
        'Navigation',
        `
          <div class="actions" style="flex-direction:column">
            <button type="button" class="secondary" data-mobile-nav="home">Explore</button>
            <button type="button" class="secondary" data-mobile-nav="mybookings">My bookings</button>
            <button type="button" class="secondary" data-mobile-nav="host">Host</button>
            ${isAdmin ? '<button type="button" class="secondary" data-mobile-nav="admin">Admin</button>' : ''}
            ${isOwner ? '<button type="button" class="secondary" data-mobile-nav="owner">Owner</button>' : ''}
          </div>
        `
      );
      $$('[data-mobile-nav]').forEach((btn) => {
        btn.onclick = () => {
          dismissModal();
          navigate((btn.dataset.mobileNav as PageName) || 'home');
        };
      });
    };
  }

  $('#hostGrid')?.addEventListener('click', (event) => {
    const button = (event.target as HTMLElement | null)?.closest<HTMLButtonElement>('[data-host-id]');
    if (button?.dataset.hostId) void openHostDetails(button.dataset.hostId);
  });

  $('#tournamentGrid')?.addEventListener('click', (event) => {
    const target = event.target as HTMLElement | null;
    const hostButton = target?.closest<HTMLButtonElement>('[data-host-id]');
    if (hostButton?.dataset.hostId) {
      void openHostDetails(hostButton.dataset.hostId);
      return;
    }
    const dateButton = target?.closest<HTMLButtonElement>('[data-event-date-id]');
    if (dateButton?.dataset.eventDateId) void openEventDetails(dateButton.dataset.eventDateId);
  });

  $('#pageContent')?.addEventListener('click', async (e) => {
    const target = e.target as HTMLElement | null;
    if (!target) return;

    const eventDateButton = target.closest<HTMLButtonElement>('[data-event-date-id]');
    if (eventDateButton?.dataset.eventDateId) {
      void openEventDetails(eventDateButton.dataset.eventDateId);
      return;
    }

    const approveBtn = target.closest<HTMLButtonElement>('[data-approve-id]');
    const approveId = approveBtn?.dataset.approveId;
    if (approveBtn && approveId) {
      const isCurrent = capturePageGuard();
      if (!isCurrent()) return;
      await withButtonLoading(approveBtn, 'Approving...', async () => {
        try {
          if (!supabase) throw new Error('Supabase is not configured.');
          const { error } = await supabase.rpc('review_host_application', {
            p_application_id: approveId,
            p_status: 'approved'
          });
          if (error) throw error;
          if (!isCurrent()) return;
          showToast('Host application approved.');
          await renderCurrentStaffDashboard(isCurrent);
        } catch (err) {
          if (isCurrent()) showToast(appErrorMessage(err), 'error');
        }
      });
      return;
    }

    const rejectBtn = target.closest<HTMLButtonElement>('[data-reject-id]');
    const rejectId = rejectBtn?.dataset.rejectId;
    if (rejectBtn && rejectId) {
      if (!confirm('Reject this host application?')) return;
      const isCurrent = capturePageGuard();
      if (!isCurrent()) return;
      await withButtonLoading(rejectBtn, 'Rejecting...', async () => {
        try {
          if (!supabase) throw new Error('Supabase is not configured.');
          const { error } = await supabase.rpc('review_host_application', {
            p_application_id: rejectId,
            p_status: 'rejected'
          });
          if (error) throw error;
          if (!isCurrent()) return;
          showToast('Host application rejected.', 'info');
          await renderCurrentStaffDashboard(isCurrent);
        } catch (err) {
          if (isCurrent()) showToast(appErrorMessage(err), 'error');
        }
      });
      return;
    }

    const paymentBtn = target.closest<HTMLButtonElement>('[data-booking-payment]');
    const bookingId = paymentBtn?.dataset.bookingPayment;
    const paymentStatus = paymentBtn?.dataset.paymentStatus;
    if (paymentBtn && bookingId && (paymentStatus === 'paid' || paymentStatus === 'unpaid')) {
      const isCurrent = capturePageGuard();
      if (!isCurrent()) return;
      await withButtonLoading(paymentBtn, 'Updating...', async () => {
        try {
          if (!supabase) throw new Error('Supabase is not configured.');
          const { error } = await supabase.rpc('set_booking_payment_status', {
            p_booking_id: bookingId,
            p_payment_status: paymentStatus
          });
          if (error) throw error;
          if (!isCurrent()) return;
          showToast(
            paymentStatus === 'paid' ? 'Payment marked as paid.' : 'Payment marked as unpaid.'
          );
          await renderAdmin();
        } catch (err) {
          if (isCurrent()) showToast(appErrorMessage(err), 'error');
        }
      });
      return;
    }

    const closeBtn = target.closest<HTMLButtonElement>('[data-close-id]');
    const closeId = closeBtn?.dataset.closeId;
    if (closeBtn && closeId) {
      if (!confirm('Close this tournament?')) return;
      const isCurrent = capturePageGuard();
      if (!isCurrent()) return;
      await withButtonLoading(closeBtn, 'Closing...', async () => {
        try {
          if (!supabase) throw new Error('Supabase is not configured.');
          const { error } = await supabase.rpc('set_tournament_status', {
            p_tournament_id: closeId,
            p_status: 'closed'
          });
          if (error) throw error;
          if (!isCurrent()) return;
          showToast('Tournament closed.');
          await renderAdmin();
          await loadTournaments();
        } catch (err) {
          if (isCurrent()) showToast(appErrorMessage(err), 'error');
        }
      });
      return;
    }

    const reopenBtn = target.closest<HTMLButtonElement>('[data-reopen-id]');
    const reopenId = reopenBtn?.dataset.reopenId;
    if (reopenBtn && reopenId) {
      const isCurrent = capturePageGuard();
      if (!isCurrent()) return;
      await withButtonLoading(reopenBtn, 'Reopening...', async () => {
        try {
          if (!supabase) throw new Error('Supabase is not configured.');
          const { error } = await supabase.rpc('set_tournament_status', {
            p_tournament_id: reopenId,
            p_status: 'open'
          });
          if (error) throw error;
          if (!isCurrent()) return;
          showToast('Tournament reopened.');
          await renderAdmin();
          await loadTournaments();
        } catch (err) {
          if (isCurrent()) showToast(appErrorMessage(err), 'error');
        }
      });
    }
  });
}

function initSupabase(): void {
  if (!configured) {
    renderAuth();
    void loadPublicHostDirectory();
    void loadTournaments();
    return;
  }

  try {
    supabase = createClient<Database>(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true
      }
    });
    supabase.auth.onAuthStateChange((event, session) => {
      if (event === 'PASSWORD_RECOVERY') {
        window.setTimeout(openPasswordUpdate, 0);
      }

      const previousUserId = currentUser?.id || null;
      const previousRole = userData?.role || 'player';
      const requestGeneration = ++sessionGeneration;
      const user = session?.user || null;
      currentUser = user;
      if (previousUserId !== (user?.id || null)) userData = null;
      renderAuth();
      window.setTimeout(() => {
        void (async () => {
          if (user) await syncUserProfile(user, requestGeneration);
          if (sessionGeneration !== requestGeneration) return;
          renderAuth();
          await loadPublicHostDirectory();
          await loadTournaments();
          if (sessionGeneration !== requestGeneration) return;
          const effectiveRole = userData?.role || 'player';
          if (
            previousUserId !== (currentUser?.id || null) ||
            previousRole !== effectiveRole
          ) {
            navigate(activePage);
          }
          if (currentUser && pendingSlotBooking) {
            const pendingBooking = pendingSlotBooking;
            pendingSlotBooking = null;
            openTournamentSlotBooking(pendingBooking.tournament, pendingBooking.slotNumber);
          }
        })();
      }, 0);
    });
  } catch (err) {
    console.error('Supabase initialization failed:', err);
    renderAuth();
    void loadTournaments();
  }
}

function initIntro(): void {
  const intro = $('#intro');
  const startButton = $('#introStart');
  if (!(intro instanceof HTMLDivElement) || !(startButton instanceof HTMLButtonElement)) return;

  const backgroundElements = Array.from(document.body.children)
    .filter((element): element is HTMLElement => element instanceof HTMLElement && element !== intro)
    .map((element) => ({ element, wasInert: element.inert }));
  backgroundElements.forEach(({ element }) => {
    element.inert = true;
  });
  document.body.classList.add('intro-open');
  startButton.focus({ preventScroll: true });

  intro.addEventListener('keydown', (event) => {
    if (event.key === 'Tab') {
      event.preventDefault();
      startButton.focus();
    }
  });

  startButton.addEventListener('click', () => {
    startButton.disabled = true;
    const finish = (): void => {
      intro.remove();
      document.body.classList.remove('intro-open');
      backgroundElements.forEach(({ element, wasInert }) => {
        element.inert = wasInert;
      });
    };

    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      finish();
      return;
    }

    intro.classList.add('is-closing');
    const fallbackTimer = window.setTimeout(finish, 1000);

    intro.addEventListener('animationend', (event) => {
      if (event.target !== intro || event.animationName !== 'introReveal') return;
      window.clearTimeout(fallbackTimer);
      finish();
    });
  });
}

const yearEl = $('#year');
if (yearEl) yearEl.textContent = String(new Date().getFullYear());
initIntro();
bindEvents();
initScrollReveals();
initSupabase();
