import { NextResponse } from 'next/server';
import { createHash, timingSafeEqual } from 'crypto';
import { supabase } from '@/lib/supabase';
import { getLeaderboardKey } from '@/lib/leaderboardKey';
import { assertHost } from '@/lib/host';

/**
 * Chat on the Live Leaderboard – for anyone with the secret ?k= link.
 * Chat users are separate from the competition: own table, own name + 4-digit PIN.
 *   GET    ?k=&after=<id>                       messages newer than id (or the latest 100)
 *   POST   ?k=  { action: 'register', name, pin }   → { user: { id, name } }
 *   POST   ?k=  { action: 'login',    pin }         → { user: { id, name } }  (PIN only, like the app)
 *   POST   ?k=  { action: 'send', userId, pin, body } → { message }
 *   DELETE ?k=&id=<id>   host only (x-host-pin)
 * Each chat user has their own PIN (login is PIN only), stored hashed; it is never sent back.
 */
type MsgRow = { id: number; user_id: number; name: string; body: string; created_at: string };
type UserRow = { id: number; name: string; pin_hash: string };

const MAX_LEN = 300;
const MIN_GAP_MS = 1000;

const err = (msg: string, status: number, extra: Record<string, unknown> = {}) => NextResponse.json({ error: msg, ...extra }, { status });
const notSetUp = (e: { code?: string; message?: string } | null) =>
  !!e && (e.code === '42P01' || e.code === 'PGRST205' || (/lb_chat_/.test(e.message || '') && /exist|find/i.test(e.message || '')));
/** 500 with the database's own code + message, so a setup problem can be read off the screen */
const serverError = (e: unknown) => {
  const x = (e || {}) as { code?: string; message?: string };
  const why = [x.code, x.message].filter(Boolean).join(': ').slice(0, 200);
  return err(why ? `Server error (${why})` : 'Server error', 500);
};
const notSetUpResponse = () => err('Chatten er ikke satt opp ennå (verten må kjøre 014_leaderboard_chat.sql i Supabase).', 503, { notSetUp: true });

/** Same PIN → same hash, so a user can be found by PIN alone (login is PIN only, so PINs are unique) */
const pinKey = (pin: string) => `p:${createHash('sha256').update(`gulmasse-lbchat:${pin}`).digest('hex')}`;
/** Older format: «salt:hash» per user (users created before PIN-only login) */
function legacyHash(pin: string, salt: string) {
  return `${salt}:${createHash('sha256').update(`gulmasse-lbchat:${salt}:${pin}`).digest('hex')}`;
}
function pinMatches(pin: string, stored: string) {
  const want = stored.startsWith('p:') ? pinKey(pin) : legacyHash(pin, stored.split(':')[0]);
  const a = Buffer.from(want);
  const b = Buffer.from(stored);
  return a.length === b.length && timingSafeEqual(a, b);
}
const cleanName = (s: unknown) => (typeof s === 'string' ? s.replace(/\s+/g, ' ').trim() : '');
const nameKey = (s: string) => s.toLowerCase();

async function keyOk(request: Request) {
  const k = new URL(request.url).searchParams.get('k') || '';
  const key = await getLeaderboardKey();
  return !!key && k === key;
}

async function findUser(by: { id?: number; name?: string; pin?: string }): Promise<{ user: UserRow | null; error: { code?: string; message?: string } | null }> {
  let q = supabase.from('lb_chat_users').select('id,name,pin_hash');
  if (by.id != null) q = q.eq('id', by.id);
  else if (by.pin != null) q = q.eq('pin_hash', pinKey(by.pin));
  else q = q.eq('name_key', nameKey(by.name || ''));
  const res = await q.maybeSingle();
  if (res.error && res.error.code !== 'PGRST116') return { user: null, error: res.error };
  return { user: (res.data as UserRow | null) ?? null, error: null };
}

export async function GET(request: Request) {
  try {
    if (!(await keyOk(request))) return err('Ugyldig lenke', 401);
    const after = Number(new URL(request.url).searchParams.get('after') || 0);
    let q = supabase.from('lb_chat_messages').select('id,user_id,name,body,created_at');
    q = after > 0 ? q.gt('id', after).order('id', { ascending: true }).limit(200) : q.order('id', { ascending: false }).limit(100);
    const res = await q;
    if (res.error) { if (notSetUp(res.error)) return notSetUpResponse(); throw res.error; }
    const rows = ((res.data as MsgRow[]) || []).slice();
    if (!(after > 0)) rows.reverse(); // oldest first
    return NextResponse.json(
      { messages: rows.map((r) => ({ id: Number(r.id), uid: Number(r.user_id), name: r.name, body: r.body, at: r.created_at })) },
      { headers: { 'Cache-Control': 'no-store' } },
    );
  } catch (e) {
    console.error('LBCHAT_GET_ERROR', e);
    return serverError(e);
  }
}

