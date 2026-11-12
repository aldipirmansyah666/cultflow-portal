// @vitest-environment node
// (next/headers di-mock; auth-guards memang server-only)
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SessionPayload } from "./session";

process.env.JWT_SECRET =
  process.env.JWT_SECRET ?? "0123456789abcdef0123456789abcdef-test";

/** Cookie store sederhana untuk mock `next/headers`. */
const cookieJar = new Map<string, string>();

/** Hasil query DB yang bisa diatur per kasus uji. */
interface DbResult {
  data: Array<{ token_version?: unknown; role?: unknown }> | null;
  error: { message: string } | null;
}
let dbResult: DbResult = { data: null, error: null };

vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) =>
      cookieJar.has(name) ? { name, value: cookieJar.get(name) as string } : undefined,
    set: () => {},
  }),
}));

vi.mock("@/lib/supabase/server", () => ({
  getSupabaseAdmin: () => ({
    from: () => ({
      select: () => ({
        eq: () => ({
          limit: async () => dbResult,
        }),
      }),
    }),
  }),
}));

import { createSessionToken, SESSION_COOKIE_NAME } from "./session";
import { requireAdmin, requireSession } from "./auth-guards";

async function loginAs(payload: Partial<SessionPayload>): Promise<void> {
  const token = await createSessionToken({
    userId: "u-1",
    username: "admin",
    name: "Administrator",
    role: "ADMIN",
    tokenVersion: 1,
    ...payload,
  });
  cookieJar.set(SESSION_COOKIE_NAME, token);
}

beforeEach(() => {
  cookieJar.clear();
  dbResult = { data: null, error: null };
});

describe("requireSession", () => {
  it("menolak 401 tanpa cookie", async () => {
    const guard = await requireSession();
    expect(guard.ok).toBe(false);
    if (!guard.ok) expect(guard.response.status).toBe(401);
  });

  it("menerima sesi valid yang cocok dengan DB", async () => {
    await loginAs({ role: "USER" });
    dbResult = { data: [{ token_version: 1, role: "USER" }], error: null };
    const guard = await requireSession();
    expect(guard.ok).toBe(true);
    if (guard.ok) expect(guard.session.userId).toBe("u-1");
  });

  it("fail-closed saat query DB gagal", async () => {
    await loginAs({});
    dbResult = { data: null, error: { message: "network down" } };
    const guard = await requireSession();
    expect(guard.ok).toBe(false);
    if (!guard.ok) expect(guard.response.status).toBe(401);
  });

  it("menolak token_version yang tidak cocok dengan DB (logout berlaku)", async () => {
    await loginAs({ tokenVersion: 1 });
    dbResult = { data: [{ token_version: 2, role: "ADMIN" }], error: null };
    const guard = await requireSession();
    expect(guard.ok).toBe(false);
  });
});

describe("requireAdmin", () => {
  it("401 bila belum login", async () => {
    const guard = await requireAdmin();
    expect(guard.ok).toBe(false);
    if (!guard.ok) expect(guard.response.status).toBe(401);
  });

  it("403 untuk role USER meski sesi valid (diverifikasi ke DB)", async () => {
    await loginAs({ role: "USER" });
    dbResult = { data: [{ token_version: 1, role: "USER" }], error: null };
    const guard = await requireAdmin();
    expect(guard.ok).toBe(false);
    if (!guard.ok) expect(guard.response.status).toBe(403);
  });

  it("lolos untuk ADMIN (klaim role datang dari DB, bukan client)", async () => {
    await loginAs({ role: "ADMIN" });
    dbResult = { data: [{ token_version: 1, role: "ADMIN" }], error: null };
    const guard = await requireAdmin();
    expect(guard.ok).toBe(true);
    if (guard.ok) expect(guard.session.role).toBe("ADMIN");
  });

  it("membatalkan sesi (401) bila role di DB berubah dari klaim token", async () => {
    await loginAs({ role: "ADMIN" });
    dbResult = { data: [{ token_version: 1, role: "USER" }], error: null };
    const guard = await requireAdmin();
    expect(guard.ok).toBe(false);
    if (!guard.ok) expect(guard.response.status).toBe(401);
  });

  it("meneruskan pesan forbidden kustom", async () => {
    await loginAs({ role: "USER" });
    dbResult = { data: [{ token_version: 1, role: "USER" }], error: null };
    const guard = await requireAdmin({ forbiddenMessage: "Hanya ADMIN" });
    expect(guard.ok).toBe(false);
    if (!guard.ok) {
      expect(guard.response.status).toBe(403);
      await expect(guard.response.json()).resolves.toEqual({ error: "Hanya ADMIN" });
    }
  });
});
