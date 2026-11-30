import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS'
};

function respond(status: number, body: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' }
  });
}

Deno.serve(async (request: Request) => {
  if (request.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  if (request.method !== 'POST') return respond(405, { error: 'Method not allowed.' });

  const authorization = request.headers.get('Authorization');
  if (!authorization?.startsWith('Bearer ')) return respond(401, { error: 'Sign in as the owner.' });

  const url = Deno.env.get('SUPABASE_URL');
  const anonKey = Deno.env.get('SUPABASE_ANON_KEY');
  const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!url || !anonKey || !serviceRoleKey) {
    console.error('Admin creation function is missing Supabase environment variables.');
    return respond(500, { error: 'Admin account creation is not configured.' });
  }

  const token = authorization.slice('Bearer '.length);
  const authClient = createClient(url, anonKey);
  const { data: authData, error: authError } = await authClient.auth.getUser(token);
  if (authError || !authData.user) return respond(401, { error: 'Your session is invalid. Sign in again.' });

  const serviceClient = createClient(url, serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false }
  });
  const { data: profile, error: profileError } = await serviceClient
    .from('profiles')
    .select('role')
    .eq('id', authData.user.id)
    .maybeSingle();
  if (profileError) {
    console.error('Could not verify owner role:', profileError.message);
    return respond(500, { error: 'Could not verify owner access.' });
  }
  if (profile?.role !== 'owner') return respond(403, { error: 'Only the owner can create admin accounts.' });

  let payload: unknown;
  try {
    payload = await request.json();
  } catch {
    return respond(400, { error: 'Invalid request body.' });
  }
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
    return respond(400, { error: 'Invalid request body.' });
  }

  const credentials = payload as { username?: unknown; email?: unknown; password?: unknown };
  const username = typeof credentials.username === 'string' ? credentials.username.trim() : '';
  const email = typeof credentials.email === 'string' ? credentials.email.trim().toLowerCase() : '';
  const password = typeof credentials.password === 'string' ? credentials.password : '';
  if (username.length < 2 || username.length > 40) return respond(400, { error: 'Username must be 2 to 40 characters.' });
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return respond(400, { error: 'Enter a valid email address.' });
  if (password.length < 8 || password.length > 72) return respond(400, { error: 'Password must be 8 to 72 characters.' });

  const { data: created, error: createError } = await serviceClient.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
    user_metadata: { display_name: username }
  });
  if (createError) return respond(400, { error: createError.message });
  if (!created.user) return respond(500, { error: 'Supabase did not return the created account.' });

  const { data: assignedProfile, error: roleError } = await serviceClient
    .from('profiles')
    .update({ role: 'admin', display_name: username })
    .eq('id', created.user.id)
    .select('id')
    .maybeSingle();
  if (roleError || !assignedProfile) {
    const { error: rollbackError } = await serviceClient.auth.admin.deleteUser(created.user.id);
    if (rollbackError) {
      console.error('Failed to remove account after role assignment failed:', {
        createdUserId: created.user.id,
        error: rollbackError.message
      });
    }
    console.error(
      'Failed to assign admin role:',
      roleError?.message || 'No admin profile was updated.'
    );
    if (rollbackError) {
      return respond(500, {
        error: 'Admin role assignment failed and account cleanup is required. Contact support; do not retry.'
      });
    }
    return respond(500, { error: 'The account was not made an admin. Please try again.' });
  }

  return respond(201, { message: 'Admin account created.' });
});