export async function POST(request: Request) {
  try {
    if (!(await keyOk(request))) return err('Ugyldig lenke', 401);
    const b = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const pin = typeof b.pin === 'string' ? b.pin : '';
    if (!/^\d{4}$/.test(pin)) return err('PIN må være 4 siffer', 400);

    if (b.action === 'login') {
      const found = await findUser({ pin });
      if (found.error) { if (notSetUp(found.error)) return notSetUpResponse(); throw found.error; }
      if (!found.user) return err('Ukjent PIN – sjekk den, eller opprett en ny bruker', 401);
      return NextResponse.json({ user: { id: Number(found.user.id), name: found.user.name } });
    }

    if (b.action === 'register') {
      const name = cleanName(b.name);
      if (name.length < 2 || name.length > 24) return err('Navnet må være 2–24 tegn', 400);
      const byName = await findUser({ name });
      if (byName.error) { if (notSetUp(byName.error)) return notSetUpResponse(); throw byName.error; }
      if (byName.user) return err('Navnet er tatt – velg et annet', 409);
      const byPin = await findUser({ pin });
      if (byPin.error) throw byPin.error;
      if (byPin.user) return err('Den PIN-en er tatt – velg en annen', 409);
      const ins = await supabase.from('lb_chat_users').insert({ name, name_key: nameKey(name), pin_hash: pinKey(pin) }).select('id,name').single();
      if (ins.error) {
        if (notSetUp(ins.error)) return notSetUpResponse();
        if (ins.error.code === '23505') return err('Navnet er tatt – velg et annet', 409);
        throw ins.error;
      }
      const u = ins.data as { id: number; name: string };
      return NextResponse.json({ user: { id: Number(u.id), name: u.name } });
    }

    if (b.action === 'send') {
      const userId = Number(b.userId);
      const text = typeof b.body === 'string' ? b.body.replace(/\r\n/g, '\n').trim() : '';
      if (!text) return err('Tom melding', 400);
      if (text.length > MAX_LEN) return err(`Maks ${MAX_LEN} tegn`, 400);
      const found = await findUser({ id: userId });
      if (found.error) { if (notSetUp(found.error)) return notSetUpResponse(); throw found.error; }
      if (!found.user || !pinMatches(pin, found.user.pin_hash)) return err('Logg inn på nytt', 401, { relogin: true });
      const last = await supabase.from('lb_chat_messages').select('created_at').eq('user_id', userId).order('id', { ascending: false }).limit(1);
      if (last.error) throw last.error;
      const lastAt = Date.parse((last.data as Array<{ created_at: string }>)?.[0]?.created_at || '');
      if (Number.isFinite(lastAt) && Date.now() - lastAt < MIN_GAP_MS) return err('Rolig nå – vent et sekund 🙂', 429);
      const ins = await supabase.from('lb_chat_messages').insert({ user_id: userId, name: found.user.name, body: text }).select('id,created_at').single();
      if (ins.error) throw ins.error;
      const row = ins.data as { id: number; created_at: string };
      return NextResponse.json({ message: { id: Number(row.id), uid: userId, name: found.user.name, body: text, at: row.created_at } });
    }
    return err('Ukjent handling', 400);
  } catch (e) {
    console.error('LBCHAT_POST_ERROR', e);
    return serverError(e);
  }
}

export async function DELETE(request: Request) {
  try {
    assertHost(request);
    if (!(await keyOk(request))) return err('Ugyldig lenke', 401);
    const id = Number(new URL(request.url).searchParams.get('id') || 0);
    if (!(id > 0)) return err('Mangler id', 400);
    const del = await supabase.from('lb_chat_messages').delete().eq('id', id);
    if (del.error) { if (notSetUp(del.error)) return notSetUpResponse(); throw del.error; }
    return NextResponse.json({ ok: true });
  } catch (e) {
    const status = (e as { status?: number })?.status === 401 ? 401 : 500;
    if (status === 500) console.error('LBCHAT_DELETE_ERROR', e);
    return err(status === 401 ? 'Unauthorized' : 'Server error', status);
  }
}
