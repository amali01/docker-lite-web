import { Suspense, useState, useEffect, useLayoutEffect, useRef } from "react";
import { Outlet, useLocation } from "react-router-dom";
import { ReadError } from "./Inventory";
import { TargetContext, TargetLabel } from "@/hooks/use-target";
import { useEngineInfo } from "@/hooks/use-engine";
import { useLiveUpdates } from "@/hooks/use-live-updates";
import { bindTarget, getApiBaseUrl } from "@/lib/api/client";
import { Menu } from "lucide-react";
import { AppSidebar } from "./AppSidebar";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle, SheetTrigger } from "@/components/ui/sheet";

export function AppLayout() {
  const [mobileNavOpen, setMobileNavOpen] = useState(false);

  const { pathname } = useLocation();

  const engine = useEngineInfo();
  const revision = engine.data?.engineRevision;
  const label = engine.data?.engineLabel || engine.data?.selectedEngineId || engine.data?.endpoint || "";
  const transport = engine.data?.endpoint?.split("://")[0];
  const targetName = transport ? label + " · " + transport : label;
  const scope = getApiBaseUrl() + "|" + (revision ?? label);
  const { refetch } = engine;
  const main = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    bindTarget(revision);
  }, [scope, revision]);
  useLiveUpdates(scope, engine.data?.connected === true);
  useEffect(() => {
    const refresh = () => void refetch();
    const reload = (e: StorageEvent) => {
      if (e.key === "docklite.api-base-url") window.location.reload();
    };
    window.addEventListener("docklite:engine-changed", refresh);
    window.addEventListener("storage", reload);
    return () => {
      window.removeEventListener("docklite:engine-changed", refresh);
      window.removeEventListener("storage", reload);
    };
  }, [refetch]);
  useEffect(() => {
    const title = (pathname.split("/")[1] || "dashboard").replace("-", " ");
    if (!pathname.startsWith("/containers/")) document.title = title[0].toUpperCase() + title.slice(1) + " · DockLite";
    const el = main.current;
    if (!el) return;
    const key = "docklite-view:" + scope + pathname;
    if (pathname === "/containers") sessionStorage.setItem("docklite-list-url", window.location.search);
    if (sessionStorage.getItem(key)) {
      const saved = sessionStorage.getItem(key);
      const row = Array.from(el.querySelectorAll("a")).find((a) => a.getAttribute("href") === saved);
      if (row) {
        row.focus({ preventScroll: true });
        const [top, scroll] = JSON.parse(sessionStorage.getItem(key + "-scroll") || "[0,0]");
        el.scrollTop = top;
        if (scroll) window.scrollTo(0, scroll);
      }
      sessionStorage.removeItem(key);
    } else {
      el.scrollTop = 0;
      if (window.scrollY && !window.location.hash) window.scrollTo(0, 0);
      el.focus({ preventScroll: true });
      if (pathname === "/settings" && window.location.hash)
        document.getElementById(window.location.hash.slice(1))?.scrollIntoView?.();
    }
    const remember = (e: MouseEvent) => {
      if (pathname === "/containers") sessionStorage.setItem("docklite-list-url", window.location.search);
      const link = (e.target as Element).closest("a");
      if (link?.getAttribute("href")?.startsWith("/containers/")) {
        sessionStorage.setItem(key, link.getAttribute("href") || "");
        sessionStorage.setItem(key + "-scroll", JSON.stringify([el.scrollTop, window.scrollY]));
      }
    };
    el.addEventListener("click", remember);
    return () => el.removeEventListener("click", remember);
  }, [pathname, scope]);
  return (
    <div className="min-h-screen bg-background lg:flex lg:h-screen lg:overflow-hidden">
      <a className="skip" href="#main">
        Skip to content
      </a>
      <div className="hidden lg:flex">
        <AppSidebar />
      </div>

      <div className="flex min-h-screen min-w-0 flex-1 flex-col lg:h-screen">
        <header className="sticky top-0 z-40 flex items-center gap-3 border-b border-border bg-sidebar px-4 py-3 lg:hidden">
          <Sheet open={mobileNavOpen} onOpenChange={setMobileNavOpen}>
            <SheetTrigger asChild>
              <Button variant="outline" size="icon" aria-label="Open navigation menu">
                <Menu className="h-4 w-4" />
              </Button>
            </SheetTrigger>
            <SheetContent side="left" className="w-[18rem] p-0">
              <SheetHeader className="sr-only">
                <SheetTitle>Navigation menu</SheetTitle>
                <SheetDescription>Browse DockLite pages and inspect Docker engine status.</SheetDescription>
              </SheetHeader>
              <AppSidebar variant="mobile" onNavigate={() => setMobileNavOpen(false)} />
            </SheetContent>
          </Sheet>
          <img src="/docklite-icon.svg" width="28" height="28" alt="" className="shrink-0" />
          <div className="min-w-0">
            <div className="font-mono text-sm font-semibold text-foreground">DockLite</div>
            <div className="text-xs text-muted-foreground truncate">{targetName || "Checking engine…"}</div>
          </div>
        </header>

        <main id="main" ref={main} tabIndex={-1} className="min-w-0 flex-1 overflow-y-auto">
          {/* Inside the layout so the sidebar stays put while a page chunk loads. */}
          <Suspense fallback={<div className="p-6 font-mono text-sm text-muted-foreground">Loading…</div>}>
            {pathname === "/settings" ? (
              <Outlet />
            ) : engine.error && !engine.data ? (
              <div className="page">
                <ReadError resource="the engine status" retry={engine.refetch} />
              </div>
            ) : engine.data ? (
              <TargetContext.Provider value={scope} key={scope}>
                <TargetLabel.Provider value={targetName}>
                  <Outlet />
                </TargetLabel.Provider>
              </TargetContext.Provider>
            ) : (
              <p className="p-6">Connecting to engine…</p>
            )}
          </Suspense>
        </main>
      </div>
    </div>
  );
}
