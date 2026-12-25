"use client";

import { useCallback, useEffect, useRef, useState } from "react";

/** Chat on the Live Leaderboard – separate chat users (name + PIN), not the competition's participants. */
export type LbChatMsg = { id: number; uid: number; name: string; body: string; at: Date; role?: "participant" | "guest" };
type ChatUser = { id: number; name: string; pin: string; role?: "participant" | "guest" };
type T = (key: string, params?: Record<string, string | number>) => string;

const USER_KEY = "lbChatUser";
const HOST_PIN = "0808"; // same check as the app: the host's own login on this device may moderate

function loadUser(): ChatUser | null {
  try {
    const u = JSON.parse(localStorage.getItem(USER_KEY) || "null");
    return u && typeof u.id === "number" && typeof u.name === "string" && /^\d{4}$/.test(u.pin) ? u : null;
  } catch {
    return null;
  }
}
function saveUser(u: ChatUser | null) {
  try {
    if (u) localStorage.setItem(USER_KEY, JSON.stringify(u));
    else localStorage.removeItem(USER_KEY);
  } catch {
    // storage unavailable – they just have to log in again next time
  }
}
const hostPinOnDevice = () => {
  try {
    return localStorage.getItem("pin") === HOST_PIN ? HOST_PIN : null;
  } catch {
    return null;
  }
};

type Raw = { id: number; uid: number; name: string; body: string; at: string; role?: "participant" | "guest" };
const toMsg = (r: Raw): LbChatMsg => ({ ...r, at: new Date(r.at) });

