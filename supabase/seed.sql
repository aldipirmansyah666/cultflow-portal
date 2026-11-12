-- Seed: bootstrap akun ADMIN pertama (idempoten).
--
-- Dijalankan otomatis oleh `supabase db reset` (dan `npm run db:reset`).
-- `ON CONFLICT (username) DO NOTHING` membuat seed aman dijalankan
-- berulang kali — tidak menimpa user yang sudah ada / sudah diganti
-- password-nya lewat UI Manajemen User.
--
-- KREDENSIAL AWAL (HANYA untuk lingkungan lokal/dev):
--   username: admin
--   password: admin12345
--
-- WAJIB diganti setelah login pertama (menu Manajemen User → Edit).
-- Hash di bawah dihasilkan bcrypt cost 10 (BCRYPT_ROUNDS di
-- src/lib/password.ts) dan diverifikasi lewat bcrypt.compare().
--
-- Untuk hash baru (password lain, cost 10):
--   node -e "require('bcryptjs').hash('PASSWORD_ANDA',10).then(console.log)"

insert into public.users (name, username, password, role, token_version)
values (
  'Administrator',
  'admin',
  '$2b$10$LxnXseYH1xULnsiKm5qU8O2xk6N15s.h6k7Ew.nj8jVzfMjDgSX9u',
  'ADMIN',
  1
)
on conflict (username) do nothing;
