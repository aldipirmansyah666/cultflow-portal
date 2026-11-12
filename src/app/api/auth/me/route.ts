/** GET /api/auth/me — profil sesi aktif (tanpa password, role kanonis UPPER). */
import { NextResponse } from "next/server";
import { normalizeSessionRole } from "@/lib/session";
import { requireSession } from "@/lib/auth-guards";

export async function GET() {
  const guard = await requireSession();
  if (!guard.ok) {
    // no-store: status sesi tidak boleh pernah disajikan dari cache browser.
    guard.response.headers.set("Cache-Control", "no-store");
    return guard.response;
  }
  const { session } = guard;
  // Normalisasi defensif: token lama mungkin menyimpan "admin" kecil.
  return NextResponse.json(
    { user: { ...session, role: normalizeSessionRole(session.role) } },
    { headers: { "Cache-Control": "no-store" } }
  );
}
