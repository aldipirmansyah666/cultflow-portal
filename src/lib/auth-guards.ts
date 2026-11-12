/**
 * Guard autentikasi/otorisasi terpusat untuk API route (server-only).
 *
 * Semua pemeriksaan dilakukan server-side terhadap database — tidak pernah
 * membaca header/body/role yang dikirim client:
 *
 * - `requireSession()` → memanggil `getSession()` yang memverifikasi tanda
 *   tangan JWT **dan** mencocokkan `token_version` + `role` terkini ke tabel
 *   `public.users`. Gagal DB / baris hilang / versi tidak cocok = sesi ditolak
 *   (fail-closed), sehingga logout & penurunan role langsung berlaku.
 * - `requireAdmin()` → `requireSession()` lalu `isAdminSession()` (normalisasi
 *   case-insensitive "ADMIN"). Bukan mempercayai klaim client.
 *
 * Pola pakai di route handler:
 * ```ts
 * const guard = await requireAdmin({ forbiddenMessage: "..." });
 * if (!guard.ok) return guard.response;
 * const { session } = guard; // bila sesi dipakai di badan handler
 * ```
 */

import { NextResponse } from "next/server";
import { getSession, isAdminSession, type SessionPayload } from "@/lib/session";

export type SessionGuard =
  | { ok: true; session: SessionPayload }
  | { ok: false; response: NextResponse };

export interface GuardMessages {
  /** Pesan untuk 401 (belum/ tidak valid sesi). */
  unauthorizedMessage?: string;
  /** Pesan untuk 403 (sesi sah tetapi role kurang). */
  forbiddenMessage?: string;
}

function unauthorizedResponse(message?: string): NextResponse {
  return NextResponse.json(
    { error: message ?? "Tidak terautentikasi" },
    { status: 401 }
  );
}

function forbiddenResponse(message?: string): NextResponse {
  return NextResponse.json(
    { error: message ?? "Akses ditolak" },
    { status: 403 }
  );
}

/**
 * Wajib sesi login valid (verifikasi DB fail-closed).
 * Bila tidak valid → `{ ok: false, response: 401 }`.
 */
export async function requireSession(
  messages: Pick<GuardMessages, "unauthorizedMessage"> = {}
): Promise<SessionGuard> {
  const session = await getSession();
  if (!session) {
    return { ok: false, response: unauthorizedResponse(messages.unauthorizedMessage) };
  }
  return { ok: true, session };
}

/**
 * Wajib sesi login valid **dan** role ADMIN (diverifikasi ke DB).
 * Tidak terautentikasi → 401; bukan admin → 403.
 */
export async function requireAdmin(
  messages: GuardMessages = {}
): Promise<SessionGuard> {
  const guard = await requireSession(messages);
  if (!guard.ok) return guard;
  if (!isAdminSession(guard.session)) {
    return { ok: false, response: forbiddenResponse(messages.forbiddenMessage) };
  }
  return guard;
}
