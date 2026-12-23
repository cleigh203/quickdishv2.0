import { Home, Sparkles, BookMarked, ShoppingCart, User } from "lucide-react";
import { useNavigate, useLocation } from "react-router-dom";
import { useAuth } from "@/contexts/AuthContext";

export const BottomNav = () => {
  const navigate = useNavigate();
  const location = useLocation();
  const { user } = useAuth();

  const navItems = [
    { icon: Home, label: "Home", path: "/" },
    { icon: Sparkles, label: "Discover", path: "/generate" },
    { icon: BookMarked, label: "My Kitchen", path: "/saved" },
    { icon: ShoppingCart, label: "Shopping", path: "/shopping" },
    { icon: User, label: "Profile", path: "/profile" },
  ];

  return (
    <nav aria-label="Main navigation" className="fixed bottom-0 left-0 right-0 z-50 border-t border-border bg-background/95 backdrop-blur-lg shadow-[0_-4px_24px_rgba(26,56,42,0.06)]" style={{ paddingBottom: 'env(safe-area-inset-bottom, 0px)' }}>
      {!user && (
        <div className="border-b border-[#e4eade] bg-[#eaf1e8]">
          <div className="mx-auto flex max-w-3xl items-center justify-between gap-3 px-4 py-2 sm:px-6">
            <p className="min-w-0 text-xs font-semibold text-[#174b37] sm:text-sm">Save recipes and plan meals with a free account.</p>
            <button type="button" className="shrink-0 rounded-full bg-[#174b37] px-4 py-2 text-xs font-bold text-white hover:bg-[#23644b] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-700" onClick={() => navigate('/auth')}>Sign up</button>
          </div>
        </div>
      )}
      <div className="mx-auto grid h-16 max-w-3xl grid-cols-5 items-stretch gap-1 px-2 sm:gap-3 sm:px-6">
        {navItems.map((item) => {
          const Icon = item.icon;
          const isActive = location.pathname === item.path || (item.path === '/generate' && location.pathname === '/discover');
          return (
            <button key={item.path} type="button" aria-current={isActive ? 'page' : undefined} onClick={() => { window.scrollTo({ top: 0, behavior: 'instant' }); navigate(item.path); }} className={`my-1 flex min-w-0 flex-col items-center justify-center gap-0.5 rounded-xl px-1 transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-emerald-700 ${isActive ? 'bg-[#eaf1e8] text-[#174b37]' : 'text-muted-foreground hover:bg-muted hover:text-foreground'}`}>
              <Icon aria-hidden="true" className="h-5 w-5 shrink-0" strokeWidth={isActive ? 2.4 : 1.8} />
              <span className={`whitespace-nowrap text-[10px] sm:text-xs ${isActive ? 'font-bold' : 'font-medium'}`}>{item.label}</span>
            </button>
          );
        })}
      </div>
    </nav>
  );
};
