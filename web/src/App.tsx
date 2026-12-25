import { useEffect, useState } from "react";
import { api, ApiError, getToken, setToken, watchLogin, type Meta, type User } from "./api";
import { forgetChat } from "./chatStore";
import { AuthScreen } from "./components/AuthScreen";
import { ChatScreen } from "./components/ChatScreen";
import { ProfileScreen } from "./components/ProfileScreen";
import { ConnectScreen } from "./components/ConnectScreen";
import { OrdersScreen } from "./components/OrdersScreen";
import { GroupScreen } from "./components/GroupScreen";
import { ThemeToggle } from "./components/ThemeToggle";
import { TAB_ICONS } from "./components/TabIcons";
import { Logo, MapPinIcon } from "./components/Icons";

type Tab = "chat" | "group" | "orders" | "profile" | "connect";
// `short` is the label under the icon in the phone bottom bar.
const TABS: { id: Tab; label: string; short: string }[] = [
  { id: "chat", label: "Genie", short: "Genie" },
  { id: "group", label: "Group order", short: "Group" },
  { id: "orders", label: "Orders", short: "Orders" },
  { id: "profile", label: "Profile", short: "Profile" },
  { id: "connect", label: "Connect via MCP", short: "Connect" },
];

export function App() {
  const [user, setUser] = useState<User | null>(null);
  const [meta, setMeta] = useState<Meta | null>(null);
  const [loading, setLoading] = useState(true);
  // A shared link /g/<id> opens that group order (after login if needed).
  const linkedGroup = /^\/g\/([\w-]+)$/.exec(window.location.pathname)?.[1] ?? null;
  const [tab, setTab] = useState<Tab>(linkedGroup ? "group" : "chat");
  const [groupId, setGroupId] = useState<string | null>(linkedGroup);

  const openGroup = (id: string | null) => {
    setGroupId(id);
    window.history.replaceState(null, "", id ? `/g/${id}` : "/");
  };

  const [notice, setNotice] = useState("");
  const [offline, setOffline] = useState(false);
  const [attempt, setAttempt] = useState(0);

  // Start-up: the form options (/api/meta) and, with a saved token, who is logged in.
  // A network failure is retried with backoff and never logs the user out; only a 401
  // (token expired or revoked) clears the token.
  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const start = async () => {
      try {
        const [m, me] = await Promise.all([
          api<Meta>("/api/meta"),
          getToken()
            ? api<{ user: User }>("/api/me").catch((err) => {
                if (err instanceof ApiError && err.status === 401) {
                  setToken(null);
                  return null;
                }
                throw err;
              })
            : Promise.resolve(null),
        ]);
        if (cancelled) return;
        setMeta(m);
        setUser(me?.user ?? null);
        setOffline(false);
        setLoading(false);
      } catch {
        if (cancelled) return;
        setOffline(true);
        setLoading(false);
        timer = setTimeout(() => setAttempt((a) => a + 1), Math.min(30_000, 2_000 * 2 ** attempt));
      }
    };
    void start();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [attempt]);

  // Any request that finds the token expired mid-session sends the user back to log in.
  useEffect(() => {
    const onUnauthorized = () => {
      setNotice("You've been logged out. Log in again to carry on where you left off.");
      setToken(null);
      setUser(null);
    };
    window.addEventListener("twiggy:unauthorized", onUnauthorized);
    return () => window.removeEventListener("twiggy:unauthorized", onUnauthorized);
  }, []);

  // Another tab logged in as someone else, or logged out: start again as whoever is logged in now.
  useEffect(() => {
    if (!user) return;
    return watchLogin(() => {
      forgetChat(user.id); // as when logging out here: nothing of this person stays in the tab
      window.location.reload();
    });
  }, [user?.id]);

  const goTo = (id: Tab) => {
    setTab(id);
    // Keep the address bar in step with the tab, so a refresh reopens what is on screen.
    window.history.replaceState(null, "", id === "group" && groupId ? `/g/${groupId}` : "/");
  };

  const logout = async () => {
    await api("/api/auth/logout", { method: "POST" }).catch(() => {});
    leave("");
  };
  /** Back to the login screen, with nothing of this person left in the tab. */
  const leave = (message: string) => {
    setToken(null);
    if (user) forgetChat(user.id);
    setNotice(message);
    setUser(null);
    // The next person to log in on this tab starts fresh, not in this user's group room.
    setTab("chat");
    setGroupId(null);
    window.history.replaceState(null, "", "/");
  };

  if (loading) return <div className="grid h-dvh place-items-center text-stone-500">Loading…</div>;
  if (offline && !meta)
    return (
      <div className="grid h-dvh place-items-center px-6 text-center text-stone-600">
        <div>
          <p>Can't reach Twiggy right now. Retrying…</p>
          <button onClick={() => setAttempt((a) => a + 1)} className="mt-3 rounded-lg border border-control bg-white px-4 py-1.5 text-sm hover:bg-stone-50">Try again now</button>
        </div>
      </div>
    );
  if (!user || !meta)
    return meta ? (
      <>
        <AuthScreen meta={meta} notice={notice} onAuthed={(token, u) => { setToken(token); setUser(u); setNotice(""); }} />
        <div className="fixed right-3 top-3 z-30"><ThemeToggle /></div>
      </>
    ) : (
      <div className="grid h-dvh place-items-center text-stone-500">Connecting…</div>
    );

  return (
    <div className="flex h-dvh flex-col">
      <header className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-line px-4 py-2.5">
        <div className="flex items-center gap-2 font-semibold">
          <Logo size={32} />
          <span className="tracking-tight">Twiggy<span className="text-brand-600 dark:text-brand-500">Genie</span></span>
        </div>
        {/* From `sm` up the tabs sit in the header; on phones they move to the bottom bar below. */}
        <nav className="hidden gap-1 overflow-x-auto whitespace-nowrap [scrollbar-width:none] sm:flex" aria-label="Main">
          {TABS.map((t) => (
            <button
              key={t.id}
              onClick={() => goTo(t.id)}
              aria-current={tab === t.id ? "page" : undefined}
              className={`rounded-md px-3 py-1.5 text-sm ${tab === t.id ? "font-semibold text-brand-700" : "text-stone-600 hover:text-stone-900"}`}
            >
              {t.label}
            </button>
          ))}
        </nav>
        <div className="ml-auto flex items-center gap-2 text-sm text-stone-600">
          <button onClick={() => goTo("profile")} title={`Delivering to ${user.address.line}. Change it in your profile.`} className="mr-1 hidden max-w-56 items-center gap-1.5 rounded-md px-2 py-1 hover:text-stone-900 lg:flex">
            <MapPinIcon size={20} className="text-brand-700" /><span className="truncate">{user.address.line}</span>
          </button>
          <ThemeToggle />
          <button onClick={logout} className="rounded-md px-2 py-1 hover:text-stone-900">Log out</button>
        </div>
      </header>
      <main className="min-h-0 flex-1">
        {/* Hidden, not removed: looking at Orders must not throw away the conversation. */}
        <div className={tab === "chat" ? "h-full" : "hidden"}><ChatScreen key={user.id} user={user} active={tab === "chat"} /></div>
        {tab === "group" && <GroupScreen user={user} groupId={groupId} onGroup={openGroup} />}
        {tab === "orders" && <OrdersScreen />}
        {tab === "profile" && <ProfileScreen user={user} meta={meta} onSaved={setUser} onDeleted={() => leave("Your account and everything in it has been deleted.")} />}
        {tab === "connect" && <ConnectScreen />}
      </main>
      {/* Phone navigation: part of the column layout (not fixed), so it never covers the chat input. */}
      <nav className="flex border-t border-line pb-[env(safe-area-inset-bottom)] sm:hidden" aria-label="Main">
        {TABS.map((t) => (
          <button
            key={t.id}
            onClick={() => goTo(t.id)}
            aria-current={tab === t.id ? "page" : undefined}
            className={`flex min-h-14 flex-1 flex-col items-center justify-center gap-0.5 px-1 pt-1.5 pb-1 text-[11px] leading-tight ${tab === t.id ? "font-medium text-brand-700" : "text-stone-500 active:bg-stone-100"}`}
          >
            {TAB_ICONS[t.id]}
            <span>{t.short}</span>
          </button>
        ))}
      </nav>
    </div>
  );
}
