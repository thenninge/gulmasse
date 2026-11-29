import { NextResponse } from 'next/server';
import { supabase } from '@/lib/supabase';
import { assertHost } from '@/lib/host';

/**
 * Open chat room for logged-in participants.
 *   GET    ?after=<id>   messages newer than id (or the latest 100). Header x-pin marks your own messages.
 *   POST   { pin, body } send a message (name is taken from the participant, not the client)
 *   DELETE ?id=<id>      host only (x-host-pin) – remove a message
 * PINs are never sent back to the client.
 */
type Row = { id: number; pin: string; name: string; body: string; created_at: string };

const MAX_LEN = 500;
const MIN_GAP_MS = 1000; // simple flood protection per participant

/** The table doesn't exist until db/migrations/013_chat.sql has been run */
function notSetUp(err: { code?: string; message?: string } | null) {
  return !!err && (err.code === '42P01' || err.code === 'PGRST205' || /chat_messages/.test(err.message || '') && /exist|find/i.test(err.message || ''));
}
const notSetUpResponse = () => NextResponse.json({ error: 'Chatten er ikke satt opp ennå (verten må kjøre 013_chat.sql i Supabase).', notSetUp: true }, { status: 503 });

export async function GET(request: Request) {
  try {
    const url = new URL(request.url);
    const after = Number(url.searchParams.get('after') || 0);
    const me = (request.headers.get('x-pin') || '').trim();
    let q = supabase.from('chat_messages').select('id,pin,name,body,created_at');
    if (after > 0) q = q.gt('id', after).order('id', { ascending: true }).limit(200);
    else q = q.order('id', { ascending: false }).limit(100);
    const res = await q;
    if (res.error) {
      if (notSetUp(res.error)) return notSetUpResponse();
      throw res.error;
    }
    const rows = ((res.data as Row[]) || []).slice();
    if (!(after > 0)) rows.reverse(); // oldest first
    return NextResponse.json(
      { messages: rows.map((r) => ({ id: Number(r.id), name: r.name, body: r.body, at: r.created_at, mine: !!me && r.pin === me })) },
      { headers: { 'Cache-Control': 'no-store' } },
    );
  } catch (e) {
    console.error('CHAT_GET_ERROR', e);
    return NextResponse.json({ error: 'Server error' }, { status: 500 });
  }
}

export async function POST(request: Request) {
  try {
    const body = (await request.json().catch(() => ({}))) as { pin?: unknown; body?: unknown };
    const pin = typeof body.pin === 'string' ? body.pin : '';
    const text = typeof body.body === 'string' ? body.body.replace(/\r\n/g, '\n').trim() : '';
    if (!/^\d{4}$/.test(pin)) return NextResponse.json({ error: 'Ikke innlogget' }, { status: 401 });
    if (!text) return NextResponse.json({ error: 'Tom melding' }, { status: 400 });
    if (text.length > MAX_LEN) return NextResponse.json({ error: `Maks ${MAX_LEN} tegn` }, { status: 400 });

    const p = await supabase.from('participants').select('nickname').eq('pin', pin).maybeSingle();
    if (p.error && p.error.code !== 'PGRST116') throw p.error;
    if (!p.data) return NextResponse.json({ error: 'Ukjent deltaker' }, { status: 401 });
    const name = ((p.data as { nickname?: string | null }).nickname || '').trim() || 'Uten navn';

    const last = await supabase.from('chat_messages').select('created_at').eq('pin', pin).order('id', { ascending: false }).limit(1);
    if (last.error) {
      if (notSetUp(last.error)) return notSetUpResponse();
      throw last.error;
    }
    const lastAt = Date.parse((last.data as Array<{ created_at: string }>)?.[0]?.created_at || '');
    if (Number.isFinite(lastAt) && Date.now() - lastAt < MIN_GAP_MS) {
      return NextResponse.json({ error: 'Rolig nå – vent et sekund 🙂' }, { status: 429 });
    }

    const ins = await supabase.from('chat_messages').insert({ pin, name, body: text }).select('id,created_at').single();
    if (ins.error) {
      if (notSetUp(ins.error)) return notSetUpResponse();
      throw ins.error;
    }
    const row = ins.data as { id: number; created_at: string };
    return NextResponse.json({ ok: true, message: { id: Number(row.id), name, body: text, at: row.created_at, mine: true } });
  } catch (e) {
    console.error('CHAT_POST_ERROR', e);
    return NextResponse.json({ error: 'Server error' }, { status: 500 });
  }
}

export async function DELETE(request: Request) {
  try {
    assertHost(request);
    const id = Number(new URL(request.url).searchParams.get('id') || 0);
    if (!(id > 0)) return NextResponse.json({ error: 'Mangler id' }, { status: 400 });
    const del = await supabase.from('chat_messages').delete().eq('id', id);
    if (del.error) {
      if (notSetUp(del.error)) return notSetUpResponse();
      throw del.error;
    }
    return NextResponse.json({ ok: true });
  } catch (e) {
    const status = (e as { status?: number })?.status === 401 ? 401 : 500;
    if (status === 500) console.error('CHAT_DELETE_ERROR', e);
    return NextResponse.json({ error: status === 401 ? 'Unauthorized' : 'Server error' }, { status });
  }
}
