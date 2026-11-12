"use client";

import { useEffect, useState } from "react";
import { usePathname } from "next/navigation";
import { Header } from "./Header";
import { MobileSidebar, Sidebar } from "./Sidebar";

const STORAGE_KEY = "cultflow:sidebar-collapsed";

function readInitialCollapsed() {
  if (typeof window === "undefined") return false;
  try {
    return window.localStorage.getItem(STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

interface LayoutShellProps {
  children: React.ReactNode;
}

/** Kerangka portal: Sidebar + Header + area konten fleksibel. */
export function LayoutShell({ children }: LayoutShellProps) {
  const [collapsed, setCollapsed] = useState(readInitialCollapsed);
  const [mobileOpen, setMobileOpen] = useState(false);
  // Role sesi untuk menyaring menu terbatas (null = tamu/belum termuat).
  const [role, setRole] = useState<string | null>(null);
  const pathname = usePathname();

  // (Re)validasi role dari /api/auth/me (JWT server) setiap pindah route.
  //
  // Efek lama hanya jalan saat mount: root layout TIDAK di-remount saat
  // logout → login, sehingga role lama (mis. ADMIN) masih terpakai dan menu
  // "User Management" bocor ke akun USER. Sekarang:
  //  - masuk /login (proses logout) → role dibuang segera agar menu admin
  //    tidak sempat tampil saat akun lain masuk;
  //  - respons non-2xx (sesi kedaluwarsa/dicabut) → role di-reset
  //    (fail-closed untuk tampilan; penegakan tetap di proxy + API);
  //  - cache: "no-store" agar browser tak pernah menyajikan role basi.
  // Role dinormalisasi ke UPPER agar "admin" kecil dari token lama tetap
  // konsisten. Sumber Tunggal Kebenaran = /api/auth/me. Mock localStorage
  // "cum:mock-role" SENGAJA tidak dibaca di sini.
  useEffect(() => {
    if (pathname === "/login") {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setRole(null);
      return;
    }
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch("/api/auth/me", { cache: "no-store" });
        if (cancelled) return;
        if (!res.ok) {
          setRole(null);
          return;
        }
        const body = (await res.json()) as { user?: { role?: string } };
        if (!cancelled && typeof body.user?.role === "string") {
          setRole(body.user.role.trim().toUpperCase());
        }
      } catch {
        // Gagal jaringan: pertahankan role terakhir (tanpa kedip) — sesi
        // diverifikasi ulang lagi pada navigasi berikutnya.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [pathname]);

  // Drawer mobile selalu tertutup ulang setiap pindah route —
  // kasus kanonis sinkronisasi state terhadap navigasi.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setMobileOpen(false);
  }, [pathname]);

  const toggleSidebar = () => {
    setCollapsed((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem(STORAGE_KEY, next ? "1" : "0");
      } catch {
        // abaikan: persistensi hanya nice-to-have
      }
      return next;
    });
  };

  // Halaman login tampil polos (tanpa sidebar/header/footer).
  if (pathname === "/login") {
    return <>{children}</>;
  }

  return (
    <div className="tech-grid flex min-h-screen bg-[#f8fafc] text-slate-900 antialiased">
      <Sidebar collapsed={collapsed} role={role} />
      <MobileSidebar open={mobileOpen} onClose={() => setMobileOpen(false)} role={role} />
      <div className="flex min-w-0 flex-1 flex-col">
        <Header
          collapsed={collapsed}
          onToggleSidebar={toggleSidebar}
          onOpenMobileNav={() => setMobileOpen(true)}
        />
        <main className="mx-auto w-full max-w-7xl flex-1 p-4 sm:p-6">{children}</main>
        <footer className="border-t border-slate-200 bg-white/60 px-4 py-4 backdrop-blur-md sm:px-6">
          <p className="mx-auto max-w-7xl text-center font-mono text-[11px] text-slate-400">
            © 2026 CultFlow Workspace — Engineered by{" "}
            <span className="font-semibold text-slate-600">Aldi Pirmansyah</span>
          </p>
        </footer>
      </div>
    </div>
  );
}
