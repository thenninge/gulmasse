"use client";

import { useCallback, useEffect, useRef, useState } from "react";

type Msg = { id: number; name: string; body: string; at: string; mine: boolean };

const SEEN_KEY = "chatSeenId";
const readSeen = () => {
  try {
    return Number(localStorage.getItem(SEEN_KEY) || 0);
  } catch {
    return 0;
  }
};
const writeSeen = (id: number) => {
  try {
    localStorage.setItem(SEEN_KEY, String(id));
  } catch {
    // storage unavailable – unread count just won't persist
  }
};

/** Lobby button with the number of unread messages */
export function ChatButton({ pin, onOpen }: { pin: string; onOpen: () => void }) {
  const [unread, setUnread] = useState(0);
  useEffect(() => {
    let stop = false;
    const check = async () => {
      try {
        const res = await fetch(`/api/chat?after=${readSeen()}`, { headers: { "x-pin": pin }, cache: "no-store" });
        if (!res.ok) return;
        const j = (await res.json()) as { messages?: Msg[] };
        if (!stop) setUnread((j.messages || []).filter((m) => !m.mine).length);
      } catch {
        // offline – try again next tick
      }
    };
    check();
    const t = window.setInterval(check, 8000);
    return () => {
      stop = true;
      window.clearInterval(t);
    };
  }, [pin]);
  return (
    <button
      className="relative rounded-xl bg-emerald-600 px-4 py-4 text-white active:opacity-90"
      onClick={onOpen}
      data-testid="chat-button"
    >
      💬 Chat
      {unread > 0 && (
        <span
          className="absolute -right-1.5 -top-1.5 min-w-[1.5rem] rounded-full bg-red-600 px-1.5 py-0.5 text-xs font-bold tabular-nums text-white shadow"
          aria-label={`${unread} uleste meldinger`}
          data-testid="chat-unread"
        >
          {unread > 99 ? "99+" : unread}
        </span>
      )}
    </button>
  );
}

