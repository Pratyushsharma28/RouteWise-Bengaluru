import * as React from 'react';
import { Menu, X } from 'lucide-react';
import type { AppRoute } from '../types/journey';
import { cn } from '../utils/cn';
import { Button } from '../components/ui/button';

interface MainLayoutProps {
  activeRoute: AppRoute;
  onNavigate: (route: AppRoute) => void;
  onOpenLogin: () => void;
  children: React.ReactNode;
}

const NAV_ITEMS: { route: AppRoute; label: string }[] = [
  { route: 'home', label: 'Home' },
  { route: 'plan', label: 'Plan Journey' },
  { route: 'about', label: 'About' },
];

export function MainLayout({
  activeRoute,
  onNavigate,
  onOpenLogin,
  children,
}: MainLayoutProps) {
  const [mobileMenuOpen, setMobileMenuOpen] = React.useState(false);

  const handleNav = (route: AppRoute) => {
    onNavigate(route);
    setMobileMenuOpen(false);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  return (
    <div className="flex min-h-screen flex-col bg-[#F8FAFB] text-slate-900">
      {/* Strict 3-zone Top Bar Contract */}
      <header className="sticky top-0 z-40 border-b border-[#E2E8EE] bg-white/95 backdrop-blur-sm">
        <div className="mx-auto flex h-16 max-w-[1440px] items-center justify-between gap-8 px-4 sm:px-6 lg:px-8">
          {/* Zone 1: Single text element wordmark */}
          <button
            type="button"
            onClick={() => handleNav('home')}
            className="font-display text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0 cursor-pointer"
          >
            RouteWise
          </button>

          {/* Zone 2: Concise single-line navigation links */}
          <nav
            aria-label="Primary navigation"
            className="hidden md:flex items-center gap-8"
          >
            {NAV_ITEMS.map((item) => {
              const active = activeRoute === item.route;
              return (
                <button
                  key={item.route}
                  type="button"
                  onClick={() => handleNav(item.route)}
                  aria-current={active ? 'page' : undefined}
                  className={cn(
                    'relative py-1 text-sm font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer',
                    active
                      ? 'text-slate-900'
                      : 'text-slate-600 hover:text-slate-900',
                  )}
                >
                  {item.label}
                  {active && (
                    <span
                      aria-hidden="true"
                      className="absolute inset-x-0 -bottom-[21px] h-[2px] bg-[#0F766E]"
                    />
                  )}
                </button>
              );
            })}
          </nav>

          {/* Zone 3: Single primary action */}
          <div className="flex items-center gap-2 shrink-0">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={onOpenLogin}
              className="hidden md:inline-flex"
            >
              Login
            </Button>
            <button
              type="button"
              aria-label={mobileMenuOpen ? 'Close navigation menu' : 'Open navigation menu'}
              aria-expanded={mobileMenuOpen}
              onClick={() => setMobileMenuOpen((v) => !v)}
              className="inline-flex h-10 w-10 items-center justify-center rounded-lg text-slate-700 hover:bg-[#F1F5F7] md:hidden cursor-pointer"
            >
              {mobileMenuOpen ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
            </button>
          </div>
        </div>

        {/* Mobile navigation panel */}
        {mobileMenuOpen && (
          <nav
            aria-label="Mobile navigation"
            className="border-t border-[#E2E8EE] bg-white px-4 py-3 md:hidden"
          >
            <div className="flex flex-col gap-1">
              {NAV_ITEMS.map((item) => {
                const active = activeRoute === item.route;
                return (
                  <button
                    key={item.route}
                    type="button"
                    onClick={() => handleNav(item.route)}
                    className={cn(
                      'rounded-lg px-3 py-2.5 text-left text-sm font-medium transition-colors cursor-pointer',
                      active
                        ? 'bg-[#F1F5F7] text-slate-900'
                        : 'text-slate-600 hover:bg-[#F8FAFB] hover:text-slate-900',
                    )}
                  >
                    {item.label}
                  </button>
                );
              })}
              <div className="mt-2 border-t border-[#F1F5F7] pt-3">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => {
                    setMobileMenuOpen(false);
                    onOpenLogin();
                  }}
                  className="w-full"
                >
                  Login
                </Button>
              </div>
            </div>
          </nav>
        )}
      </header>

      <main className="flex-1">{children}</main>

      <footer className="border-t border-[#E2E8EE] bg-white">
        <div className="mx-auto flex max-w-[1440px] flex-col gap-6 px-4 py-8 sm:px-6 md:flex-row md:items-center md:justify-between lg:px-8">
          <div>
            <p className="font-display text-sm font-semibold text-slate-900">
              RouteWise Bengaluru
            </p>
            <p className="mt-1 text-xs text-slate-500">
              Milestone 01 foundation · Demonstration transit data only until verified BMTC and BMRCL feeds are integrated.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-x-6 gap-y-2 text-xs font-medium text-slate-600">
            <button
              type="button"
              onClick={() => handleNav('home')}
              className="hover:text-slate-900 cursor-pointer"
            >
              Home
            </button>
            <button
              type="button"
              onClick={() => handleNav('plan')}
              className="hover:text-slate-900 cursor-pointer"
            >
              Plan Journey
            </button>
            <button
              type="button"
              onClick={() => handleNav('about')}
              className="hover:text-slate-900 cursor-pointer"
            >
              About
            </button>
            <button
              type="button"
              onClick={onOpenLogin}
              className="hover:text-slate-900 cursor-pointer"
            >
              Future Login
            </button>
          </div>
        </div>
      </footer>
    </div>
  );
}
