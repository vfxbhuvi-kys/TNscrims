import { createClient, type SupabaseClient, type User } from '@supabase/supabase-js';
import { SUPABASE_PUBLISHABLE_KEY, SUPABASE_URL } from './supabase-config.js';
import type {
  Database,
  GameFilter,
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
  withButtonLoading
} from './utils.js';

let supabase: SupabaseClient<Database> | null = null;
let currentUser: User | null = null;
let userData: UserProfile | null = null;
let allTournaments: Tournament[] = [];
let filter: GameFilter = 'All';
let activePage: PageName = 'home';
let myBookingsRefreshTimer: ReturnType<typeof setTimeout> | null = null;
let sessionGeneration = 0;
let pageRenderGeneration = 0;
let tournamentLoadError: string | null = null;

const PAYMENT_QR_BUCKET = 'payment-qr';
const PAYMENT_QR_MAX_BYTES = 5 * 1024 * 1024;
const ROOM_CODE_RELEASE_WINDOW_MS = 10 * 60 * 1000;

const configured = Boolean(SUPABASE_URL && SUPABASE_PUBLISHABLE_KEY);

type ViewGuard = () => boolean;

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
  if (isSupabaseSchemaError(err)) {
    const code = getSupabaseErrorCode(err);
    return `Supabase reported a schema error${code ? ` (${code})` : ''}. Refresh this page; if it continues, confirm the latest migrations were applied to this project. Details: ${getErrorMessage(err)}`;
  }
  return getErrorMessage(err);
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
  } catch (err) {
    alert(appErrorMessage(err));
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
        hostName: data.host_name || ''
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
    if (userLabel) userLabel.textContent = 'Preview mode';
    if (adminNav) adminNav.classList.add('hidden');
    accountMenu?.classList.add('hidden');
    return;
  }

  const isLoggedIn = Boolean(currentUser);
  const displayName = getDisplayName();
  const initial = isLoggedIn ? getProfileInitial(displayName) : '👤';
  if (authBtn) {
    authBtn.title = isLoggedIn ? 'Open account menu' : 'Login or register';
    authBtn.setAttribute(
      'aria-label',
      isLoggedIn ? `Account menu for ${displayName}` : 'Login or register'
    );
  }
  if (profileInitial) profileInitial.textContent = initial;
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
  }
  if (adminNav) {
    adminNav.classList.toggle('hidden', !(userData && ['admin', 'owner'].includes(userData.role)));
  }
  profileAdmin?.classList.toggle('hidden', !(userData && ['admin', 'owner'].includes(userData.role)));
  const ownerNav = $('#ownerNav');
  if (ownerNav) ownerNav.classList.toggle('hidden', userData?.role !== 'owner');
  profileOwner?.classList.toggle('hidden', userData?.role !== 'owner');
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
    `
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
        } else {
          const { error } = await supabase!.auth.signInWithPassword({ email, password });
          if (error) throw error;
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

function renderTournaments(): void {
  const list = allTournaments.filter((t) => filter === 'All' || t.game === filter);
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
  if (pubgCount) pubgCount.textContent = `${pubgOpen} live ${pubgOpen === 1 ? 'scrim' : 'scrims'}`;
  if (ffCount) ffCount.textContent = `${ffOpen} live ${ffOpen === 1 ? 'scrim' : 'scrims'}`;

  const grid = $('#tournamentGrid');
  if (!grid) return;

  if (tournamentLoadError) {
    grid.innerHTML = note(tournamentLoadError, 'error');
    return;
  }

  if (!list.length) {
    grid.innerHTML =
      '<div class="empty">No scrims found for this filter. Check back soon or host your own tournament.</div>';
    return;
  }

  grid.innerHTML = list
    .map(
      (t) => `
        <article class="card">
          <div class="cardtop">
            <span class="game">${esc(t.game || 'ESPORTS').toUpperCase()}</span>
            <span class="status ${t.status === 'full' ? 'full' : ''}">${esc(t.status || 'open')}</span>
          </div>
          <h3>${esc(t.title)}</h3>
          <div class="muted small">Hosted by ${esc(t.hostName || 'Community host')}</div>
          <div class="meta">
            <div><small>MODE / MAP</small><strong>${esc(t.mode || 'Squad')} · ${esc(t.map || 'TBA')}</strong></div>
            <div><small>START TIME</small><strong>${esc(dateFmt(t.startAt))}</strong></div>
            <div><small>ENTRY FEE</small><strong>${t.entryFee === 0 ? 'Free' : money(t.entryFee)}</strong></div>
            <div><small>PRIZE POOL</small><strong>${money(t.prizePool)}</strong></div>
            <div><small>TEAMS</small><strong>${Number(t.bookedTeams || 0)} / ${Number(t.maxTeams || 0)}</strong></div>
            <div><small>PER TEAM</small><strong>${Number(t.playersPerTeam || 4)} players</strong></div>
          </div>
          <div class="cardfoot">
            <span class="price">${t.status === 'full' ? 'SLOTS FULL' : t.entryFee === 0 ? 'Free entry' : `${money(t.entryFee)} entry`}</span>
            <button
              type="button"
              class="primary"
              data-book-id="${esc(t.id)}"
              ${t.status === 'full' ? 'disabled' : ''}
            >
              Book slot
            </button>
          </div>
        </article>
      `
    )
    .join('');
}

function bookTournament(id: string): void {
  if (!currentUser) {
    openAuth('login');
    return;
  }

  const tournament = allTournaments.find((t) => t.id === id);
  if (!tournament) return;

  showModal(
    'Book your team',
    `
      <p class="muted">${esc(tournament.title)} · ${tournament.entryFee === 0 ? 'Free entry' : `${money(tournament.entryFee)} entry fee`}</p>
      <form id="bookForm">
        ${
          tournament.rules.trim()
            ? `<section class="booking-rules">
                <h3>Scrim rules</h3>
                <div>${esc(tournament.rules).replace(/\n/g, '<br>')}</div>
                <label class="rules-ack"><input name="acceptRules" type="checkbox" required> I have read and agree to these rules.</label>
              </section>`
            : ''
        }
        <div class="field">
          <label>Team name</label>
          <input name="teamName" maxlength="40" required>
        </div>
        <div class="field" style="margin-top:12px">
          <label>In-game team / leader ID</label>
          <input name="gameId" maxlength="40" required>
        </div>
        <div id="bookError"></div>
        <button type="submit" class="primary" style="width:100%;margin-top:15px">Confirm booking</button>
      </form>
      <p class="muted small">
        Booking is confirmed only after the database accepts it. Room details appear in My Bookings 10 minutes before the scrim.
      </p>
    `
  );

  const form = $<HTMLFormElement>('#bookForm');
  if (!form) return;

  form.onsubmit = async (e) => {
    e.preventDefault();
    const submitBtn = form.querySelector<HTMLButtonElement>('button[type="submit"]');
    const formData = new FormData(form);

    await withButtonLoading(submitBtn, 'Booking...', async () => {
      try {
        if (!supabase) throw new Error('Supabase is not configured.');
        const { data: bookingId, error } = await supabase.rpc('create_booking', {
          p_tournament_id: id,
          p_team_name: String(formData.get('teamName') || '').trim(),
          p_game_id: String(formData.get('gameId') || '').trim()
        });
        if (error) throw error;
        setNotice($('#bookError'), `Booking confirmed. Booking ID: ${bookingId}`, 'ok');
        form.reset();
        if (submitBtn) {
          submitBtn.disabled = true;
          submitBtn.textContent = 'Booked';
        }
        await loadTournaments();
      } catch (err) {
        setNotice($('#bookError'), appErrorMessage(err), 'error');
      }
    });
  };
}

async function renderMyBookings(): Promise<void> {
  const isCurrent = beginPageRender('mybookings');
  const root = $('#pageContent');
  const client = supabase;
  const userId = currentUser?.id;
  if (!root || !client || !userId || !isCurrent()) return;
  if (myBookingsRefreshTimer) clearTimeout(myBookingsRefreshTimer);
  myBookingsRefreshTimer = null;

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
      root.innerHTML =
        '<h2>MY BOOKINGS</h2><div class="panel muted">You have no bookings yet. Explore scrims to reserve a slot.</div>';
      return;
    }

    const tournamentIds = data.map((booking) => booking.tournament_id);
    const [scheduleResult, operationsResult, roomDetailsResult] = await Promise.all([
      client.from('tournaments').select('id,start_at').in('id', tournamentIds),
      client
        .from('tournament_operations')
        .select('tournament_id,payment_instructions,payment_qr_path')
        .in('tournament_id', tournamentIds),
      client
        .from('tournament_room_details')
        .select('tournament_id,room_id,room_password')
        .in('tournament_id', tournamentIds)
    ]);
    if (scheduleResult.error) throw scheduleResult.error;
    if (operationsResult.error) throw operationsResult.error;
    if (roomDetailsResult.error) throw roomDetailsResult.error;
    if (!isCurrent()) return;
    const schedules = new Map(scheduleResult.data.map((item) => [item.id, item.start_at]));
    const operations = new Map(operationsResult.data.map((item) => [item.tournament_id, item]));
    const roomDetails = new Map(roomDetailsResult.data.map((item) => [item.tournament_id, item]));

    const paymentQrUrls = new Map<string, string>();
    await Promise.all(
      data
        .filter((booking) => booking.entry_fee > 0)
        .map(async (booking) => {
          const path = operations.get(booking.tournament_id)?.payment_qr_path;
          if (!path) return;
          const { data: signedUrl, error } = await client.storage
            .from(PAYMENT_QR_BUCKET)
            .createSignedUrl(path, 3600);
          if (error) throw error;
          paymentQrUrls.set(booking.tournament_id, signedUrl.signedUrl);
        })
    );
    if (!isCurrent()) return;

    const now = Date.now();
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

    if (!isCurrent()) return;
    root.innerHTML = '<h2>MY BOOKINGS</h2>' + data.map((booking) => {
      const details = operations.get(booking.tournament_id);
      const room = roomDetails.get(booking.tournament_id);
      const isFree = booking.entry_fee === 0;
      const qrUrl = isFree ? '' : paymentQrUrls.get(booking.tournament_id) || '';
      return `
        <section class="panel">
          <div class="rowitem">
            <div>
              <strong>${esc(booking.tournament_title || 'Tournament booking')}</strong>
              <div class="muted small">${esc(booking.team_name)} · ${esc(dateFmt(booking.created_at))}</div>
            </div>
            <span class="status">${isFree ? 'Free' : esc(booking.payment_status)}</span>
          </div>
          ${
            isFree
              ? '<p>No payment is needed for this scrim.</p>'
              : `<p>Payment: ${booking.payment_status === 'paid' ? 'Paid' : 'Awaiting admin confirmation'}</p>
                ${
                  qrUrl
                    ? `<div class="payment-qr"><img class="payment-qr-image" src="${esc(qrUrl)}" alt="Payment QR code for ${esc(booking.tournament_title || 'this scrim')}"></div>`
                    : '<p class="muted small">The admin has not uploaded a payment QR image yet.</p>'
                }
                ${details?.payment_instructions ? `<p class="payment-instructions">${esc(details.payment_instructions)}</p>` : ''}`
          }
          ${
            room?.room_id || room?.room_password
              ? `<div class="notice"><strong>Room ID:</strong> ${esc(room.room_id || 'Not set')}<br><strong>Room password:</strong> ${esc(room.room_password || 'Not set')}</div>`
              : `<p class="muted small">${
                  isFree
                    ? 'Room ID and password will appear here 10 minutes before the scrim.'
                    : booking.payment_status === 'paid'
                      ? 'Room ID and password will appear here 10 minutes before the scrim.'
                      : 'Room ID and password will appear here after the admin confirms payment and 10 minutes before the scrim.'
                }</p>`
          }
        </section>
      `;
    }).join('');
  } catch (err) {
    if (isCurrent()) {
      root.innerHTML = `<div class="panel">${note(appErrorMessage(err), 'error')}</div>`;
    }
  }
}

function renderHost(): void {
  const root = $('#pageContent');
  if (!root) return;

  const approved = Boolean(userData && ['host', 'admin', 'owner'].includes(userData.role));

  root.innerHTML = `
    <div class="sectionhead">
      <div>
        <div class="eyebrow">Build your lobby</div>
        <h2>HOST DASHBOARD</h2>
        <p class="muted">Create and manage competitive rooms for your community.</p>
      </div>
    </div>
    ${
      approved
        ? `
          <div class="panel">
            <h3>Create a tournament</h3>
            <form id="createTournament" class="formgrid">
              <div class="field">
                <label>Tournament name</label>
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
                <label>Maximum teams</label>
                <input name="maxTeams" type="number" min="2" max="100" value="25" required>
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
                <div id="createError"></div>
                <button type="submit" class="primary">Publish tournament</button>
              </div>
            </form>
          </div>
        `
        : `
          <div class="panel">
            <h3>Become a host</h3>
            <p class="muted">
              Submit your host application. An administrator must approve it before you can publish tournaments.
            </p>
            <form id="hostApply" class="formgrid">
              <div class="field">
                <label>Display / organization name</label>
                <input name="hostName" maxlength="50" required>
              </div>
              <div class="field">
                <label>Contact number</label>
                <input name="phone" maxlength="20" required>
              </div>
              <div class="field full">
                <label>Why do you want to host?</label>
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

  if (approved) {
    const form = $<HTMLFormElement>('#createTournament');
    if (!form) return;

    form.onsubmit = async (e) => {
      e.preventDefault();
      const submitBtn = form.querySelector<HTMLButtonElement>('button[type="submit"]');
      const formData = new FormData(form);

      await withButtonLoading(submitBtn, 'Publishing...', async () => {
        try {
          const startAt = new Date(String(formData.get('startAt') || ''));
          if (Number.isNaN(startAt.getTime()) || startAt <= new Date()) {
            throw new Error('Choose a future start time.');
          }
          if (!supabase) throw new Error('Supabase is not configured.');
          const { error } = await supabase.rpc('create_tournament', {
            p_title: String(formData.get('title') || '').trim(),
            p_game: String(formData.get('game') || '') as Tournament['game'],
            p_mode: String(formData.get('mode') || ''),
            p_map: String(formData.get('map') || '').trim(),
            p_entry_fee: Number(formData.get('entryFee')),
            p_prize_pool: Number(formData.get('prizePool')),
            p_max_teams: Number(formData.get('maxTeams')),
            p_players_per_team: Number(formData.get('playersPerTeam')),
            p_start_at: startAt.toISOString(),
            p_rules: String(formData.get('rules') || '')
          });
          if (error) throw error;
          setNotice($('#createError'), 'Tournament published successfully.', 'ok');
          form.reset();
          await loadTournaments();
        } catch (err) {
          setNotice($('#createError'), appErrorMessage(err), 'error');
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
            status: 'pending'
          });
          if (error) throw error;
          setNotice($('#hostError'), 'Application submitted. You will be notified after review.', 'ok');
          form.reset();
        } catch (err) {
          setNotice($('#hostError'), appErrorMessage(err), 'error');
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
    if (!isCurrent()) return;

    root.innerHTML = `
      ${notice ? note(notice.message, notice.kind) : ''}
      <h2>ADMIN DASHBOARD</h2>
      <p class="muted">Create scrims, manage payment and room details, and update booking payment status.</p>
      <section class="panel">
        <h3>Create a scrim / tournament</h3>
        <form id="adminCreateTournament" class="formgrid">
          <div class="field"><label>Tournament name</label><input name="title" maxlength="70" required></div>
          <div class="field"><label>Game</label><select name="game"><option>PUBG Mobile</option><option>Free Fire</option></select></div>
          <div class="field"><label>Mode</label><input name="mode" value="Squad TPP" maxlength="40" required></div>
          <div class="field"><label>Map</label><input name="map" value="Erangel" maxlength="60" required></div>
          <div class="field"><label>Entry fee (₹; 0 = free)</label><input name="entryFee" type="number" min="0" max="100000" value="0" required></div>
          <div class="field"><label>Prize pool (₹)</label><input name="prizePool" type="number" min="0" max="10000000" value="0" required></div>
          <div class="field"><label>Maximum teams</label><input name="maxTeams" type="number" min="2" max="100" value="25" required></div>
          <div class="field"><label>Players per team</label><select name="playersPerTeam"><option value="4">4</option><option value="2">2</option><option value="1">1</option></select></div>
          <div class="field full"><label>Start date and time</label><input name="startAt" type="datetime-local" required></div>
          <div class="field full"><label>Rules / notes</label><textarea name="rules" rows="3" maxlength="2000"></textarea></div>
          <div class="field full"><div id="adminCreateNotice"></div><button type="submit" class="primary">Publish scrim</button></div>
        </form>
      </section>
      <h3>Manage tournaments (${tournaments.length})</h3>
        ${
          !tournaments.length
            ? '<div class="panel muted">No tournaments created yet.</div>'
            : tournaments
                .map((t) => {
                  const isClosed = ['closed', 'cancelled'].includes(t.status);
                  const details = operations.get(t.id);
                  const room = roomDetails.get(t.id);
                  const paymentQrUrl = paymentQrUrls.get(t.id);
                  const tournamentBookings = bookingsByTournament.get(t.id) || [];
                  return `
                    <section class="panel">
                      <div class="rowitem">
                        <div><strong>${esc(t.title)}</strong><div class="muted small">${esc(t.game)} · ${esc(t.status)} · ${t.bookedTeams}/${t.maxTeams} teams</div></div>
                        <div class="row-actions">
                          ${isClosed ? `<button type="button" class="secondary" data-reopen-id="${esc(t.id)}">Reopen</button>` : `<button type="button" class="danger" data-close-id="${esc(t.id)}">Close</button>`}
                        </div>
                      </div>
                      <form class="formgrid" data-operations-form="${esc(t.id)}">
                        <div class="field full">
                          <label for="paymentQr-${esc(t.id)}">Payment QR image (PNG, JPG, or WebP; max 5 MB)</label>
                          <input id="paymentQr-${esc(t.id)}" name="paymentQr" type="file" accept="image/png,image/jpeg,image/webp">
                          <input name="currentPaymentQrPath" type="hidden" value="${esc(details?.payment_qr_path || '')}">
                          ${
                            paymentQrUrl
                              ? `<div class="payment-qr-current">
                                  <img class="payment-qr-image" src="${esc(paymentQrUrl)}" alt="Current payment QR code">
                                  <label class="remove-qr"><input name="removePaymentQr" type="checkbox"> Remove current QR image</label>
                                </div>`
                              : '<p class="muted small">No payment QR image uploaded.</p>'
                          }
                        </div>
                        <div class="field full"><label>Payment instructions</label><textarea name="paymentInstructions" rows="2" maxlength="2000">${esc(details?.payment_instructions || '')}</textarea></div>
                        <div class="field"><label>Room ID</label><input name="roomId" value="${esc(room?.room_id || '')}" maxlength="100"></div>
                        <div class="field"><label>Room password</label><input name="roomPassword" value="${esc(room?.room_password || '')}" maxlength="100" autocomplete="off"></div>
                        <div class="field full"><div id="operationsNotice-${esc(t.id)}"></div><button type="submit" class="primary">Save payment / room details</button></div>
                      </form>
                      <h4>Bookings (${tournamentBookings.length})</h4>
                      ${
                        tournamentBookings.length
                          ? tournamentBookings.map((booking) => `
                              <div class="rowitem">
                                <div><strong>${esc(booking.team_name)}</strong><div class="muted small">${esc(booking.player_email)} · ${esc(booking.game_id)} · ${esc(dateFmt(booking.created_at))}</div></div>
                                ${
                                  booking.entry_fee === 0
                                    ? '<span class="status">Free</span>'
                                    : `<button type="button" class="secondary" data-booking-payment="${esc(booking.id)}" data-payment-status="${booking.payment_status === 'paid' ? 'unpaid' : 'paid'}">Mark ${booking.payment_status === 'paid' ? 'unpaid' : 'paid'} · ${esc(booking.payment_status)}</button>`
                                }
                              </div>
                            `).join('')
                          : '<p class="muted small">No bookings yet.</p>'
                      }
                    </section>
                  `;
                })
                .join('')
        }
    `;

    const createForm = $<HTMLFormElement>('#adminCreateTournament');
    createForm?.addEventListener('submit', async (event) => {
      if (!isCurrent()) return;
      event.preventDefault();
      const submitBtn = createForm.querySelector<HTMLButtonElement>('button[type="submit"]');
      const values = new FormData(createForm);
      await withButtonLoading(submitBtn, 'Publishing...', async () => {
        try {
          const startAt = new Date(String(values.get('startAt') || ''));
          if (Number.isNaN(startAt.getTime()) || startAt <= new Date()) throw new Error('Choose a future start time.');
          const { error } = await client.rpc('create_tournament', {
            p_title: String(values.get('title') || '').trim(),
            p_game: String(values.get('game') || '') as Tournament['game'],
            p_mode: String(values.get('mode') || '').trim(),
            p_map: String(values.get('map') || '').trim(),
            p_entry_fee: Number(values.get('entryFee')),
            p_prize_pool: Number(values.get('prizePool')),
            p_max_teams: Number(values.get('maxTeams')),
            p_players_per_team: Number(values.get('playersPerTeam')),
            p_start_at: startAt.toISOString(),
            p_rules: String(values.get('rules') || '')
          });
          if (error) throw error;
          if (!isCurrent()) return;
          await loadTournaments();
          if (!isCurrent()) return;
          await renderAdmin({ message: 'Tournament published successfully.', kind: 'ok' });
        } catch (err) {
          if (isCurrent()) setNotice($('#adminCreateNotice'), appErrorMessage(err), 'error');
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
                  <div><strong>${esc(application.host_name)}</strong><div class="muted small">${esc(application.email)} · ${esc(application.phone)}<br>${esc(application.about)}</div></div>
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
            await renderOwner();
          } catch (err) {
            if (isCurrent()) alert(appErrorMessage(err));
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
  pageRenderGeneration += 1;
  if (page !== 'mybookings' && myBookingsRefreshTimer) {
    clearTimeout(myBookingsRefreshTimer);
    myBookingsRefreshTimer = null;
  }
  activePage = page;
  $('#homePage')?.classList.toggle('hidden', page !== 'home');
  $('#appPage')?.classList.toggle('hidden', page === 'home');
  $$('[data-page]').forEach((btn) => btn.classList.toggle('active', btn.dataset.page === page));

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
}

function bindEvents(): void {
  const modalClose = $('#modalClose');
  if (modalClose) modalClose.onclick = closeModal;

  $('#modal')?.addEventListener('click', (e) => {
    if ((e.target as HTMLElement | null)?.id === 'modal') closeModal();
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
          closeModal();
          navigate((btn.dataset.mobileNav as PageName) || 'home');
        };
      });
    };
  }

  $('#tournamentGrid')?.addEventListener('click', (e) => {
    const btn = (e.target as HTMLElement | null)?.closest<HTMLButtonElement>('[data-book-id]');
    if (btn && !btn.disabled && btn.dataset.bookId) {
      bookTournament(btn.dataset.bookId);
    }
  });

  $('#pageContent')?.addEventListener('click', async (e) => {
    const target = e.target as HTMLElement | null;
    if (!target) return;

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
          await renderCurrentStaffDashboard(isCurrent);
        } catch (err) {
          if (isCurrent()) alert(appErrorMessage(err));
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
          await renderCurrentStaffDashboard(isCurrent);
        } catch (err) {
          if (isCurrent()) alert(appErrorMessage(err));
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
          await renderAdmin();
        } catch (err) {
          if (isCurrent()) alert(appErrorMessage(err));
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
          await renderAdmin();
          await loadTournaments();
        } catch (err) {
          if (isCurrent()) alert(appErrorMessage(err));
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
          await renderAdmin();
          await loadTournaments();
        } catch (err) {
          if (isCurrent()) alert(appErrorMessage(err));
        }
      });
    }
  });
}

function initSupabase(): void {
  if (!configured) {
    renderAuth();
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
          await loadTournaments();
          if (sessionGeneration !== requestGeneration) return;
          const effectiveRole = userData?.role || 'player';
          if (
            previousUserId !== (currentUser?.id || null) ||
            previousRole !== effectiveRole
          ) {
            navigate(activePage);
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

const yearEl = $('#year');
if (yearEl) yearEl.textContent = String(new Date().getFullYear());
bindEvents();
initSupabase();