/** All chat state lives here (the card is rendered twice: mobile + desktop layout). */
export function useLeaderboardChat() {
  const [messages, setMessages] = useState<LbChatMsg[]>([]);
  // The leaderboard only renders this after its first client-side load, so reading storage here is safe
  const [user, setUser] = useState<ChatUser | null>(() => (typeof window === "undefined" ? null : loadUser()));
  const [notSetUp, setNotSetUp] = useState(false);
  const [hostPin] = useState<string | null>(() => (typeof window === "undefined" ? null : hostPinOnDevice()));
  const lastIdRef = useRef(0);
  const kRef = useRef(typeof window === "undefined" ? "" : new URLSearchParams(window.location.search).get("k") || "");

  const merge = useCallback((incoming: LbChatMsg[], replace = false) => {
    setMessages((cur) => {
      const base = replace ? [] : cur;
      const ids = new Set(base.map((m) => m.id));
      const next = [...base, ...incoming.filter((m) => !ids.has(m.id))].sort((a, b) => a.id - b.id).slice(-300);
      lastIdRef.current = next.length ? next[next.length - 1].id : lastIdRef.current;
      return next;
    });
  }, []);

  useEffect(() => {
    let stop = false;
    let n = 0;
    const poll = async () => {
      // every 10th poll reloads the latest 100, so messages the host deleted disappear for everyone
      const full = n++ % 10 === 0;
      try {
        const res = await fetch(`/api/lbchat?k=${encodeURIComponent(kRef.current)}&after=${full ? 0 : lastIdRef.current}`, { cache: "no-store" });
        const j = await res.json().catch(() => ({}));
        if (stop) return;
        if (res.status === 503 && j?.notSetUp) {
          setNotSetUp(true);
          return;
        }
        if (res.ok) merge(((j.messages as Raw[]) || []).map(toMsg), full);
      } catch {
        // offline – next tick
      }
    };
    poll();
    const t = window.setInterval(poll, 3000);
    return () => {
      stop = true;
      window.clearInterval(t);
    };
  }, [merge]);

  const call = useCallback(async (body: Record<string, unknown>) => {
    const res = await fetch(`/api/lbchat?k=${encodeURIComponent(kRef.current)}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const j = await res.json().catch(() => ({}));
    if (res.status === 503 && j?.notSetUp) setNotSetUp(true);
    return { ok: res.ok, status: res.status, j };
  }, []);

  const auth = useCallback(
    async (action: "register" | "login", name: string, pin: string): Promise<string | null> => {
      const r = await call({ action, name, pin });
      if (!r.ok) return (r.j?.error as string) || "Noe gikk galt";
      const u: ChatUser = { id: Number(r.j.user.id), name: String(r.j.user.name), pin, role: r.j.user.role === "participant" ? "participant" : "guest" };
      saveUser(u);
      setUser(u);
      return null;
    },
    [call],
  );

  const send = useCallback(
    async (text: string): Promise<string | null> => {
      if (!user) return "Ikke innlogget";
      const r = await call({ action: "send", userId: user.id, pin: user.pin, body: text });
      if (!r.ok) {
        if (r.j?.relogin) {
          saveUser(null);
          setUser(null);
        }
        return (r.j?.error as string) || "Kunne ikke sende";
      }
      merge([toMsg(r.j.message as Raw)]);
      return null;
    },
    [call, merge, user],
  );

  const logout = useCallback(() => {
    saveUser(null);
    setUser(null);
  }, []);

  const remove = useCallback(
    async (id: number) => {
      if (!hostPin) return;
      const res = await fetch(`/api/lbchat?k=${encodeURIComponent(kRef.current)}&id=${id}`, { method: "DELETE", headers: { "x-host-pin": hostPin } });
      if (res.ok) setMessages((cur) => cur.filter((m) => m.id !== id));
    },
    [hostPin],
  );

  return { messages, user, notSetUp, canModerate: !!hostPin, auth, send, logout, remove };
}

export type LeaderboardChat = ReturnType<typeof useLeaderboardChat>;

/** The box under the commentary: sign up / log in, or write a message. */
export function ChatComposer({ chat, t }: { chat: LeaderboardChat; t: T }) {
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<"register" | "login">("register");
  const [name, setName] = useState("");
  const [pin, setPin] = useState("");
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (chat.notSetUp) return <div className="mt-3 text-xs text-[#9c9c9c]">{t("chatNotSetUp")}</div>;

  const input = "w-full rounded-lg border border-white/10 bg-black/40 px-3 py-2 text-base text-[#efefef] placeholder:text-[#6b6b6b] focus:border-[#f2c14e]/60 focus:outline-none";

  if (!chat.user) {
    if (!open) {
      return (
        <button
          type="button"
          onClick={() => setOpen(true)}
          className="mt-3 w-full rounded-xl border border-[#f2c14e]/40 bg-[#f2c14e]/10 px-4 py-2.5 text-sm font-semibold text-[#f7d98a] hover:bg-[#f2c14e]/20"
          data-testid="lbchat-join"
        >
          {t("chatJoin")}
        </button>
      );
    }
    const submit = async () => {
      setBusy(true);
      setError(null);
      setError(await chat.auth(mode, name, pin));
      setBusy(false);
    };
    return (
      <form
        className="mt-3 space-y-2 rounded-xl border border-white/10 bg-black/30 p-3"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
        data-testid="lbchat-auth"
      >
        <div className="flex gap-1 text-xs font-semibold" role="tablist">
          {(["register", "login"] as const).map((m) => (
            <button
              key={m}
              type="button"
              role="tab"
              aria-selected={mode === m}
              onClick={() => {
                setMode(m);
                setError(null);
              }}
              className={`rounded-full px-3 py-1 ${mode === m ? "bg-[#f2c14e] text-[#2a1a00]" : "text-[#9c9c9c] hover:bg-white/10"}`}
            >
              {t(m === "register" ? "chatNewUser" : "chatLogin")}
            </button>
          ))}
        </div>
        <p className="text-xs text-[#9c9c9c]">{t(mode === "register" ? "chatSeparate" : "chatLoginHelp")}</p>
        {mode === "register" && (
          <input className={input} value={name} onChange={(e) => setName(e.target.value.slice(0, 24))} placeholder={t("chatName")} aria-label={t("chatName")} autoComplete="nickname" />
        )}
        <input
          className={`${input} tracking-widest`}
          value={pin}
          onChange={(e) => setPin(e.target.value.replace(/\D/g, "").slice(0, 4))}
          placeholder={t("chatPin")}
          aria-label={t("chatPin")}
          inputMode="numeric"
          type="password"
          autoComplete={mode === "register" ? "new-password" : "current-password"}
        />
        {error && <div className="text-sm text-red-400">{error}</div>}
        <div className="flex gap-2">
          <button
            type="submit"
            disabled={busy || (mode === "register" && name.trim().length < 2) || pin.length !== 4}
            className="flex-1 rounded-lg bg-[#f2c14e] px-3 py-2 text-sm font-bold text-[#2a1a00] disabled:opacity-40"
          >
            {t(mode === "register" ? "chatCreate" : "chatLogin")}
          </button>
          <button type="button" onClick={() => setOpen(false)} className="rounded-lg px-3 py-2 text-sm text-[#9c9c9c] hover:bg-white/10">
            {t("chatCancel")}
          </button>
        </div>
      </form>
    );
  }

  const send = async () => {
    const body = text.trim();
    if (!body || busy) return;
    setBusy(true);
    setError(null);
    const e = await chat.send(body);
    if (e) setError(e);
    else setText("");
    setBusy(false);
  };
  return (
    <div className="mt-3 space-y-1.5" data-testid="lbchat-composer">
      <form
        className="flex items-end gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          send();
        }}
      >
        <textarea
          rows={1}
          value={text}
          onChange={(e) => setText(e.target.value.slice(0, 300))}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              send();
            }
          }}
          placeholder={t("chatPlaceholder")}
          aria-label={t("chatPlaceholder")}
          className={`${input} min-h-[2.6rem] flex-1 resize-none`}
        />
        <button type="submit" disabled={busy || !text.trim()} className="rounded-lg bg-[#f2c14e] px-4 py-2 text-sm font-bold text-[#2a1a00] disabled:opacity-40">
          {t("chatSend")}
        </button>
      </form>
      {error && <div className="text-sm text-red-400">{error}</div>}
      <div className="flex justify-between text-xs text-[#6b6b6b]">
        <span>{t("chatAs", { name: chat.user.name })}{chat.user.role === "participant" ? ` · 🍺 ${t("chatParticipant")}` : ""}</span>
        <button type="button" onClick={chat.logout} className="underline hover:text-[#9c9c9c]">
          {t("chatLogout")}
        </button>
      </div>
    </div>
  );
}