/** The open chat room */
export function ChatRoom({ pin, isHost, onBack }: { pin: string; isHost: boolean; onBack: () => void }) {
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notSetUp, setNotSetUp] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const listRef = useRef<HTMLDivElement | null>(null);
  const lastIdRef = useRef(0);
  const stickRef = useRef(true); // keep scrolled to the bottom unless the user scrolled up

  const merge = useCallback((incoming: Msg[]) => {
    if (!incoming.length) return;
    setMsgs((cur) => {
      const ids = new Set(cur.map((m) => m.id));
      const next = [...cur, ...incoming.filter((m) => !ids.has(m.id))].sort((a, b) => a.id - b.id).slice(-300);
      lastIdRef.current = next.length ? next[next.length - 1].id : lastIdRef.current;
      writeSeen(lastIdRef.current);
      return next;
    });
  }, []);

  useEffect(() => {
    let stop = false;
    const load = async () => {
      try {
        const res = await fetch(`/api/chat?after=${lastIdRef.current}`, { headers: { "x-pin": pin }, cache: "no-store" });
        const j = await res.json().catch(() => ({}));
        if (stop) return;
        if (res.status === 503 && j?.notSetUp) {
          setNotSetUp(true);
          return;
        }
        if (res.ok) merge((j.messages as Msg[]) || []);
      } catch {
        // offline – next tick
      } finally {
        if (!stop) setLoaded(true);
      }
    };
    load();
    const t = window.setInterval(load, 2500);
    return () => {
      stop = true;
      window.clearInterval(t);
    };
  }, [pin, merge]);

  // auto-scroll to the newest message
  useEffect(() => {
    const el = listRef.current;
    if (el && stickRef.current) el.scrollTop = el.scrollHeight;
  }, [msgs]);

  const send = async () => {
    const body = text.trim();
    if (!body || sending) return;
    setSending(true);
    setError(null);
    try {
      const res = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ pin, body }),
      });
      const j = await res.json().catch(() => ({}));
      if (res.status === 503 && j?.notSetUp) setNotSetUp(true);
      else if (!res.ok) setError(j?.error || "Kunne ikke sende");
      else {
        setText("");
        stickRef.current = true;
        if (j.message) merge([j.message as Msg]);
      }
    } catch {
      setError("Ingen forbindelse – prøv igjen");
    } finally {
      setSending(false);
    }
  };

  const remove = async (id: number) => {
    if (!window.confirm("Slette denne meldingen?")) return;
    const res = await fetch(`/api/chat?id=${id}`, { method: "DELETE", headers: { "x-host-pin": pin } });
    if (res.ok) setMsgs((cur) => cur.filter((m) => m.id !== id));
  };

  const time = (iso: string) => {
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? "" : d.toLocaleTimeString("nb-NO", { hour: "2-digit", minute: "2-digit" });
  };

  return (
    <section className="flex flex-col gap-3" data-testid="chat-room">
      <div className="flex items-center justify-between">
        <h2 className="text-xl font-semibold">💬 Chat</h2>
        <button className="rounded-lg border border-zinc-300 bg-white px-3 py-1.5 text-sm active:bg-zinc-50" onClick={onBack}>
          ← Lobby
        </button>
      </div>

      {notSetUp ? (
        <div className="rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900">
          Chatten er ikke satt opp ennå. Verten må kjøre <code>db/migrations/013_chat.sql</code> i Supabase.
        </div>
      ) : (
        <>
          <div
            ref={listRef}
            onScroll={(e) => {
              const el = e.currentTarget;
              stickRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60;
            }}
            className="h-[min(60dvh,32rem)] space-y-2 overflow-y-auto overscroll-contain rounded-xl border border-zinc-200 bg-zinc-50 p-3"
            aria-live="polite"
            data-testid="chat-list"
          >
            {loaded && msgs.length === 0 && (
              <div className="py-10 text-center text-sm text-zinc-500">Ingen meldinger ennå – si hei! 🍻</div>
            )}
            {msgs.map((m) => (
              <div key={m.id} className={`flex ${m.mine ? "justify-end" : "justify-start"}`} data-testid="chat-msg">
                <div
                  className={`max-w-[85%] rounded-2xl px-3 py-2 text-sm shadow-sm ${
                    m.mine ? "rounded-br-md bg-blue-600 text-white" : "rounded-bl-md bg-white text-zinc-900"
                  }`}
                >
                  {!m.mine && <div className="text-xs font-semibold text-blue-700">{m.name}</div>}
                  <div className="whitespace-pre-wrap [overflow-wrap:anywhere]">{m.body}</div>
                  <div className={`mt-0.5 flex items-center justify-end gap-2 text-[10px] ${m.mine ? "text-blue-100" : "text-zinc-400"}`}>
                    {time(m.at)}
                    {isHost && (
                      <button className="underline" onClick={() => remove(m.id)} aria-label="Slett melding">
                        slett
                      </button>
                    )}
                  </div>
                </div>
              </div>
            ))}
          </div>

          {error && <div className="text-sm text-red-600">{error}</div>}
          <form
            className="flex items-end gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              send();
            }}
          >
            <textarea
              value={text}
              onChange={(e) => setText(e.target.value.slice(0, 500))}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  send();
                }
              }}
              rows={1}
              placeholder="Skriv en melding…"
              aria-label="Melding"
              className="min-h-[2.75rem] flex-1 resize-none rounded-xl border border-zinc-300 bg-white px-3 py-2.5 text-base"
            />
            <button
              type="submit"
              disabled={sending || !text.trim()}
              className="rounded-xl bg-blue-600 px-4 py-2.5 font-medium text-white active:opacity-90 disabled:opacity-50"
            >
              Send
            </button>
          </form>
        </>
      )}
    </section>
  );
}
