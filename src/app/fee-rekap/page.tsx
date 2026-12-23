"use client";

/**
 * Rekapitulasi Fee Loket/Agen — Monitoring (gaya slip "Cari Data") + Upload.
 *
 * 100% STAND-ALONE dari `fee_loket`: pencarian PPID + kartu profil +
 * rincian fee semuanya diambil dari data fee Excel/DB yang sedang aktif.
 * TIDAK ada panggilan ke master `data_lengkap_utama` (lookup-agen tetap
 * menjadi satu-satunya halaman yang memakai master). Selama PPID ada di
 * data fee, profil selalu "found" — tidak ada status master
 * "Belum terdaftar sebagai AgenPos" di sini.
 * Data fee & riwayat dibaca/disimpan via /api/fee-rekap (service_role).
 */

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";
import * as Dialog from "@radix-ui/react-dialog";
import {
  AlertTriangle,
  Banknote,
  CalendarClock,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Copy,
  Check,
  Download,
  FileSpreadsheet,
  FileUp,
  FileText,
  History,
  Image as ImageIcon,
  Inbox,
  Loader2,
  Printer,
  RotateCcw,
  Search,
  SearchX,
  ShieldAlert,
  Store,
  Trash2,
  Upload,
  Wallet,
  X,
} from "lucide-react";
import {
  buildCariSlipText,
  buildFeeAgentProfile,
  buildFeeAgentSlipText,
  buildFeeCsv,
  buildFeeSlipText,
  buildFullModuleBreakdown,
  buildPeriode,
  buildRincianText,
  cariValueFromRow,
  deleteFeeRows,
  detectFeeHeader,
  displayNamaLoket,
  dropAllFeeData,
  fetchAllFeeList,
  fetchFeeList,
  fetchLoketLookup,
  fetchUploadLogs,
  fillMergedCells,
  formatNumber,
  formatPeriode,
  formatRupiah,
  getSelectedLoketData,
  isCariSheetMatrix,
  isNontrivialFullParse,
  normalizeHeaderCell,
  parseCariSheet,
  parseFeeRowsFromAOA,
  parseLoketBsbFull,
  parseLoketBsbRows,
  parseUniversalFeeRows,
  saveFeeImport,
  selectFeeSheet,
  slipImageFilename,
  statusLabelCari,
  verifyFeeImport,
  type FeeParseAudit,
  type FeeSheetTarget,
  type FeeAgentProfile,
  type FeeRekapRow,
  type LoketLookupProfile,
  type TransactionBreakdown,
  type UploadLog,
} from "@/core/services/feeRekapService";
import {
  MAX_FEE_EXCEL_SIZE_BYTES,
  validateExcelMagicBytes,
  validateFileSize,
} from "@/lib/fileValidation";
import { cn, copyTextToClipboard, downloadBlob } from "@/lib/utils";
import {
  clipboardImageBlockMessage,
  copyPngToClipboard,
  describeClipboardImageError,
  detectClipboardImageBlock,
  expandScrollableRegions,
  renderNodeToPngBlob,
} from "@/lib/clipboardImage";

type TabKey = "monitoring" | "upload";

/**
 * Ukuran halaman tabel rekap — dikirim ke server (bukan paginasi lokal).
 * 50 baris/halaman: pagination di DB = 1 request per halaman, sedangkan
 * 6 baris/halaman membuat 10.000 baris butuh 1.667 klik.
 */
const PAGE_SIZE = 50;
const PREVIEW_LIMIT = 8;
const SEARCH_DEBOUNCE_MS = 350;

/**
 * Sumber tombol salin-gambar — dipakai sebagai key state "Tersalin!"
 * supaya tiap tombol punya status sendiri (tanpa cross-talk).
 * - `card` / `modal`        → slip PENUH (grid 2 kolom + rincian modul)
 * - `card-summary` / `modal-summary` → slip RINGKAS (profil + rekap fee)
 */
type ImageCopySource =
  | "card"
  | "card-summary"
  | "modal"
  | "modal-summary";

/** Nama file PNG untuk slip ringkas (dibedakan dari slip penuh). */
function summaryImageFilename(file: { ppid: string; periode: string }): string {
  return slipImageFilename(file.ppid, file.periode).replace(
    /\.png$/,
    "-ringkas.png"
  );
}

const BULAN_LIST = [
  "Januari",
  "Februari",
  "Maret",
  "April",
  "Mei",
  "Juni",
  "Juli",
  "Agustus",
  "September",
  "Oktober",
  "November",
  "Desember",
];

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
}

function formatDateTime(value: string): string {
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return value;
  return new Intl.DateTimeFormat("id-ID", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(d);
}

/** Transparansi ekstraksi per sheet untuk panel diagnostik upload. */
interface SheetDebugInfo {
  name: string;
  rows: number;
  cols: number;
  kind: string;
  /** PPID terbaca (form Cari) atau null bila template kosong. */
  ppid?: string | null;
  /** Potret mentah sel input PPID form Cari (E3 / E6). */
  e3?: string;
  e6?: string;
  /** Baris header modul Cari (1-based) bila relevan. */
  headerRow?: number | null;
  added: number;
  skipped: number;
  /** Sampel baris mentah (maks 6 x 20 sel, dipangkas 80 char/sel). */
  sampleRows: string[][];
}

/** Pratinjau JSON-aman satu sel untuk diagnostik (maks 80 char). */
function previewCellValue(v: unknown): string {
  if (v === null || v === undefined) return "null";
  if (v instanceof Date) return v.toISOString();
  const s = typeof v === "string" ? v : (JSON.stringify(v) ?? "null");
  return s.length > 80 ? `${s.slice(0, 80)}…` : s;
}

/** Sampel baris mentah matriks (dibatasi agar JSON diagnostik ringan). */
function sampleRawRows(
  matrix: unknown[][],
  maxRows = 6,
  maxCols = 20
): string[][] {
  return matrix.slice(0, maxRows).map((r) =>
    Array.isArray(r) ? r.slice(0, maxCols).map(previewCellValue) : []
  );
}

/** Potret mentah sel input PPID form Cari (label E3 vs E6). */
function snapshotCariInputs(matrix: unknown[][]): {
  e3: string;
  e6: string;
} {
  let e3 = "null";
  let e6 = "null";
  for (const row of matrix.slice(0, 16)) {
    if (!Array.isArray(row)) continue;
    for (let c = 0; c <= 8 && c < row.length; c += 1) {
      const label = normalizeHeaderCell(row[c]);
      if (
        label !== "masukan ppid kode" &&
        label !== "masukan ppid" &&
        label !== "ppid"
      ) {
        continue;
      }
      const v = previewCellValue(cariValueFromRow(row, c));
      if (label === "ppid") {
        if (e6 === "null") e6 = v;
      } else if (e3 === "null") {
        e3 = v;
      }
    }
  }
  return { e3, e6 };
}

/** Satu baris slip "Label : Nilai" ala sheet Cari (kolom C:D:E). */
function SlipRow({ label, value, mono = false }: { label: string; value: string; mono?: boolean }) {
  return (
    <div className="grid grid-cols-[150px_12px_1fr] items-baseline gap-1 py-1 sm:grid-cols-[210px_12px_1fr]">
      <dt className="text-[13px] font-medium text-slate-600">{label}</dt>
      <dd aria-hidden className="text-[13px] text-slate-400">:</dd>
      <dd
        className={cn(
          "min-w-0 text-[13px] font-semibold break-words text-slate-900",
          mono && "font-mono"
        )}
      >
        {value === "" ? <span className="font-normal text-slate-300">—</span> : value}
      </dd>
    </div>
  );
}

/**
 * Ringkasan slip loket (kolom kiri lembar `Cari`).
 *
 * Berisi field inti: PPID, Nama Loket, rekening, fee per periode,
 * potongan, Total Fee di Transfer, Status Fee, sisa fee, keterangan,
 * dan tanggal transfer — TANPA tabel rincian modul.
 *
 * Dipakai dua kali:
 * 1. Kolom kiri grid slip `Cari` (tampilan di layar).
 * 2. Target "Salin Slip Ringkas" (gambar ringkas) via `summaryRef`.
 *
 * Ref-nya dikirim sebagai prop karena grid slip dipakai BERTEBARAN
 * (kartu hasil pencarian + modal Detail) — masing-masing butuh ref
 * sendiri agar tidak tertukar.
 */
function CariSlipSummary({
  profile,
  summaryRef,
}: {
  profile: LoketLookupProfile;
  summaryRef?: RefObject<HTMLDivElement | null>;
}) {
  return (
    <div ref={summaryRef} className="slip-summary bg-white">
      <dl className="px-4 py-3 sm:px-6">
        <SlipRow label="PPID" value={profile.ppid} mono />
        <SlipRow label="Nama Loket" value={profile.namaLoket} />
        <SlipRow label="Nomor Rekening" value={profile.noRekening} mono />
        <SlipRow label="Rekening BANK" value={profile.bank} />
        <SlipRow label="Pemilik Rekening" value={profile.namaPemilik} />
        <SlipRow label="Fee Bulan Ini" value={formatRupiah(profile.feeBulanIni)} />
        <SlipRow label="Fee Bulan Sebelumnya" value={formatRupiah(profile.feeBulanSebelumnya)} />
        <SlipRow label="Subsidi Antar Loket" value={formatRupiah(profile.subsidiAntarLoket)} />
        <SlipRow label="Total Fee" value={formatRupiah(profile.totalFee)} />
        <SlipRow label="Minus Loket" value={formatRupiah(profile.minus)} />
        <SlipRow label="Fee di Tahan" value={formatRupiah(profile.hold)} />
        <SlipRow label="Potongan Lainnya" value={formatRupiah(profile.potonganLainnya)} />
        <SlipRow label="Potongan Ongkir" value={formatRupiah(profile.potonganOngkir)} />
        <SlipRow label="Total Fee di Transfer" value={formatRupiah(profile.totalFeeTransfer)} />
        <SlipRow label="Status Fee" value={statusLabelCari(profile.statusPembayaran)} />
        <SlipRow label="Fee ke Deposit" value={formatRupiah(profile.feeKeDeposit)} />
        <SlipRow label="Fee di Transfer ke Rek" value={formatRupiah(profile.feeTransferRekening)} />
        <SlipRow label="Sisa Fee" value={formatRupiah(profile.sisaFee)} />
        <SlipRow label="Keterangan" value={profile.keterangan} />
        <SlipRow label="Tanggal Transfer" value={profile.tanggalTransfer} />
      </dl>
      {/* Kotak total Fee Siap Transfer di bagian bawah slip. */}
      <div className="px-4 pb-4 sm:px-6">
        <div className="rounded-xl bg-gradient-to-r from-emerald-600 to-teal-600 px-4 py-3 text-white shadow-md shadow-emerald-600/20">
          <p className="text-[11px] font-bold tracking-widest uppercase opacity-90">
            Fee Siap Transfer
          </p>
          <p className="mt-0.5 text-2xl font-extrabold tracking-tight break-words">
            {formatRupiah(profile.feeSiapTransfer)}
          </p>
        </div>
      </div>
    </div>
  );
}

/**
 * Grid slip 2 kolom persis lembar `Cari` — dipakai ulang di kartu hasil
 * Monitoring DAN modal Detail (satu sumber tampilan, tanpa drift).
 * Kiri: 20 baris slip keuangan + kotak hijau Fee Siap Transfer.
 * Kanan: tabel RINCIAN TRANSAKSI (MODUL | LEMBAR | FEE/LEMBAR | TOTAL FEE).
 */
function CariSlipGrid({
  profile,
  details,
  legacy,
  summaryRef,
}: {
  profile: LoketLookupProfile;
  details: TransactionBreakdown[];
  legacy: boolean;
  summaryRef?: RefObject<HTMLDivElement | null>;
}) {
  // Daftar penuh 79 modul katalog (urutan parser `Cari`): DB hanya
  // menyimpan modul beraktivitas, sisanya diisi nol di sini agar tabel
  // kanan selalu lengkap. Data legacy tidak punya rincian sama sekali.
  const [showZero, setShowZero] = useState(true);
  const [copiedAll, setCopiedAll] = useState(false);
  const fullDetails = legacy ? [] : buildFullModuleBreakdown(details);
  const visibleDetails = showZero
    ? fullDetails
    : fullDetails.filter((d) => d.lembar !== 0 || d.total !== 0);
  const activeCount = fullDetails.filter(
    (d) => d.lembar !== 0 || d.total !== 0
  ).length;

  // Salin SELURUH rincian (79 modul + total, format TSV siap tempel ke
  // spreadsheet) langsung dari data — tanpa seleksi manual, sehingga
  // scroll layar tidak memotong apa pun.
  async function copyAllDetails() {
    const ok = await copyTextToClipboard(buildRincianText(fullDetails));
    if (!ok) return;
    setCopiedAll(true);
    setTimeout(() => setCopiedAll(false), 2000);
  }
  return (
    <div className="grid gap-0 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
      {/* KIRI — Slip Keuangan & Profil Agen (C6:E27). */}
      <div className="border-b border-dashed border-slate-300 lg:border-r lg:border-b-0">
        <CariSlipSummary profile={profile} summaryRef={summaryRef} />
      </div>
      {/* KANAN — Tabel Rincian Transaksi per Modul (K-N). */}
      <div className="bg-slate-50/60 px-4 py-3 sm:px-6">
        <div className="mb-2 flex flex-wrap items-center gap-2">
          <p className="text-[11px] font-bold tracking-widest text-slate-500 uppercase">
            Rincian Transaksi
            {legacy && " · (data legacy — tanpa rincian modul)"}
          </p>
          {!legacy && fullDetails.length > 0 && (
            <>
              <button
                type="button"
                onClick={() => void copyAllDetails()}
                className="ml-auto inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2 py-1 text-[11px] font-semibold text-slate-600 hover:bg-slate-50 print:hidden"
              >
                {copiedAll ? (
                  <Check className="size-3.5 text-emerald-600" aria-hidden />
                ) : (
                  <Copy className="size-3.5" aria-hidden />
                )}
                {copiedAll ? "Tersalin!" : "Salin Semua Rincian"}
              </button>
              <button
                type="button"
                onClick={() => setShowZero((v) => !v)}
                aria-pressed={showZero}
                className="rounded-lg border border-slate-200 bg-white px-2 py-1 text-[11px] font-semibold text-slate-600 hover:bg-slate-50 print:hidden"
              >
                {showZero ? "Sembunyikan modul nol" : "Tampilkan semua modul"}
              </button>
            </>
          )}
        </div>
        {/* Scroll vertikal rapi di layar (maks 480px, mengikuti modal
            induk); salin utuh via tombol di atas (dari data, bukan DOM),
            cetak penuh via CSS print (scroll dibuka). */}
        {legacy || visibleDetails.length === 0 ? (
          <p className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-500">
            {legacy
              ? "Profil ini berasal dari data lama (sebelum perombakan Master). Impor ulang file Excel Loket BSB untuk mengisi rincian modul."
              : "Belum ada transaksi modul pada periode ini (seluruh modul nol)."}
          </p>
        ) : (
          <div className="rincian-scroll max-h-[480px] overflow-auto rounded-xl border border-slate-200 bg-white">
            <table className="w-full min-w-[520px] text-left text-xs">
              <thead className="sticky top-0">
                <tr className="bg-slate-900 text-[11px] tracking-wider text-slate-200 uppercase">
                  <th scope="col" className="px-3 py-2 font-semibold">Modul</th>
                  <th scope="col" className="px-3 py-2 text-right font-semibold">Lembar</th>
                  <th scope="col" className="px-3 py-2 text-right font-semibold">Fee / Lembar</th>
                  <th scope="col" className="px-3 py-2 text-right font-semibold">Total Fee</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {visibleDetails.map((d) => {
                  const inactive = d.lembar === 0 && d.total === 0;
                  return (
                    <tr key={d.modul} className={inactive ? "bg-slate-50/50" : undefined}>
                      <td className="px-3 py-1.5 font-semibold break-words text-slate-800">{d.modul}</td>
                      <td className="px-3 py-1.5 text-right text-slate-600">
                        {inactive ? <span className="text-slate-300">0</span> : formatNumber(d.lembar)}
                      </td>
                      <td className="px-3 py-1.5 text-right text-slate-600">
                        {/* FEE/LEMBAR selalu ditampilkan apa adanya (termasuk
                            Rp 0) agar selaras format master Excel — tidak
                            pernah strip/dikosongkan. */}
                        {inactive ? (
                          <span className="text-slate-400">{formatRupiah(d.feePerLembar)}</span>
                        ) : (
                          formatRupiah(d.feePerLembar)
                        )}
                      </td>
                      <td className="px-3 py-1.5 text-right font-bold text-emerald-700">
                        {inactive ? <span className="font-medium text-slate-300">Rp 0</span> : formatRupiah(d.total)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
              <tfoot className="sticky bottom-0">
                <tr className="border-t-2 border-slate-200 bg-slate-50">
                  <td className="px-3 py-2 text-xs font-extrabold text-slate-900 uppercase">Total</td>
                  <td className="px-3 py-2 text-right text-xs font-bold text-slate-700">
                    {formatNumber(visibleDetails.reduce((s, d) => s + d.lembar, 0))}
                  </td>
                  <td className="px-3 py-2" />
                  <td className="px-3 py-2 text-right text-xs font-extrabold text-emerald-700">
                    {formatRupiah(visibleDetails.reduce((s, d) => s + d.total, 0))}
                  </td>
                </tr>
              </tfoot>
            </table>
          </div>
        )}
        <p className="mt-1.5 text-[11px] text-slate-400">
          {legacy
            ? "Rincian modul hanya tersedia untuk data Master (Loket BSB)."
            : `${fullDetails.length} modul katalog · ${activeCount} modul aktif`}
        </p>
      </div>
    </div>
  );
}

function StatCard({  title,
  value,
  subtitle,
  icon,
  accent,
}: {
  title: string;
  value: string;
  subtitle: string;
  icon: React.ReactNode;
  accent: "slate" | "emerald" | "blue";
}) {
  const accents = {
    slate: "border-slate-200 bg-white",
    emerald: "border-emerald-200 bg-gradient-to-b from-emerald-50 to-white",
    blue: "border-blue-200 bg-gradient-to-b from-blue-50 to-white",
  } as const;
  return (
    <div className={cn("cf-card border p-5", accents[accent])}>
      <div className="flex items-center justify-between gap-2">
        <p className="text-[11px] font-bold tracking-widest text-slate-500 uppercase">
          {title}
        </p>
        {icon}
      </div>
      <p className="mt-2 truncate text-2xl font-extrabold tracking-tight text-slate-900">
        {value}
      </p>
      <p className="mt-1 truncate text-xs text-slate-500">{subtitle}</p>
    </div>
  );
}

export default function FeeRekapPage() {
  const [tab, setTab] = useState<TabKey>("monitoring");
  const [role, setRole] = useState<string | null>(null);

  // --- Data dari API (server-driven: filter + paginasi di DB) ---
  // `rows` = baris SATU HALAMAN dari server (bukan 1.000 baris lokal).
  // Filter (PPID/nama) + periode + paginasi dieksekusi di PostgREST,
  // sehingga data di atas 1.000 baris tetap terjangkau.
  const [rows, setRows] = useState<FeeRekapRow[]>([]);
  const [periods, setPeriods] = useState<string[]>([]);
  const [summary, setSummary] = useState({ totalLoket: 0, totalTerbayarAktif: 0, latestPeriode: "" });
  const [listLoading, setListLoading] = useState(true);
  const [listError, setListError] = useState<string | null>(null);
  const [logs, setLogs] = useState<UploadLog[]>([]);
  const [logsError, setLogsError] = useState<string | null>(null);
  // Total baris dari DB (count exact, sudah memperhitungkan filter
  // periode + pencarian) — denominator pagination & angka header.
  const [listTotal, setListTotal] = useState(0);
  const [totalPages, setTotalPages] = useState(1);
  // Hasil pencarian profil agen di server (semua periode agen tersebut).
  const [serverSearch, setServerSearch] = useState<{
    q: string;
    rows: FeeRekapRow[];
  } | null>(null);
  const [serverSearching, setServerSearching] = useState(false);

  // --- Pencarian ala Cari (satu box menggerakkan slip + tabel) ---
  const [search, setSearch] = useState("");
  const [committedQuery, setCommittedQuery] = useState("");
  const [periode, setPeriode] = useState("SEMUA");
  // --- Lookup profil Master ala sheet `Cari` (slip + rincian modul) ---
  // Diambil dari /api/fee-rekap/lookup (loket_profiles + details);
  // fallback ke profil virtual fee bila lookup 404/kosong (data legacy).
  const [lookupProfile, setLookupProfile] = useState<LoketLookupProfile | null>(null);
  const [lookupDetails, setLookupDetails] = useState<TransactionBreakdown[]>([]);
  const [lookupLegacy, setLookupLegacy] = useState(false);
  const [lookupLoading, setLookupLoading] = useState(false);
  const [lookupError, setLookupError] = useState<string | null>(null);
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<FeeRekapRow | null>(null);
  const [copied, setCopied] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  // --- Upload state ---
  const [dragOver, setDragOver] = useState(false);
  const [fileMeta, setFileMeta] = useState<{
    name: string;
    size: number;
    sheet?: string;
    headerRow?: number;
    /** Rincian per sheet: nama + baris baru yang disumbang (gabung dedup). */
    sheets?: { name: string; rows: number }[];
    skipped?: number;
    /** Transparansi ekstraksi mentah per sheet (lihat SheetDebugInfo). */
    sheetsDebug?: SheetDebugInfo[];
  } | null>(null);
  const [parsing, setParsing] = useState(false);
  const [parseError, setParseError] = useState<string | null>(null);
  const [preview, setPreview] = useState<FeeRekapRow[]>([]);
  const [skipped, setSkipped] = useState(0);
  const [detectedCols, setDetectedCols] = useState<{
    ppid: string;
    nama: string;
    fee: string;
    status: string;
    periode: string;
    potongan: string[];
  } | null>(null);
  const [parseAudit, setParseAudit] = useState<FeeParseAudit | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<FeeRekapRow | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  // Ekspor berjalan: null = idle, "csv"/"xlsx" = sedang mengunduh.
  const [exporting, setExporting] = useState<"csv" | "xlsx" | null>(null);
  // Reset total database (Drop All Data) — khusus ADMIN + dialog konfirmasi.
  const [dropOpen, setDropOpen] = useState(false);
  const [dropping, setDropping] = useState(false);
  const [dropError, setDropError] = useState<string | null>(null);
  // Lookup Master untuk modal Detail (slip 2 kolom ala `Cari`).
  const [modalProfile, setModalProfile] = useState<LoketLookupProfile | null>(null);
  const [modalDetails, setModalDetails] = useState<TransactionBreakdown[]>([]);
  const [modalLegacy, setModalLegacy] = useState(false);
  const [modalLoading, setModalLoading] = useState(false);
  const [modalError, setModalError] = useState<string | null>(null);
  // Ekspor slip modal sebagai gambar (html-to-image, client-side).
  const modalSlipRef = useRef<HTMLDivElement>(null);
  // Area slip kartu hasil pencarian (di bawah header kartu) — dirender ke
  // PNG / disalin sebagai gambar dengan helper yang SAMA dengan modal.
  const cardSlipRef = useRef<HTMLDivElement>(null);
  // Area RINGKASAN slip (kolom kiri `Cari`) — target "Salin Slip Ringkas":
  // hanya profil + rekap fee, TANPA tabel rincian modul.
  const cardSummaryRef = useRef<HTMLDivElement>(null);
  const modalSummaryRef = useRef<HTMLDivElement>(null);
  const [imgBusy, setImgBusy] = useState<"png" | "copy" | null>(null);
  const [imgError, setImgError] = useState<string | null>(null);
  // Umpan balik visual "Tersalin!" per tombol (tanpa cross-talk antar
  // sumber: kartu hasil pencarian / modal Detail × slip penuh / ringkas).
  const [imgCopied, setImgCopied] = useState<ImageCopySource | null>(null);
  const [bulan, setBulan] = useState(9);
  const [tahun, setTahun] = useState(2026);
  // Termin bulanan (0 = tanpa termin; 1-3 = T1/T2/T3). Termin menjadi
  // bagian kunci periode ("2026-09-T1") sehingga upload termin baru tidak
  // menimpa termin sebelumnya.
  const [termin, setTermin] = useState(0);
  const [saving, setSaving] = useState(false);
  const [saveResult, setSaveResult] = useState<string | null>(null);
  const [saveProgress, setSaveProgress] = useState<{ done: number; total: number } | null>(null);
  const [verifyInfo, setVerifyInfo] = useState<{
    periode: string;
    rows: number;
    total: number;
    sum: number;
    zeros: number;
    truncated: boolean;
  } | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Role sesi untuk mengunci tombol Simpan (khusus ADMIN).
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch("/api/auth/me");
        if (!res.ok) return;
        const body = (await res.json()) as { user?: { role?: string } };
        if (!cancelled && typeof body.user?.role === "string") {
          setRole(body.user.role.trim().toUpperCase());
        }
      } catch {
        // abaikan: simpan tetap terkunci
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  /**
   * Muat satu halaman fee dari server. Filter (q + periode) dan
   * paginasi dieksekusi di database — tak ada lagi dataset lokal 1.000
   * baris yang memotong data (audit HIGH-1).
   *
   * `requestSeq` mencegah respons basi menimpa data baru: saat filter
   * berubah sebelum request sebelumnya selesai, request lama diabaikan.
   */
  const requestSeq = useRef(0);

  const loadPage = useCallback(async () => {
    const seq = (requestSeq.current += 1);
    setListLoading(true);
    setListError(null);
    try {
      const q = committedQuery.trim();
      const list = await fetchFeeList({
        ...(q === "" ? {} : { q }),
        ...(periode === "SEMUA" ? {} : { periode }),
        page,
        pageSize: PAGE_SIZE,
      });
      if (seq !== requestSeq.current) return; // ada request lebih baru
      setRows(list.data);
      setListTotal(list.total);
      setTotalPages(Math.max(1, list.totalPages));
      setPeriods(list.periods);
      setSummary(list.summary);
    } catch (err) {
      if (seq !== requestSeq.current) return;
      setListError(err instanceof Error ? err.message : "Gagal memuat fee.");
      setRows([]);
      setListTotal(0);
    } finally {
      if (seq === requestSeq.current) setListLoading(false);
    }
  }, [committedQuery, periode, page]);

  /** Muat riwayat upload (terpisah dari daftar agar tak ter-reset). */
  const loadLogs = useCallback(async () => {
    try {
      const logList = await fetchUploadLogs();
      setLogs(logList);
      setLogsError(null);
    } catch {
      setLogsError("Riwayat tak termuat.");
      setLogs([]);
    }
  }, []);

  useEffect(() => {
    // Pengambilan data saat filter/paginasi berubah — kasus kanonis
    // efek sinkronisasi data dari server.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void loadPage();
    return () => {
      // Batalkan respons request lama (tak menimpa request baru).
      requestSeq.current += 1;
    };
  }, [loadPage]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void loadLogs();
  }, [loadLogs]);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 4000);
    return () => clearTimeout(t);
  }, [toast]);

  /** Reset state lookup Master (dipanggil sinkron dari handler, bukan efek). */
  function clearLookup() {
    setLookupProfile(null);
    setLookupDetails([]);
    setLookupLegacy(false);
    setLookupError(null);
    setLookupLoading(false);
    setServerSearching(false);
  }

  /**
   * Mulai lookup Master: bersihkan hasil lama + nyalakan loading.
   * Dipanggil dari handler/commit (event/timeout callback = aman), bukan
   * dari badan efek — agar lolos `react-hooks/set-state-in-effect`.
   */
  function startLookup() {
    setLookupProfile(null);
    setLookupDetails([]);
    setLookupLegacy(false);
    setLookupError(null);
    setLookupLoading(true);
    // Pencarian profil agen (server) sedang berjalan — status di-set di
    // handler/commit, bukan di badan efek.
    setServerSearching(true);
  }

  // Debounce pencarian ala VLOOKUP instan sheet Cari. Efek ini hanya
  // memapan query + reset halaman (setState di callback = aman); daftar
  // tabel di-refresh oleh efek `loadPage` (filter di server).
  // Lookup Master ikut dimulai di sini (loading di callback, bukan efek).
  useEffect(() => {
    if (search.trim() === "") return;
    const timer = setTimeout(() => {
      setCommittedQuery(search.trim());
      setPage(1);
      startLookup();
    }, SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [search]);

  function handleSearchChange(value: string) {
    setSearch(value);
    if (value.trim() === "") {
      setCommittedQuery("");
      setPage(1);
      clearLookup();
    }
  }

  /** Reset state lookup modal Detail (dipanggil dari handler, bukan efek). */
  function clearModalLookup() {
    setModalProfile(null);
    setModalDetails([]);
    setModalLegacy(false);
    setModalError(null);
    setModalLoading(false);
    setImgBusy(null);
    setImgError(null);
  }

  /**
   * Buka modal Detail sekaligus mulai lookup Master-nya (loading di
   * handler = aman untuk lint; fetch berjalan di efek selectedKey).
   */
  function openDetail(row: FeeRekapRow) {
    setSelected(row);
    setCopied(false);
    setModalProfile(null);
    setModalDetails([]);
    setModalLegacy(false);
    setModalError(null);
    setModalLoading(true);
    setImgBusy(null);
    setImgError(null);
    setImgCopied(null);
  }

  // Lookup Master per query ter-commit: slip keuangan + rincian modul
  // persis sheet `Cari`. 404 = data legacy/belum impor — UI memakai profil
  // virtual fee (tanpa error keras). Efek ini hanya fetch async; loading
  // dimulai di titik commit (debounce/click/Enter) via startLookup().
  useEffect(() => {
    const q = committedQuery.trim();
    if (q === "") return;
    let cancelled = false;
    (async () => {
      try {
        const result = await fetchLoketLookup(q, periode);
        if (cancelled) return;
        setLookupProfile(result.profile);
        setLookupDetails(result.details);
        setLookupLegacy(result.legacy);
      } catch (err) {
        if (cancelled) return;
        setLookupProfile(null);
        setLookupDetails([]);
        setLookupLegacy(false);
        setLookupError(err instanceof Error ? err.message : "Lookup gagal.");
      } finally {
        if (!cancelled) setLookupLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [committedQuery, periode]);

  // --- Derived ---
  // Filter + paginasi TIDAK lagi dihitung di browser: `rows` sudah
  // berisi satu halaman hasil filter server (q + periode + page).
  const safePage = Math.min(Math.max(1, page), Math.max(1, totalPages));
  const rangeStart = listTotal === 0 ? 0 : (safePage - 1) * PAGE_SIZE + 1;
  const rangeEnd = Math.min(safePage * PAGE_SIZE, listTotal);
  // Masih ada baris di halaman berikutnya? (dari total DB, bukan dataset)
  const hasMorePages = safePage < totalPages;

  /**
   * Slip agen: data diambil dari SERVER (semua periode agen tersebut),
   * bukan dari dataset lokal — tabel kini hanya memuat satu halaman,
   * sehingga profil lengkap harus di-query terpisah.
   */
  useEffect(() => {
    const q = committedQuery.trim();
    // Tanpa query tak ada profil yang dicari — JANGAN setState sinkron di
    // dalam efek (state lama otomatis tak terpakai: `serverRowsForQuery`
    // hanya berlaku bila q-nya cocok).
    if (q === "") return;
    let cancelled = false;
    (async () => {
      try {
        // pageSize 100: cukup untuk seluruh periode satu agen (satu
        // baris per periode) + exact-first match.
        const res = await fetchFeeList({ q, pageSize: 100 });
        if (!cancelled) setServerSearch({ q, rows: res.data });
      } catch {
        if (!cancelled) setServerSearch({ q, rows: [] });
      } finally {
        if (!cancelled) setServerSearching(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [committedQuery]);

  const serverRowsForQuery =
    serverSearch && serverSearch.q === committedQuery.trim()
      ? serverSearch.rows
      : null;

  const agentProfile: FeeAgentProfile | null = useMemo(() => {
    if (committedQuery.trim() === "") return null;
    const pool = serverRowsForQuery ?? [];
    if (pool.length === 0) return null;
    return buildFeeAgentProfile(
      getSelectedLoketData(pool, committedQuery, "SEMUA"),
      periode
    );
  }, [serverRowsForQuery, committedQuery, periode]);
  const profileFromServer = agentProfile !== null;

  const agentFees = useMemo(() => {
    if (committedQuery.trim() === "") return [];
    return getSelectedLoketData(serverRowsForQuery ?? [], committedQuery, periode);
  }, [committedQuery, periode, serverRowsForQuery]);

  // Identitas file untuk nama PNG slip kartu hasil pencarian: profil
  // Master bila ada, jika tidak profil virtual (pakai periode filter
  // aktif atau periode terbaru).
  const cardSlipFile: { ppid: string; periode: string } | null = lookupProfile
    ? { ppid: lookupProfile.ppid, periode: lookupProfile.periode }
    : agentProfile
      ? {
          ppid: agentProfile.ppid,
          periode:
            periode !== "SEMUA" ? periode : (agentProfile.periods[0] ?? ""),
        }
      : null;

  /**
   * Modal selalu me-resolve ulang dari baris server (anti snapshot basi
   * 0/kosong): cocok PPID + periode via getSelectedLoketData, fallback ke
   * snapshot bila baris sudah tidak ada (mis. habis dihapus).
   */
  const liveSelected = useMemo(() => {
    if (!selected) return null;
    return (
      getSelectedLoketData(rows, selected.ppid, selected.periode)[0] ??
      selected
    );
  }, [rows, selected]);

  // Kunci fetch lookup modal (PPID + periode baris terpilih).
  const modalKey = selected ? `${selected.ppid}||${selected.periode}` : "";

  // Lookup Master untuk modal Detail: slip 2 kolom + rincian modul dari
  // `loket_transaction_details`. 404/error = fallback tampilan generik
  // dari liveSelected (tanpa error keras). Efek hanya fetch async.
  useEffect(() => {
    if (!selected || modalKey === "") return;
    const { ppid, periode } = selected;
    let cancelled = false;
    (async () => {
      try {
        const result = await fetchLoketLookup(ppid, periode);
        if (cancelled) return;
        setModalProfile(result.profile);
        setModalDetails(result.details);
        setModalLegacy(result.legacy);
      } catch (err) {
        if (cancelled) return;
        setModalProfile(null);
        setModalDetails([]);
        setModalLegacy(false);
        setModalError(err instanceof Error ? err.message : "Lookup gagal.");
      } finally {
        if (!cancelled) setModalLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [selected, modalKey]);

  function resetFilter() {
    setSearch("");
    setCommittedQuery("");
    setPeriode("SEMUA");
    setPage(1);
    clearLookup();
  }

  function pageNumbers(): number[] {
    if (totalPages <= 7) {
      return Array.from({ length: totalPages }, (_, i) => i + 1);
    }
    const window: number[] = [1, safePage - 1, safePage, safePage + 1, totalPages];
    return [...new Set(window.filter((n) => n >= 1 && n <= totalPages))].sort(
      (a, b) => a - b
    );
  }

  async function copyText(text: string) {
    // Helper tidak pernah melempar; klaim "Tersalin" hanya bila sukses.
    const ok = await copyTextToClipboard(text);
    if (!ok) {
      setToast("Gagal menyalin. Salin manual dari layar.");
      return;
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }

  /**
   * Unduh slip sebagai PNG tajam (pixelRatio 2, latar putih).
   * html-to-image diimpor dinamis agar tidak membebani bundle awal.
   * Dipakai modal Detail DAN kartu hasil pencarian (node + profil
   * diteruskan pemanggil). Gagal render dilaporkan sebagai pesan ramah,
   * bukan crash.
   */
  async function downloadSlipNodePng(
    node: HTMLElement | null,
    file: { ppid: string; periode: string } | null
  ) {
    if (!node || !file || imgBusy) return;
    setImgBusy("png");
    setImgError(null);
    // Kontainer scroll rincian dibentangkan agar PNG memuat SEMUA baris
    // (bukan hanya 480px pertama) — dikembalikan di `finally`.
    const restore = expandScrollableRegions(node);
    try {
      const blob = await renderNodeToPngBlob(node, { pixelRatio: 2 });
      downloadBlob(blob, slipImageFilename(file.ppid, file.periode));
      setToast("Slip tersimpan sebagai PNG.");
    } catch (err) {
      setImgError(
        err instanceof Error
          ? `Gagal membuat PNG: ${err.message}`
          : "Gagal membuat PNG di browser ini. Coba Cetak / PDF."
      );
    } finally {
      restore();
      setImgBusy(null);
    }
  }

  async function downloadSlipPng() {
    await downloadSlipNodePng(modalSlipRef.current, modalProfile);
  }

  /**
   * Salin slip sebagai GAMBAR ke clipboard (image/png).
   *
   * Butuh `ClipboardItem` + clipboard-write (Chrome/Edge/Firefox modern,
   * Safari via jalur Promise). Dipakai modal Detail DAN kartu hasil
   * pencarian (node diteruskan pemanggil).
   *
   * `kind` menentukan target & tampilan gambar:
   * - `"full"`    → slip penuh (grid 2 kolom + tabel rincian modul).
   * - `"summary"` → slip RINGKAS (profil + rekap fee, tanpa rincian).
   *
   * Catatan Safari (WebKit bug #244812): `clipboard.write()` WAJIB
   * dipanggil sinkron di dalam user gesture. Karena itu render PNG
   * dijalankan sebagai Promise yang-creation-nya terjadi di dalam
   * handler (bukan setelah `await`), lalu Blob-nya diserahkan ke
   * `ClipboardItem` berupa Promise agar browser yang me-resolve-nya.
   *
   * Seluruh baris rincian dibentangkan dulu dari scroll 480px ke tinggi
   * penuh agar hasil render mencakup semuanya dari atas sampai bawah —
   * lalu dikembalikan di `finally` sehingga tampilan layar tidak berubah.
   */
  async function copySlipNodeImage(
    node: HTMLElement | null,
    file: { ppid: string; periode: string } | null = null,
    source: ImageCopySource = "card",
    kind: "full" | "summary" = "full"
  ) {
    if (imgBusy) return;
    if (!node) {
      // Slip belum ter-mount (mis. masih memuat lookup Master).
      setImgError("Slip belum siap dirender. Tunggu data selesai dimuat lalu ulangi.");
      return;
    }
    const blocked = detectClipboardImageBlock();
    if (blocked) {
      setImgError(clipboardImageBlockMessage(blocked));
      return;
    }
    setImgBusy("copy");
    setImgError(null);
    setImgCopied(null);
    // Simpan gaya inline asal agar bisa dikembalikan persis.
    const restore = expandScrollableRegions(node);
    let blobPromise: Promise<Blob> | null = null;
    try {
      // Render dimulai (promise) — BELUM di-await, supaya panggilan
      // clipboard.write() di bawah tetap berada di user gesture.
      blobPromise = renderNodeToPngBlob(node, {
        pixelRatio: 2,
        backgroundColor: "#ffffff",
        // Slip ringkas diberi margin putih agar rapi saat ditempel ke
        // WhatsApp/Telegram/Excel (konten tetap ukuran aslinya).
        ...(kind === "summary" ? { padding: 16 } : {}),
      });
      await copyPngToClipboard(blobPromise);
      setImgCopied(source);
      setTimeout(
        () => setImgCopied((prev) => (prev === source ? null : prev)),
        2000
      );
      setToast(
        kind === "summary"
          ? "Gambar slip ringkas tersalin ke clipboard."
          : "Gambar slip tersalin ke clipboard."
      );
    } catch (err) {
      setImgError(describeClipboardImageError(err));
      // Cadangan: simpan PNG-nya supaya user tetap bisa pakai gambarnya
      // walau clipboard tidak tersedia (mis. Safari/Firefox lawas).
      try {
        const blob = await blobPromise;
        if (blob && file) {
          downloadBlob(
            blob,
            kind === "summary"
              ? summaryImageFilename(file)
              : slipImageFilename(file.ppid, file.periode)
          );
          setToast("Salin ke clipboard gagal — PNG diunduh sebagai cadangan.");
        }
      } catch {
        /* render juga gagal — pesan error di atas sudah cukup */
      }
    } finally {
      // Kembalikan scroll internal apa adanya, lalu lepas status sibuk.
      restore();
      setImgBusy(null);
    }
  }

  async function copySlipImage() {
    await copySlipNodeImage(modalSlipRef.current, modalProfile, "modal");
  }

  /** Salin slip RINGKAS (profil + rekap fee, tanpa tabel rincian). */
  async function copySlipSummaryImage() {
    await copySlipNodeImage(
      modalSummaryRef.current,
      modalProfile,
      "modal-summary",
      "summary"
    );
  }

  /**
   * Ambil SEMUA baris yang cocok filter aktif (q + periode) dari server
   * untuk keperluan ekspor — tabel utama kini hanya memuat satu
   * halaman, jadi ekspor tak boleh ikut terpotong diam-diam.
   */
  async function loadAllMatchingRows(): Promise<FeeRekapRow[]> {
    const q = committedQuery.trim();
    const res = await fetchAllFeeList({
      ...(q === "" ? {} : { q }),
      ...(periode === "SEMUA" ? {} : { periode }),
    });
    if (res.truncated) {
      setToast(
        `Data melebihi 50.000 baris — ekspor memakai 50.000 baris pertama.`
      );
    }
    return res.data;
  }

  async function downloadCsv() {
    setExporting("csv");
    try {
      const exportRows = await loadAllMatchingRows();
      const blob = new Blob([buildFeeCsv(exportRows)], {
        type: "text/csv;charset=utf-8",
      });
      downloadBlob(
        blob,
        `rekap-fee-${periode === "SEMUA" ? "semua" : periode}.csv`
      );
      setToast(`${exportRows.length} baris diekspor ke CSV.`);
    } catch (err) {
      setToast(
        err instanceof Error
          ? `Gagal mengekspor CSV: ${err.message}`
          : "Gagal mengekspor CSV di browser ini."
      );
    } finally {
      setExporting(null);
    }
  }

  async function downloadExcel() {
    setExporting("xlsx");
    try {
      const exportRows = await loadAllMatchingRows();
      const { downloadAoaAsXlsx } = await import("@/lib/excel");
      const aoa: (string | number)[][] = [
        ["No", "PPID", "Nama Loket", "Periode", "Total Fee (Rp)", "Status"],
        ...exportRows.map((r, i) => [
          i + 1,
          r.ppid,
          r.namaLoket,
          formatPeriode(r.periode),
          r.totalFee,
          r.status,
        ] as (string | number)[]),
      ];
      await downloadAoaAsXlsx(
        `rekap-fee-${periode === "SEMUA" ? "semua" : periode}.xlsx`,
        "Rekap Fee",
        aoa,
        [5, 18, 28, 18, 18, 12]
      );
      setToast(`${exportRows.length} baris diekspor ke Excel.`);
    } catch (err) {
      setToast(
        err instanceof Error
          ? `Gagal mengekspor Excel: ${err.message}`
          : "Gagal mengekspor Excel di browser ini."
      );
    } finally {
      setExporting(null);
    }
  }

  // --- Upload handlers (parse lokal -> simpan via API ADMIN) ---
  async function processFile(file: File) {
    // Auto arahkan file .xlsb ke endpoint Python pyxlsb (bypass parser Node.js)
    if (file.name.toLowerCase().endsWith(".xlsb")) {
      setParsing(true);
      setParseError(null);
      setSaveResult(null);
      try {
        const formData = new FormData();
        formData.append("file", file);
        const res = await fetch("/api/fee-rekap/import-python", {
          method: "POST",
          body: formData,
        });
        // BACA raw text dulu sebelum JSON.parse, hindari "Unexpected end of JSON input"
        const rawText = await res.text();
        if (!res.ok || !rawText.trim()) {
          // Tampilkan status HTTP + pesan kesalahan yang jelas
          setParseError(
            `Gagal import via Python (HTTP ${res.status}): ` +
              (rawText ? rawText.substring(0, 200) : "Tidak ada respons dari server")
          );
          setParsing(false);
          return;
        }
        let json: any;
        try {
          json = JSON.parse(rawText);
        } catch {
          setParseError(
            `Respons server bukan JSON valid (diterima ${rawText.length} karakter)`
          );
          setParsing(false);
          return;
        }
        if (json.error) {
          setParseError(json.error);
          setParsing(false);
          return;
        }
        const { rows, data } = json;        // Build preview rows similar to normal parse result        const previewRows = rows?.length          ? rows.map((r: any, i: number) => ({              id: `fee-import-${i}`,              ppid: r?.[1] || "", // kolom PPID biasanya index 1              namaLoket: r?.[2] || "", // kolom Nama biasanya index 2              periode: "",              totalFee: 0,              status: "PENDING",              rincian: [],              updatedAt: new Date().toISOString(),            }))          : [];        setPreview(previewRows);        // Simpan nama file di fileMeta (sheetNames tidak disimpan state terpisah)        setFileMeta({ name: file.name, size: file.size });        setParsing(false);        setToast(`${rows?.length || 0} baris berhasil diimport dari .xlsb.`);        return;
      } catch (e: any) {
        setParseError(
          e.message || "Gagal mengunggah file .xlsb ke endpoint Python"
        );
        setParsing(false);
        return;
      }
    }

    const sizeErr = validateFileSize(file, MAX_FEE_EXCEL_SIZE_BYTES);
    if (sizeErr) {
      setParseError(sizeErr);
      return;
    }
    setParsing(true);
    setParseError(null);
    setSaveResult(null);
    try {
      const {
        getMergeRanges,
        hasFormulaAt,
        loadWorkbookFromBuffer,
        validateMatrixLimits,
      } = await import("@/lib/excel");
      const buffer = await file.arrayBuffer();
      if (!validateExcelMagicBytes(buffer)) {
        setParseError(
          "Format file tidak valid. Harap unggah file Excel (.xlsx/.xls/.xlsb) yang sah."
        );
        return;
      }
      // exceljs membaca .xlsx/.xlsm (OOXML ZIP); .xls (OLE2)/.xlsb (BIFF12)
      // ditolak dengan pesan migrasi yang jelas oleh loadWorkbookFromBuffer.
      const wb = await loadWorkbookFromBuffer(buffer, { defval: "" });
      if (wb.sheetNames.length === 0) throw new Error("Berkas tidak berisi sheet.");
      // Sheet target: "Loket BSB" bila ada (layout diketahui: header
      // indeks 2, data indeks 5, PPID idx 1, Nama idx 2, fee idx
      // 189/191/196). Jika tidak ada, pindai semua sheet (maks 10) dan
      // pakai yang header fee-nya valid — hint layout hanya untuk sheet
      // target agar tidak salah petakan sheet lain.
      // Sel merge (PPID digabung ke bawah — khas .xlsb) diteruskan ke
      // bawah agar barisnya tidak terbuang sebagai "kosong".
      const selection = selectFeeSheet(wb.sheetNames);
      const scanned: { name: string; matrix: unknown[][] }[] = [];
      for (const name of wb.sheetNames.slice(0, 10)) {
        const raw = wb.matrices.get(name) ?? [];
        const ws = wb.worksheets.get(name);
        validateMatrixLimits(raw, {
          maxRows: 20030,
          maxCols: 250,
          fileName: file.name,
          sheetName: name,
        });
        scanned.push({
          name,
          matrix: ws ? fillMergedCells(raw, getMergeRanges(ws)) : raw,
        });
      }
      // MULTI-SHEET: parse SEMUA sheet yang header fee-nya valid (maks 10
      // dipindai di atas), bukan hanya satu. Urutan: sheet target
      // "Loket BSB" dulu (jalur Master terkaya: profil + 79 rincian modul),
      // lalu sheet lain sebagai penambah PPID baru. Baris digabung dengan
      // dedup PPID (Master menang; sheet lain hanya mengisi PPID yang
      // belum ada) sehingga tidak ganda dan tidak ada data hilang.
      // Sheet tanpa header fee valid (cover/kosong) dilewati diam-diam.
      const hits: { name: string; matrix: unknown[][]; target?: FeeSheetTarget }[] = [];
      if (selection) {
        const candidate = scanned.find((s) => s.name === selection.name);
        if (
          candidate &&
          detectFeeHeader(candidate.matrix, selection.target) !== null
        ) {
          hits.push({ ...candidate, target: selection.target });
        }
      }
      for (const s of scanned) {
        if (hits.some((h) => h.name === s.name)) continue;
        // Sheet `Cari` (form lookup) ikut hits walau bukan tabel fee —
        // cabang khusus di bawah yang mem-parsenya; parser dinamis
        // TIDAK BOLEH menyentuhnya (label form jadi baris sampah).
        if (
          detectFeeHeader(s.matrix) !== null ||
          isCariSheetMatrix(s.matrix)
        )
          hits.push(s);
      }
      // Jejak debug per sheet: klasifikasi layout + dimensi matriks.
      // Buka DevTools Console (filter "fee-import") untuk menelusuri
      // sheet mana menyumbang baris dan mana yang dilewati + alasannya.
      // Rincian yang sama ditampilkan transparan di panel diagnostik UI.
      const sheetDebug = new Map<string, SheetDebugInfo>();
      for (const s of scanned) {
        const rows = s.matrix.length;
        const cols = Math.max(
          0,
          ...s.matrix.slice(0, 5).map((r) => (Array.isArray(r) ? r.length : 0))
        );
        const kind =
          selection?.name === s.name
            ? "target-BSB"
            : isCariSheetMatrix(s.matrix)
              ? "form-Cari"
              : detectFeeHeader(s.matrix) !== null
                ? "tabel-fee"
                : "dilewati (tanpa header fee)";
        console.debug(
          `[fee-import] sheet "${s.name}": ${rows} baris x ${cols} kolom -> ${kind}`
        );
        sheetDebug.set(s.name, {
          name: s.name,
          rows,
          cols,
          kind,
          added: 0,
          skipped: 0,
          sampleRows: sampleRawRows(s.matrix),
        });
      }
      if (hits.length === 0) {
        const names = wb.sheetNames.slice(0, 10).join(", ");
        throw new Error(
          `Tidak ada baris fee terdeteksi di sheet mana pun (${names}). ` +
            "Pastikan salah satu sheet memuat header PPID + Nama Loket/Agen + Fee/Total."
        );
      }
      const fileLabel = file.name.replace(/\.[^.]+$/, "");
      const periodeAktif = buildPeriode(bulan, tahun, termin);
      // Gabung lintas sheet: PPID pertama menang (Master/BSB dulu).
      // Sheet terpecahkan (berkontribusi baris / form Cari tertangani)
      // tidak di-scan ulang; sisanya menjadi sasaran jaring universal.
      const resolvedSheets = new Set<string>();
      // Gabung lintas sheet: PPID pertama menang (Master/BSB dulu).
      const mergedByPpid = new Map<string, FeeRekapRow>();
      const sheetSummaries: { name: string; rows: number }[] = [];
      let skippedTotal = 0;
      let auditRows = 0;
      let auditZero = 0;
      let auditFormula = 0;
      let auditClamped = 0;
      const auditSamples: FeeParseAudit["samples"] = [];
      let primaryCols: {
        ppid: string;
        nama: string;
        fee: string;
        status: string;
        periode: string;
        potongan: string[];
      } | null = null;
      let primaryHeaderRow = 3;
      let primaryName = "";

      for (const hit of hits) {
        // Inspektor sel mentah per sheet (merge/formula beda per sheet):
        // sel berformula tanpa nilai cache adalah akar Rp-0 massal.
        const hitWs = wb.worksheets.get(hit.name);
        const inspectCell = (r: number, c: number) => {
          if (!hitWs) return undefined;
          return hasFormulaAt(hitWs, r, c) ? { hasFormula: true } : undefined;
        };
        // Jalur MASTER: sheet target "Loket BSB" + generalisasi tabular
        // massal — sheet lain berlayout BSB (lolos sanity internal Full)
        // ikut jalur Master bila hasilnya nontrivial (ada fee/rincian),
        // agar rincian 79 modul tidak hilang hanya karena nama sheet
        // beda. Fallthrough ke absolut/dinamis/Cari bila gagal.
        const isBsbTarget = hit.target?.sheetName === hit.name;
        let full = isBsbTarget
          ? parseLoketBsbFull(hit.matrix, periodeAktif, fileLabel)
          : null;
        if (!full && !isBsbTarget && !isCariSheetMatrix(hit.matrix)) {
          const attempt = parseLoketBsbFull(hit.matrix, periodeAktif, fileLabel);
          if (isNontrivialFullParse(attempt)) {
            console.debug(
              `[fee-import] sheet "${hit.name}": layout tabular massal ala BSB -> jalur Master`
            );
            full = attempt;
          }
        }
        if (full && full.rows.length > 0) {
            let added = 0;
            for (const r of full.rows) {
              if (!mergedByPpid.has(r.ppid)) {
                mergedByPpid.set(r.ppid, r);
                added += 1;
              }
            }
            sheetSummaries.push({ name: hit.name, rows: added });
            skippedTotal += full.skipped;
            resolvedSheets.add(hit.name);
            sheetDebug.set(hit.name, {
              ...(sheetDebug.get(hit.name) as SheetDebugInfo),
              added,
              skipped: full.skipped,
            });
            console.debug(
              `[fee-import] sheet "${hit.name}" (Master${isBsbTarget ? "-BSB" : "-tabular"}): ` +
                `${full.rows.length} baris, +${added} baru, ${full.skipped} dilewati`
            );
            const zeroFeeRows = full.rows.filter((x) => x.totalFee === 0).length;
            auditRows += full.rows.length;
            auditZero += zeroFeeRows;
            auditClamped += full.rows.filter((x) => x.auditFlag !== undefined)
              .length;
            const masterSamples = full.rows.slice(
              0,
              Math.max(0, 5 - auditSamples.length)
            );
            masterSamples.forEach((r, i) => {
              auditSamples.push({
                matrixRow: 5 + i,
                ppid: r.ppid,
                raw: r.totalFee,
                parsed: r.totalFee,
                hasFormula: false,
              });
            });
            if (!primaryCols) {
              primaryCols = {
                ppid: "PPID",
                nama: "Nama Loket",
                fee: "JUMLAH FEE (191) / BULAN INI (189)",
                status: "Total Transfer (206) → TERBAYAR/PENDING",
                periode: periodeAktif,
                potongan: ["MINUS (192)", "HOLD (193)", "Potongan lainnya (194)", "Potongan Ongkir (195)"],
              };
              primaryHeaderRow = 3;
              primaryName = hit.name;
            }
            continue;
          }
        // Jalur FORM `Cari`: satu loket Master (profil + rincian modul
        // dari cached VLOOKUP). BUKAN tabel — jangan pernah jatuh ke
        // parser dinamis. PPID kosong = template belum diisi → lewati
        // sheet diam-diam (bukan error).
        if (!isBsbTarget && isCariSheetMatrix(hit.matrix)) {
          const cari = parseCariSheet(hit.matrix, periodeAktif, fileLabel);
          if (cari) {
            let added = 0;
            if (!mergedByPpid.has(cari.row.ppid)) {
              mergedByPpid.set(cari.row.ppid, cari.row);
              added = 1;
            }
            console.debug(
              `[fee-import] sheet "${hit.name}" (form-Cari): PPID=${cari.row.ppid}, ` +
                `${cari.row.profil?.details.length ?? 0} rincian modul, +${added} baris baru`
            );
            sheetSummaries.push({ name: hit.name, rows: added });
            sheetDebug.set(hit.name, {
              ...(sheetDebug.get(hit.name) as SheetDebugInfo),
              added,
              skipped: 0,
              ppid: cari.row.ppid,
              ...snapshotCariInputs(hit.matrix),
              headerRow: cari.headerRow + 1,
            });
            auditRows += 1;
            if (cari.row.totalFee === 0) auditZero += 1;
            if (cari.row.auditFlag) auditClamped += 1;
            if (auditSamples.length < 5) {
              auditSamples.push({
                matrixRow: cari.headerRow + 1,
                ppid: cari.row.ppid,
                raw: cari.row.totalFee,
                parsed: cari.row.totalFee,
                hasFormula: false,
              });
            }
            if (!primaryCols) {
              primaryCols = {
                ppid: "PPID (form Cari)",
                nama: "Nama Loket (form Cari)",
                fee: "Fee Bulan Ini (form Cari)",
                status: "Status Fee (form Cari)",
                periode: periodeAktif,
                potongan: ["Minus Loket", "Fee di Tahan", "Potongan Lainnya", "Potongan Ongkir"],
              };
              primaryHeaderRow = cari.headerRow + 1;
              primaryName = hit.name;
            }
          } else {
            console.debug(
              `[fee-import] sheet "${hit.name}" (form-Cari): PPID kosong (template belum diisi) -> dilewati`
            );
            sheetDebug.set(hit.name, {
              ...(sheetDebug.get(hit.name) as SheetDebugInfo),
              ppid: null,
              ...snapshotCariInputs(hit.matrix),
            });
          }
          resolvedSheets.add(hit.name);
          continue;
        }
        // Jalur MUTLAK (indeks fix, hanya BSB) lalu dinamis; plus pengaman
        // template-drift bila hasil absolut Rp-0 massal.
        const runDynamic = () =>
          parseFeeRowsFromAOA(
            hit.matrix,
            periodeAktif,
            fileLabel,
            hit.target
              ? {
                  headerRowHint: hit.target.headerRowHint,
                  dataStartRowHint: hit.target.dataStartRowHint,
                  columnHints: hit.target.columnHints,
                  inspectCell,
                }
              : { inspectCell }
          );
        const absolute =
          hit.target?.sheetName === hit.name
            ? parseLoketBsbRows(hit.matrix, periodeAktif, fileLabel, inspectCell)
            : null;
        let parsed = absolute ?? runDynamic();
        if (
          absolute &&
          absolute.rows.length > 0 &&
          absolute.audit.allZero
        ) {
          const dynamic = runDynamic();
          if (dynamic.rows.length > 0 && !dynamic.audit.allZero) {
            parsed = dynamic;
          }
        }
        if (parsed.rows.length === 0) {
          console.debug(
            `[fee-import] sheet "${hit.name}" (tabel dinamis): 0 baris valid -> dilewati`
          );
          const prev = sheetDebug.get(hit.name);
          if (prev) {
            sheetDebug.set(hit.name, {
              ...prev,
              skipped: parsed.skipped,
              headerRow: parsed.detectedHeaderRow + 1,
            });
          }
          continue;
        }
        let added = 0;
        for (const r of parsed.rows) {
          if (!mergedByPpid.has(r.ppid)) {
            mergedByPpid.set(r.ppid, r);
            added += 1;
          }
        }
        console.debug(
          `[fee-import] sheet "${hit.name}" (tabel dinamis): ` +
            `${parsed.rows.length} baris, +${added} baru, ${parsed.skipped} dilewati`
        );
        sheetSummaries.push({ name: hit.name, rows: added });
        skippedTotal += parsed.skipped;
        sheetDebug.set(hit.name, {
          ...(sheetDebug.get(hit.name) as SheetDebugInfo),
          added,
          skipped: parsed.skipped,
          headerRow: parsed.detectedHeaderRow + 1,
        });
        resolvedSheets.add(hit.name);
        auditRows += parsed.rows.length;
        auditZero += parsed.audit.zeroFeeRows;
        auditFormula += parsed.audit.formulaWithoutValue;
        auditClamped += parsed.audit.clampedFeeRows;
        for (const s of parsed.audit.samples.slice(
          0,
          Math.max(0, 5 - auditSamples.length)
        )) {
          auditSamples.push(s);
        }
        if (!primaryCols) {
          primaryCols = parsed.columns;
          primaryHeaderRow = parsed.detectedHeaderRow + 1;
          primaryName = hit.name;
        }
      }

      // Jaring pengaman universal (LAST RESORT): pindai baris-per-baris
      // setiap sheet yang belum terpecahkan (tak masuk hits ATAU parsed
      // nol baris; form Cari yang tertangani dikecualikan). Setiap baris
      // berformat-PPID + bukti uang langsung diekstrak; dedup PPID
      // mencegah ganda dengan hasil parser spesifik. Hasil masuk preview
      // (gerbang manusia) + verifikasi DB.
      for (const s of scanned) {
        if (resolvedSheets.has(s.name)) continue;
        const uni = parseUniversalFeeRows(s.matrix, periodeAktif, fileLabel);
        let added = 0;
        for (const r of uni.rows) {
          if (!mergedByPpid.has(r.ppid)) {
            mergedByPpid.set(r.ppid, r);
            added += 1;
          }
        }
        skippedTotal += uni.skipped;
        auditRows += uni.rows.length;
        auditClamped += uni.rows.filter((r) => r.auditFlag).length;
        const prev = sheetDebug.get(s.name);
        if (prev) {
          sheetDebug.set(s.name, {
            ...prev,
            kind: `${prev.kind} +pindai-universal`,
            added,
            skipped: uni.skipped,
          });
        }
        console.debug(
          `[fee-import] sheet "${s.name}" (pindai universal): ` +
            `${uni.rows.length} baris PPID, +${added} baru, ${uni.skipped} dilewati`
        );
        if (added > 0) {
          sheetSummaries.push({ name: `${s.name} (pindai universal)`, rows: added });
          resolvedSheets.add(s.name);
          if (!primaryCols) {
            primaryCols = {
              ppid: "PPID (pindai universal)",
              nama: "Nama (pindai universal)",
              fee: "Nominal terbesar baris",
              status: "PENDING (asumsi)",
              periode: periodeAktif,
              potongan: [],
            };
            primaryHeaderRow = 1;
            primaryName = s.name;
          }
        }
      }

      const merged = [...mergedByPpid.values()];
      if (merged.length === 0) {
        setParseError(
          "Tidak ada baris fee terdeteksi. Pastikan header memuat PPID + Nama Loket/Agen + Fee/Total."
        );
        setPreview([]);
        setDetectedCols(null);
        setParseAudit(null);
        return;
      }
      const usedSheets = sheetSummaries
        .filter((s) => s.rows > 0)
        .map((s) => s.name);
      console.debug(
        `[fee-import] ${file.name}: ${hits.length} sheet valid, ` +
          `${mergedByPpid.size} PPID unik, ${skippedTotal} baris dilewati. ` +
          `Per sheet: ${sheetSummaries.map((s) => `${s.name}=${s.rows}`).join(", ") || "-"}`
      );
      setFileMeta({
        name: file.name,
        size: file.size,
        sheet:
          usedSheets.length > 0
            ? `${usedSheets.join(" + ")} (${usedSheets.length} sheet)`
            : primaryName,
        headerRow: primaryHeaderRow,
        sheets: sheetSummaries,
        skipped: skippedTotal,
        sheetsDebug: [...sheetDebug.values()],
      });
      setPreview(merged);
      setSkipped(skippedTotal);
      setDetectedCols(primaryCols);
      setParseAudit({
        totalRows: auditRows,
        zeroFeeRows: auditZero,
        allZero: auditRows > 0 && auditZero === auditRows,
        formulaWithoutValue: auditFormula,
        clampedFeeRows: auditClamped,
        samples: auditSamples,
      });
    } catch (err) {
      setParseError(err instanceof Error ? err.message : "Gagal membaca file.");
      setPreview([]);
      setParseAudit(null);
    } finally {
      setParsing(false);
    }
  }

  function pickFile(file: File | undefined) {
    if (!file) return;
    void processFile(file);
  }

  /** Periode dropdown menimpa seluruh preview (ditentukan admin). */
  function applyPeriode(nextBulan: number, nextTahun: number, nextTermin: number = termin) {
    setBulan(nextBulan);
    setTahun(nextTahun);
    setTermin(nextTermin);
    const p = buildPeriode(nextBulan, nextTahun, nextTermin);
    // Profil Master ikut periode yang sama agar simpan/verifikasi/log
    // konsisten (server memakai periode deklarasi sebagai otoritatif).
    setPreview((prev) =>
      prev.map((r) => ({
        ...r,
        periode: p,
        ...(r.profil ? { profil: { ...r.profil, periode: p } } : {}),
      }))
    );
  }

  async function handleSave() {
    if (preview.length === 0 || saving) return;
    setSaving(true);
    setSaveResult(null);
    // Chunked upload: 10.000+ baris dikirim per batch kecil + progress.
    setSaveProgress({ done: 0, total: Math.max(1, Math.ceil(preview.length / 500)) });
    try {
      const result = await saveFeeImport(
        {
          rows: preview,
          fileName: fileMeta?.name ?? "rekap-fee.xlsx",
          periode: buildPeriode(bulan, tahun, termin),
        },
        (p) => setSaveProgress({ done: p.done, total: p.total })
      );
      // Tripwire mapping-loss: server menggema jumlah yang diterima vs
      // tersimpan. Preview bernominal tapi storedSum 0 = mapping rusak.
      if (result.receivedSum > 0 && result.storedSum === 0) {
        throw new Error(
          `Server menerima total ${formatRupiah(result.receivedSum)} tetapi menyimpan Rp 0 ` +
            `(${result.upserted} baris). Pemetaan kolom fee gagal — data TIDAK disimpan benar, periksa diagnostik kolom sebelum mengulang.`
        );
      }
      setSaveResult(
        `${result.upserted} baris periode ${formatPeriode(result.periode)} tersimpan ke database` +
          (result.profilesUpserted > 0
            ? ` (${result.profilesUpserted} profil + ${result.detailsUpserted} rincian modul Master)`
            : "") +
          (result.zeroRows > 0 ? ` (${result.zeroRows} baris bernilai Rp 0).` : ".") +
          (result.skipped > 0
            ? ` ${result.skipped} baris dilewati server (PPID kosong/tak valid) — periksa baris tersebut di file sumber.`
            : "")
      );
      // Batch terisolasi: masalah batch dicatat server walau tiap baris
      // akhirnya pulih via fallback per-baris. Tampilkan ringkas di UI +
      // detail penuh di konsol agar kegagalan tak pernah sunyi.
      if (result.batchErrors.length > 0) {
        console.error(
          `[fee-rekap] ${result.batchErrors.length} batch terisolasi saat simpan ${fileMeta?.name ?? ""}:`,
          result.batchErrors
        );
        setSaveResult(
          (prev) =>
            `${prev ?? ""} (+${result.batchErrors.length} batch sempat gagal lalu dipulihkan per baris — detail di konsol browser).`
        );
      }
      setToast("Rekap fee tersimpan — tabel monitoring diperbarui.");
      setPreview([]);
      setFileMeta(null);
      if (fileInputRef.current) fileInputRef.current.value = "";
      // Refresh daftar + log agar data langsung muncul tanpa reload browser.
      // Bila filter periode aktif berbeda dari periode yang baru disimpan,
      // alihkan filter ke periode tersebut (efek loadPage muat ulang dengan
      // filter baru); bila sudah cocok, muat ulang langsung di sini.
      if (periode !== result.periode) {
        setPeriode(result.periode);
        setPage(1);
      } else {
        await loadPage();
      }
      await loadLogs();
      // Verifikasi silang DB: baca ulang SELURUH baris periode yang baru
      // disimpan (bukan hanya 1.000 pertama) agar admin melihat N baris /
      // total / baris nol yang akurat — cross-check terhadap file master,
      // mis. loket 53JCUM03019BGRLM.
      try {
        const verify = await fetchAllFeeList({ periode: result.periode });
        // totalFee sudah integer bulat (parseAmount + Math.round di
        // service) sehingga reduce di sini presisi.
        const sum = verify.data.reduce((s, r) => s + r.totalFee, 0);
        const zeros = verify.data.filter((r) => r.totalFee === 0).length;
        setVerifyInfo({
          periode: result.periode,
          rows: verify.data.length,
          total: verify.total,
          sum,
          zeros,
          truncated: verify.truncated,
        });
      } catch {
        setVerifyInfo(null);
      }
      // Rekonsiliasi level-PPID: pastikan SETIAP PPID preview ada di DB
      // (fee_loket ATAU loket_profiles). Hitungan baris/sum tidak bisa
      // menangkap PPID yang terlewat — daftar missing-nya yang bisa.
      try {
        const recon = await verifyFeeImport(
          preview.map((r) => r.ppid),
          result.periode
        );
        if (recon.missingCount > 0) {
          throw new Error(
            `${recon.missingCount} dari ${recon.total} PPID TIDAK masuk database ` +
              `periode ${formatPeriode(recon.periode)} (contoh: ${recon.missing.slice(0, 5).join(", ")}). ` +
              `Data tidak sinkron — simpan ulang atau periksa diagnostik sebelum lanjut.`
          );
        }
        setSaveResult(
          (prev) =>
            `${prev ?? ""} Verifikasi DB: ${recon.found}/${recon.total} PPID cocok.`
        );
      } catch (err) {
        // Gagal verifikasi (atau ada yang hilang) = kegagalan simpan.
        throw err instanceof Error ? err : new Error("Verifikasi PPID gagal.");
      }
    } catch (err) {
      setSaveResult(null);
      setParseError(err instanceof Error ? err.message : "Gagal menyimpan.");
    } finally {
      setSaving(false);
      setSaveProgress(null);
    }
  }

  /** Hapus baris fee terkonfirmasi (ADMIN) lalu muat ulang tabel. */
  async function handleDeleteConfirm() {
    if (!deleteTarget || deleting) return;
    setDeleting(true);
    setDeleteError(null);
    try {
      const result = await deleteFeeRows([deleteTarget.id]);
      const label = `${deleteTarget.ppid} · ${formatPeriode(deleteTarget.periode)}`;
      setDeleteTarget(null);
      // Tutup modal slip bila baris yang sedang dibuka ikut terhapus.
      setSelected((prev) =>
        prev && prev.id === deleteTarget.id ? null : prev
      );
      setToast(`Fee ${label} dihapus (${result.deleted} baris).`);
      await loadPage();
      // Bila baris terakhir di halaman ini terhapus, mundur satu halaman
      // agar user tak mendarat di halaman kosong.
      if (rows.length <= 1 && safePage > 1) setPage(safePage - 1);
    } catch (err) {
      setDeleteError(err instanceof Error ? err.message : "Gagal menghapus fee.");
    } finally {
      setDeleting(false);
    }
  }

  /** Reset TOTAL database fee terkonfirmasi (ADMIN): details + profiles + legacy. */
  async function handleDropAllConfirm() {
    if (dropping) return;
    setDropping(true);
    setDropError(null);
    try {
      const result = await dropAllFeeData();
      setDropOpen(false);
      setPreview([]);
      setFileMeta(null);
      setSaveResult(null);
      setVerifyInfo(null);
      resetFilter();
      setSelected(null);
      clearModalLookup();
      setToast(
        `Seluruh data fee dihapus — ${result.profiles} profil, ${result.details} rincian, ${result.feeLoket} baris legacy, ${result.uploadLogs} log upload. Siap re-import bersih.`
      );
      await loadPage();
      await loadLogs();
    } catch (err) {
      setDropError(err instanceof Error ? err.message : "Gagal menghapus data.");
    } finally {
      setDropping(false);
    }
  }

  const isAdmin = role === "ADMIN";
  const previewPeriode = preview[0]?.periode ?? buildPeriode(bulan, tahun, termin);
  const hasQuery = committedQuery.trim() !== "";

  return (
    <div className="space-y-5">
      {/* Banner */}
      <section className="relative overflow-hidden rounded-2xl bg-gradient-to-r from-slate-900 via-blue-900 to-cyan-700 p-6 text-white shadow-lg shadow-blue-900/20 sm:p-8 print:hidden">
        <div className="relative flex flex-wrap items-center gap-4">
          <span className="flex size-12 items-center justify-center rounded-xl bg-white/10 ring-1 ring-white/20">
            <Wallet className="size-6 text-emerald-300" aria-hidden />
          </span>
          <div className="min-w-0 flex-1">
            <h1 className="text-xl font-extrabold tracking-tight sm:text-2xl">
              Rekapitulasi Fee Loket / Agen
            </h1>
            <p className="mt-1 text-sm text-blue-100">
              Pencarian model sheet &ldquo;Cari Data&rdquo; + upload rekap Excel
              admin (tersimpan di database).
            </p>
          </div>
          <div
            role="tablist"
            aria-label="Pilih tampilan"
            className="inline-flex items-center gap-1 rounded-full border border-white/20 bg-white/10 p-1 backdrop-blur"
          >
            {(
              [
                { key: "monitoring", label: "Monitoring Fee" },
                { key: "upload", label: "Upload Excel" },
              ] as const
            ).map((t) => (
              <button
                key={t.key}
                type="button"
                role="tab"
                aria-selected={tab === t.key}
                onClick={() => setTab(t.key)}
                className={cn(
                  "cursor-pointer rounded-full px-4 py-1.5 text-xs font-semibold whitespace-nowrap transition-all",
                  tab === t.key
                    ? "bg-white text-slate-900 shadow"
                    : "text-blue-100 hover:text-white"
                )}
              >
                {t.label}
              </button>
            ))}
          </div>
        </div>
      </section>

      {tab === "monitoring" ? (
        <>
          {/* Stat cards */}
          <section className="grid gap-3 sm:grid-cols-3 print:hidden">
            <StatCard
              title="Total Loket Terdaftar"
              value={listLoading ? "…" : String(summary.totalLoket)}
              subtitle={
                periode === "SEMUA"
                  ? `${listTotal} baris fee di database`
                  : `${listTotal} baris fee · periode ${formatPeriode(periode)}`
              }
              icon={<Store className="size-5 text-slate-500" aria-hidden />}
              accent="slate"
            />
            <StatCard
              title="Total Fee Terbayar"
              value={listLoading ? "…" : formatRupiah(summary.totalTerbayarAktif)}
              subtitle={
                periode === "SEMUA"
                  ? `Periode aktif: ${summary.latestPeriode === "" ? "—" : formatPeriode(summary.latestPeriode)}`
                  : `Periode aktif: ${formatPeriode(periode)}`
              }
              icon={<Banknote className="size-5 text-emerald-600" aria-hidden />}
              accent="emerald"
            />
            <StatCard
              title="Periode Data Terbaru"
              value={summary.latestPeriode === "" ? "—" : formatPeriode(summary.latestPeriode)}
              subtitle={`${periods.length} periode tersedia`}
              icon={<CalendarClock className="size-5 text-blue-700" aria-hidden />}
              accent="blue"
            />
          </section>

          {/* Baris pencarian ala Cari: "Masukan PPID ... : [input]" */}
          <section className="cf-card p-4 sm:p-5 print:hidden">
            <div className="grid grid-cols-1 items-center gap-2 sm:grid-cols-[220px_12px_1fr_auto]">
              <p className="text-sm font-medium text-slate-700">
                Masukan PPID Lengkap / Kode PPID
              </p>
              <p aria-hidden className="hidden text-sm text-slate-400 sm:block">:</p>
              <div className="relative">
                <Search
                  className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-slate-400"
                  aria-hidden
                />
                <input
                  type="search"
                  value={search}
                  onChange={(e) => handleSearchChange(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && search.trim() !== "") {
                      setCommittedQuery(search.trim());
                      startLookup();
                    }
                    if (e.key === "Escape") resetFilter();
                  }}
                  placeholder="cth: MUCSPA63640PSIND"
                  aria-label="Masukan PPID Lengkap atau Kode PPID"
                  autoComplete="off"
                  className="w-full rounded-lg border border-slate-200 bg-slate-50 py-2.5 pr-9 pl-9 font-mono text-sm font-bold tracking-wide text-slate-900 uppercase placeholder:font-sans placeholder:font-normal placeholder:normal-case placeholder:text-slate-400 focus:border-emerald-500 focus:bg-white focus:ring-2 focus:ring-emerald-200 focus:outline-none"
                />
                {search !== "" && (
                  <button
                    type="button"
                    onClick={resetFilter}
                    aria-label="Bersihkan pencarian"
                    className="absolute top-1/2 right-2.5 -translate-y-1/2 rounded p-0.5 text-slate-400 hover:text-slate-700"
                  >
                    <X className="size-4" aria-hidden />
                  </button>
                )}
              </div>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setCommittedQuery(search.trim());
                    startLookup();
                  }}
                  disabled={search.trim() === ""}
                  className="inline-flex flex-1 items-center justify-center gap-2 rounded-lg bg-gradient-to-r from-blue-700 to-cyan-600 px-5 py-2.5 text-sm font-semibold text-white shadow-sm transition-opacity hover:opacity-90 disabled:opacity-50 sm:flex-none"
                >
                  <Search className="size-4" aria-hidden />
                  Cari Data
                </button>
                <button
                  type="button"
                  onClick={resetFilter}
                  className="inline-flex items-center justify-center gap-2 rounded-lg border border-slate-200 bg-white px-4 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-50"
                >
                  <RotateCcw className="size-4" aria-hidden />
                  Reset
                </button>
              </div>
            </div>
            <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-dashed border-slate-200 pt-3">
              <label className="flex items-center gap-2 text-xs font-semibold text-slate-600">
                Periode
                <select
                  value={periode}
                  onChange={(e) => {
                    setPeriode(e.target.value);
                    setPage(1);
                  }}
                  className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-700 focus:border-emerald-500 focus:ring-2 focus:ring-emerald-200 focus:outline-none"
                >
                  <option value="SEMUA">Semua Periode</option>
                  {periods.map((p) => (
                    <option key={p} value={p}>
                      {formatPeriode(p)}
                    </option>
                  ))}
                </select>
              </label>
              <div className="ml-auto flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => void downloadExcel()}
                  disabled={listTotal === 0 || exporting !== null}
                  className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-slate-900 px-3.5 py-2 text-xs font-semibold text-white hover:opacity-90 disabled:opacity-40"
                >
                  <Download className="size-3.5" aria-hidden />
                  {exporting === "xlsx" ? "Menyiapkan…" : "Excel"}
                </button>
                <button
                  type="button"
                  onClick={() => void downloadCsv()}
                  disabled={listTotal === 0 || exporting !== null}
                  className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-40"
                >
                  <FileSpreadsheet className="size-3.5" aria-hidden />
                  {exporting === "csv" ? "Menyiapkan…" : "CSV"}
                </button>
              </div>
            </div>
          </section>

          {/* Kartu profil + fee — 100% dari data fee (tanpa master) */}
          {hasQuery && !listLoading && !listError && !agentProfile && serverSearching && (
            <div className="flex items-center justify-center gap-2 rounded-2xl border border-slate-200 bg-white py-8 text-center">
              <p className="text-xs font-semibold text-slate-500">
                Mencari profil agen di database…
              </p>
            </div>
          )}
          {hasQuery && !listLoading && !listError && !agentProfile && !serverSearching && (
            <div className="flex flex-col items-center justify-center rounded-2xl border-2 border-dashed border-slate-300 bg-white py-12 text-center">
              <SearchX className="mb-3 size-8 text-slate-300" aria-hidden />
              <p className="text-sm font-semibold text-slate-900">PPID tidak ditemukan di data fee</p>
              <p className="mt-1 max-w-md text-xs leading-relaxed text-slate-500">
                Tidak ada baris fee dengan PPID &ldquo;{committedQuery}&rdquo;.
                Periksa kode atau impor datanya via tab Upload Excel.
              </p>
            </div>
          )}
          {agentProfile && (
            <section
              aria-label="Hasil pencarian agen"
              className="print-paper overflow-hidden rounded-2xl border-2 border-slate-800 bg-white shadow-lg shadow-slate-900/10"
            >
              <div className="flex flex-wrap items-center gap-3 border-b-2 border-slate-800 bg-slate-50 px-4 py-3 sm:px-6">
                <p className="min-w-0 text-sm text-slate-700">
                  Masukan PPID Lengkap / Kode PPID :{" "}
                  <span className="font-mono text-base font-extrabold tracking-wide text-slate-900 uppercase">
                    {committedQuery === "" ? "—" : committedQuery}
                  </span>
                  {profileFromServer && (
                    <span className="ml-2 rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-bold text-amber-800">
                      Ditemukan di database (pencarian server)
                    </span>
                  )}
                </p>
                <span className="ml-auto flex gap-2 print:hidden">
                  <button
                    type="button"
                    onClick={() =>
                      void copyText(
                        lookupProfile
                          ? buildCariSlipText(lookupProfile, lookupDetails)
                          : buildFeeAgentSlipText(agentProfile, agentFees)
                      )
                    }
                    className={cn(
                      "inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold text-white",
                      copied ? "bg-emerald-600" : "bg-slate-900 hover:opacity-90"
                    )}
                  >
                    {copied ? <Check className="size-3.5" aria-hidden /> : <Copy className="size-3.5" aria-hidden />}
                    {copied ? "Tersalin!" : "Salin"}
                  </button>
                  <button
                    type="button"
                    onClick={() => void downloadSlipNodePng(cardSlipRef.current, cardSlipFile)}
                    disabled={imgBusy !== null}
                    title="Unduh slip sebagai gambar PNG"
                    className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white shadow-sm hover:bg-emerald-500 disabled:opacity-60"
                  >
                    {imgBusy === "png" ? (
                      <Loader2 className="size-3.5 animate-spin" aria-hidden />
                    ) : (
                      <Download className="size-3.5" aria-hidden />
                    )}
                    {imgBusy === "png" ? "Merender…" : "Download PNG"}
                  </button>
                  <button
                    type="button"
                    onClick={() => void copySlipNodeImage(cardSlipRef.current, cardSlipFile, "card")}
                    disabled={imgBusy !== null}
                    title="Salin slip sebagai gambar ke clipboard"
                    aria-live="polite"
                    className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-1.5 text-xs font-semibold text-emerald-700 hover:bg-emerald-100 disabled:opacity-60"
                  >
                    {imgBusy === "copy" ? (
                      <Loader2 className="size-3.5 animate-spin" aria-hidden />
                    ) : imgCopied === "card" ? (
                      <Check className="size-3.5" aria-hidden />
                    ) : (
                      <ImageIcon className="size-3.5" aria-hidden />
                    )}
                    {imgBusy === "copy"
                      ? "Menyalin…"
                      : imgCopied === "card"
                        ? "Tersalin!"
                        : "Salin Gambar"}
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      void copySlipNodeImage(
                        cardSummaryRef.current,
                        cardSlipFile,
                        "card-summary",
                        "summary"
                      )
                    }
                    disabled={imgBusy !== null}
                    title="Salin slip ringkas (profil + rekap fee, tanpa tabel rincian) ke clipboard"
                    aria-live="polite"
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-60"
                  >
                    {imgBusy === "copy" ? (
                      <Loader2 className="size-3.5 animate-spin" aria-hidden />
                    ) : imgCopied === "card-summary" ? (
                      <Check className="size-3.5 text-emerald-600" aria-hidden />
                    ) : (
                      <FileText className="size-3.5" aria-hidden />
                    )}
                    {imgBusy === "copy"
                      ? "Menyalin…"
                      : imgCopied === "card-summary"
                        ? "Tersalin!"
                        : "Salin Slip Ringkas"}
                  </button>
                  <button
                    type="button"
                    onClick={() => window.print()}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                  >
                    <Printer className="size-3.5" aria-hidden />
                    Cetak / PDF
                  </button>
                </span>
              </div>
              {imgError && (
                <p role="alert" className="border-b border-red-200 bg-red-50 px-4 py-2 text-xs font-medium text-red-700 sm:px-6">
                  {imgError}
                </p>
              )}
              <div ref={cardSlipRef} className="bg-white">
              <div aria-hidden className="border-t border-dashed border-slate-400" />
              {lookupLoading ? (
                <p role="status" className="flex items-center gap-2 px-4 py-4 text-sm text-slate-500 sm:px-6">
                  <Loader2 className="size-4 animate-spin text-cyan-600" aria-hidden />
                  Memuat slip Master…
                </p>
              ) : lookupProfile ? (
                <CariSlipGrid
                  profile={lookupProfile}
                  details={lookupDetails}
                  legacy={lookupLegacy}
                  summaryRef={cardSummaryRef}
                />
              ) : (
                <>
                  {/* Fallback virtual dari baris fee (data legacy / lookup gagal). */}
                  {lookupError && (
                    <p role="alert" className="mx-4 mt-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs font-medium text-amber-700 sm:mx-6">
                      Rincian Master tak termuat ({lookupError}) — menampilkan ringkasan fee.
                    </p>
                  )}
                  {/* Ringkasan virtual (tanpa Master) — tetap bisa disalin
                      sebagai gambar ringkas lewat `cardSummaryRef`. */}
                  <div ref={cardSummaryRef} className="bg-white">
                    <dl className="px-4 py-3 sm:px-6">
                      <SlipRow label="PPID" value={agentProfile.ppid} mono />
                      <SlipRow label="Nama Loket / Agen" value={agentProfile.namaLoket} />
                      <SlipRow
                        label="Periode"
                        value={
                          agentProfile.periods.length === 0
                            ? "—"
                            : agentProfile.periods.length === 1
                              ? formatPeriode(agentProfile.periods[0] ?? "")
                              : `Semua (${agentProfile.periods.length} periode)`
                        }
                      />
                      <SlipRow
                        label="Status Pembayaran"
                        value={agentProfile.status === "TERBAYAR" ? "Terbayar" : "Pending"}
                      />
                      <SlipRow label="Total Fee" value={formatRupiah(agentProfile.totalFee)} />
                    </dl>
                  </div>
                  <div aria-hidden className="border-t border-dashed border-slate-400" />
                  {/* Rincian Fee per periode untuk PPID ini */}
                  <div className="bg-slate-50/60 px-4 py-3 sm:px-6">
                    <p className="mb-2 text-[11px] font-bold tracking-widest text-slate-500 uppercase">
                      Rincian Fee {periode !== "SEMUA" && `· ${formatPeriode(periode)}`}
                    </p>
                    {agentFees.length === 0 ? (
                      <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs font-medium text-amber-700">
                        Belum ada data fee untuk PPID ini
                        {periode !== "SEMUA" && ` pada ${formatPeriode(periode)}`} — Admin dapat
                        mengimpor via tab Upload Excel.
                      </p>
                    ) : (
                      <ul className="space-y-2">
                        {agentFees.map((f) => (
                          <li
                            key={f.id}
                            className="flex flex-wrap items-center gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2.5"
                          >
                            <span className="text-xs font-bold text-slate-700">
                              {formatPeriode(f.periode)}
                            </span>
                            <span
                              className={cn(
                                "inline-flex rounded-full border px-2 py-0.5 text-[11px] font-semibold",
                                f.status === "TERBAYAR"
                                  ? "border-emerald-200 bg-emerald-50 text-emerald-700"
                                  : "border-amber-200 bg-amber-50 text-amber-700"
                              )}
                            >
                              {f.status === "TERBAYAR" ? "Terbayar" : "Pending"}
                            </span>
                            <span className="ml-auto text-sm font-extrabold text-emerald-700">
                              {formatRupiah(f.totalFee)}
                            </span>
                            <button
                              type="button"
                              onClick={() => openDetail(f)}
                              className="rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                            >
                              Detail
                            </button>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                </>
              )}
              <p className="px-4 py-2.5 font-mono text-[11px] text-slate-400 sm:px-6">
                Sumber: {lookupProfile ? "loket_profiles + rincian modul (Excel Master)" : "fee_loket (data Excel)"} · CultFlow Workspace
              </p>
              </div>
            </section>
          )}

          {/* Tabel rekap */}
          <section className="cf-card overflow-hidden print:hidden">
            <div className="flex items-center justify-between gap-3 border-b border-slate-200 px-4 py-3">
              <h2 className="text-sm font-bold text-slate-900">Rekapitulasi Fee</h2>
              <p className="text-xs text-slate-500" aria-live="polite">
                {listLoading
                  ? "Memuat…"
                  : listTotal === 0
                    ? "0 data"
                    : `Menampilkan ${rangeStart}–${rangeEnd} dari ${listTotal} data`}
                {periode !== "SEMUA" && ` · ${formatPeriode(periode)}`}
              </p>
            </div>
            {listLoading ? (
              <div className="space-y-2 p-4" role="status" aria-label="Memuat fee">
                {Array.from({ length: 6 }).map((_, i) => (
                  <div key={i} className="h-9 animate-pulse rounded-lg bg-slate-100" />
                ))}
              </div>
            ) : listError ? (
              <div className="flex flex-col items-center gap-3 p-10 text-center">
                <p className="font-semibold text-slate-900">Gagal memuat fee</p>
                <p className="max-w-md text-sm text-slate-500">{listError}</p>
                <button
                  type="button"
                  onClick={() => void loadPage()}
                  className="rounded-lg border border-slate-200 px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50"
                >
                  Coba Lagi
                </button>
              </div>
            ) : listTotal === 0 && !hasQuery && periode === "SEMUA" ? (
              <div className="flex flex-col items-center justify-center px-4 py-16 text-center">
                <span className="mb-4 flex size-14 items-center justify-center rounded-2xl border border-slate-200 bg-slate-50">
                  <Inbox className="size-7 text-slate-300" aria-hidden />
                </span>
                <p className="text-sm font-semibold text-slate-900">Belum ada data fee</p>
                <p className="mt-1 max-w-md text-xs leading-relaxed text-slate-500">
                  Database fee_loket masih kosong. Admin dapat mengimpor rekap
                  bulanan melalui tab Upload Excel.
                </p>
                <button
                  type="button"
                  onClick={() => setTab("upload")}
                  className="mt-4 inline-flex items-center gap-2 rounded-lg bg-slate-900 px-4 py-2 text-sm font-semibold text-white hover:opacity-90"
                >
                  <Upload className="size-4" aria-hidden />
                  Buka Upload Excel
                </button>
              </div>
            ) : listTotal === 0 ? (
              <div className="flex flex-col items-center justify-center px-4 py-16 text-center">
                <span className="mb-4 flex size-14 items-center justify-center rounded-2xl border border-slate-200 bg-slate-50">
                  <Inbox className="size-7 text-slate-300" aria-hidden />
                </span>
                <p className="text-sm font-semibold text-slate-900">Data tidak ditemukan</p>
                <p className="mt-1 max-w-md text-xs leading-relaxed text-slate-500">
                  Tidak ada fee yang cocok untuk pencarian &ldquo;{committedQuery}&rdquo;
                  {periode !== "SEMUA" && ` pada periode ${formatPeriode(periode)}`}.
                </p>
                <button
                  type="button"
                  onClick={resetFilter}
                  className="mt-4 inline-flex items-center gap-2 rounded-lg border border-slate-200 px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50"
                >
                  <RotateCcw className="size-4" aria-hidden />
                  Reset Filter
                </button>
              </div>
            ) : (
              <>
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[860px] text-left text-sm">
                    <thead>
                      <tr className="border-b border-slate-200 bg-slate-900 text-xs tracking-wider text-slate-200 uppercase">
                        <th scope="col" className="px-4 py-3 font-semibold">No</th>
                        <th scope="col" className="px-4 py-3 font-semibold">PPID</th>
                        <th scope="col" className="px-4 py-3 font-semibold">Nama Loket / Agen</th>
                        <th scope="col" className="px-4 py-3 font-semibold">Periode</th>
                        <th scope="col" className="px-4 py-3 text-right font-semibold">Total Fee (Rp)</th>
                        <th scope="col" className="px-4 py-3 font-semibold">Status Pembayaran</th>
                        <th scope="col" className="px-4 py-3 text-right font-semibold">Aksi</th>
                      </tr>
                    </thead>
                    <tbody>
                      {rows.map((row, i) => (
                        <tr
                          key={row.id}
                          className="border-b border-slate-100 transition-colors last:border-0 hover:bg-emerald-50/50"
                        >
                          <td className="px-4 py-3 text-slate-400">
                            {(safePage - 1) * PAGE_SIZE + i + 1}
                          </td>
                          <td className="px-4 py-3 font-mono text-xs font-bold text-blue-700">
                            {row.ppid}
                          </td>
                          <td className="px-4 py-3 font-semibold text-slate-900">
                            {displayNamaLoket(row) === "" ? "—" : displayNamaLoket(row)}
                          </td>
                          <td className="px-4 py-3 text-slate-600">
                            {formatPeriode(row.periode)}
                          </td>
                          <td className="px-4 py-3 text-right font-bold text-emerald-700">
                            {formatRupiah(row.totalFee)}
                          </td>
                          <td className="px-4 py-3">
                            <span
                              className={cn(
                                "inline-flex rounded-full border px-2 py-0.5 text-xs font-semibold",
                                row.status === "TERBAYAR"
                                  ? "border-emerald-200 bg-emerald-50 text-emerald-700"
                                  : "border-amber-200 bg-amber-50 text-amber-700"
                              )}
                            >
                              {row.status === "TERBAYAR" ? "Terbayar" : "Pending"}
                            </span>
                          </td>
                          <td className="px-4 py-3">
                            <span className="flex items-center justify-end gap-1.5">
                              <button
                                type="button"
                                onClick={() => openDetail(row)}
                                className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                              >
                                Detail
                              </button>
                              <button
                                type="button"
                                onClick={() => openDetail(row)}
                                title="Cetak / Export PDF ringkas"
                                aria-label={`Cetak slip ${row.ppid}`}
                                className="rounded-lg border border-slate-200 p-1.5 text-slate-500 hover:bg-slate-50 hover:text-slate-900"
                              >
                                <Printer className="size-4" aria-hidden />
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setDeleteTarget(row);
                                  setDeleteError(null);
                                }}
                                title={isAdmin ? "Hapus baris fee ini" : "Khusus ADMIN"}
                                aria-label={`Hapus fee ${row.ppid} ${formatPeriode(row.periode)}`}
                                disabled={!isAdmin}
                                className="rounded-lg border border-slate-200 p-1.5 text-slate-500 hover:border-red-200 hover:bg-red-50 hover:text-red-600 disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:border-slate-200 disabled:hover:bg-transparent disabled:hover:text-slate-500"
                              >
                                <Trash2 className="size-4" aria-hidden />
                              </button>
                            </span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 bg-slate-50/60 px-4 py-3">
                  <p className="text-xs font-medium text-slate-500">
                    Hal {safePage}/{totalPages}
                    {listTotal > 0 && (
                      <span className="ml-2 text-slate-400">
                        ({rangeStart}–{rangeEnd} dari {listTotal} baris)
                      </span>
                    )}
                    {hasMorePages && (
                      <span className="ml-2 text-slate-400">
                        · ada baris di halaman berikutnya
                      </span>
                    )}
                  </p>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => setPage((p) => Math.max(1, p - 1))}
                      disabled={safePage <= 1}
                      aria-label="Halaman sebelumnya"
                      className="rounded-lg border border-slate-200 bg-white p-2 text-slate-600 hover:bg-slate-100 disabled:opacity-40"
                    >
                      <ChevronLeft className="size-4" aria-hidden />
                    </button>
                    {pageNumbers().map((n) => (
                      <button
                        key={n}
                        type="button"
                        onClick={() => setPage(n)}
                        aria-current={n === safePage ? "page" : undefined}
                        className={cn(
                          "min-w-9 rounded-lg px-2.5 py-2 text-xs font-semibold",
                          n === safePage
                            ? "bg-slate-900 text-white"
                            : "border border-slate-200 bg-white text-slate-600 hover:bg-slate-100"
                        )}
                      >
                        {n}
                      </button>
                    ))}
                    <button
                      type="button"
                      onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                      disabled={safePage >= totalPages}
                      aria-label="Halaman berikutnya"
                      className="rounded-lg border border-slate-200 bg-white p-2 text-slate-600 hover:bg-slate-100 disabled:opacity-40"
                    >
                      <ChevronRight className="size-4" aria-hidden />
                    </button>
                  </div>
                </div>
              </>
            )}
          </section>
        </>
      ) : (
        <>
          {/* Upload zone */}
          <section className="cf-card space-y-4 p-4 sm:p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-sm font-bold text-slate-900">
                Upload Rekap Excel Bulanan
              </h2>
              {!isAdmin && (
                <span className="inline-flex items-center gap-1.5 rounded-full border border-amber-200 bg-amber-50 px-2.5 py-1 text-xs font-semibold text-amber-700">
                  <ShieldAlert className="size-3.5" aria-hidden />
                  Mode demo — tombol Simpan khusus ADMIN
                </span>
              )}
            </div>
            <div
              onDragOver={(e) => {
                e.preventDefault();
                setDragOver(true);
              }}
              onDragLeave={() => setDragOver(false)}
              onDrop={(e) => {
                e.preventDefault();
                setDragOver(false);
                pickFile(e.dataTransfer.files?.[0]);
              }}
              className={cn(
                "relative flex cursor-pointer flex-col items-center justify-center gap-2 rounded-2xl border-2 border-dashed p-8 text-center transition-colors",
                dragOver
                  ? "border-emerald-500 bg-emerald-50"
                  : "border-slate-200 bg-slate-50/50 hover:border-emerald-300 hover:bg-white"
              )}
            >
              <FileUp className="size-8 text-emerald-600" aria-hidden />
              <p className="text-sm font-semibold text-slate-900">
                Seret file ke sini atau klik untuk memilih
              </p>
              <p className="text-xs text-slate-500">
                .xlsx / .xls / .xlsb — maks {MAX_FEE_EXCEL_SIZE_BYTES / 1024 / 1024} MB ·
                header wajib PPID + Nama + Fee
              </p>
              <input
                ref={fileInputRef}
                type="file"
                accept=".xlsx,.xls,.xlsb"
                onChange={(e) => {
                  pickFile(e.target.files?.[0]);
                  e.target.value = "";
                }}
                aria-label="Pilih file Excel"
                className="absolute inset-0 cursor-pointer opacity-0"
              />
            </div>
            {fileMeta && (
              <p className="truncate rounded-lg border border-slate-200 bg-white px-3 py-2 font-mono text-xs text-slate-700">
                {fileMeta.name}{" "}
                <span className="text-slate-400">
                  ({formatFileSize(fileMeta.size)}
                  {fileMeta.sheet ? ` · sheet: ${fileMeta.sheet}` : ""}
                  {fileMeta.headerRow ? ` · header baris ${fileMeta.headerRow}` : ""})
                </span>
              </p>
            )}
            {parsing && (
              <p role="status" className="flex items-center gap-2 text-sm font-medium text-blue-700">
                <Loader2 className="size-4 animate-spin" aria-hidden />
                Membaca file Excel…
              </p>
            )}
            {parseError && (
              <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs font-medium text-red-700">
                {parseError}
              </p>
            )}

            {preview.length > 0 && (
              <div className="space-y-3 rounded-xl border border-slate-200 bg-slate-50/60 p-4">
                <div className="flex flex-wrap items-center gap-3">
                  <p className="text-sm font-bold text-slate-900">
                    Preview {Math.min(preview.length, PREVIEW_LIMIT)} dari{" "}
                    {preview.length} baris
                    {skipped > 0 && (
                      <span className="font-normal text-slate-500">
                        {" "}· {skipped} baris kosong dilewati
                      </span>
                    )}
                  </p>
                  {detectedCols && (
                    <p
                      aria-live="polite"
                      className="w-full rounded-lg border border-cyan-200 bg-cyan-50 px-3 py-1.5 font-mono text-[11px] leading-relaxed text-cyan-800"
                    >
                      Kolom terdeteksi: PPID→{detectedCols.ppid || "—"} · Nama→
                      {detectedCols.nama || "—"} · Fee→{detectedCols.fee || "—"}
                      {detectedCols.potongan.length > 0 &&
                        ` · Potongan→${detectedCols.potongan.join(", ")}`}
                      {detectedCols.status !== "" && ` · Status→${detectedCols.status}`}
                    </p>
                  )}
                  {parseAudit && parseAudit.allZero && (
                    <div
                      role="alert"
                      className="w-full space-y-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2"
                    >
                      <p className="text-xs font-bold text-red-700">
                        Peringatan: seluruh {parseAudit.totalRows} baris terbaca Rp 0.
                      </p>
                      <p className="text-xs leading-relaxed text-red-600">
                        Kemungkinan penyebab: (1) kolom fee salah petakan — cocokkan
                        dengan baris &ldquo;Kolom terdeteksi&rdquo; di atas; (2) sel
                        fee berupa formula tanpa nilai tersimpan — buka file di
                        Excel lalu Save agar nilai terhitung, kemudian unggah
                        ulang
                        {parseAudit.formulaWithoutValue > 0 &&
                          ` (terdeteksi ${parseAudit.formulaWithoutValue} sel)`}
                        ; (3) bandingkan sampel mentah di bawah.
                      </p>
                      {parseAudit.samples.length > 0 && (
                        <details className="rounded-lg border border-red-200 bg-white p-2">
                          <summary className="cursor-pointer text-xs font-semibold text-slate-700">
                            Diagnostik: 5 baris pertama (nilai mentah vs hasil)
                          </summary>
                          <div className="mt-2 overflow-x-auto">
                            <table className="w-full min-w-[520px] text-left font-mono text-[11px]">
                              <thead>
                                <tr className="text-slate-500">
                                  <th scope="col" className="px-2 py-1">Baris Excel</th>
                                  <th scope="col" className="px-2 py-1">PPID</th>
                                  <th scope="col" className="px-2 py-1">Sel fee mentah</th>
                                  <th scope="col" className="px-2 py-1">Hasil</th>
                                  <th scope="col" className="px-2 py-1">Formula?</th>
                                </tr>
                              </thead>
                              <tbody>
                                {parseAudit.samples.map((s) => (
                                  <tr key={`${s.matrixRow}-${s.ppid}`} className="border-t border-slate-100">
                                    <td className="px-2 py-1">{s.matrixRow + 1}</td>
                                    <td className="px-2 py-1">{s.ppid === "" ? "—" : s.ppid}</td>
                                    <td className="px-2 py-1">{JSON.stringify(s.raw) ?? "—"}</td>
                                    <td className="px-2 py-1">{formatRupiah(s.parsed)}</td>
                                    <td className="px-2 py-1">{s.hasFormula ? "Ya" : "Tidak"}</td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                          <button
                            type="button"
                            onClick={() => {
                              const dump = {
                                file: fileMeta,
                                columns: detectedCols,
                                audit: parseAudit,
                              };
                              const blob = new Blob(
                                [JSON.stringify(dump, null, 2)],
                                { type: "application/json;charset=utf-8" }
                              );
                              downloadBlob(blob, "fee-diagnostik.json");
                            }}
                            className="mt-2 inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                          >
                            <Download className="size-3.5" aria-hidden />
                            Unduh JSON diagnostik
                          </button>
                        </details>
                      )}
                      {fileMeta?.sheetsDebug && fileMeta.sheetsDebug.length > 0 && (
                        <details className="rounded-lg border border-slate-200 bg-white p-2">
                          <summary className="cursor-pointer text-xs font-semibold text-slate-700">
                            Transparansi per sheet: sel mentah + hasil baca (
                            {fileMeta.sheetsDebug.length} sheet)
                          </summary>
                          <div className="mt-2 space-y-3">
                            {fileMeta.sheetsDebug.map((s) => (
                              <div
                                key={s.name}
                                className="rounded-lg border border-slate-100 p-2"
                              >
                                <p className="text-xs font-bold text-slate-800">
                                  {s.name}{" "}
                                  <span className="ml-1 rounded-full bg-slate-100 px-2 py-0.5 font-mono text-[10px] font-semibold text-slate-600">
                                    {s.kind}
                                  </span>
                                </p>
                                <p className="mt-1 font-mono text-[11px] leading-relaxed text-slate-600">
                                  {s.rows} baris x {s.cols} kolom · +{s.added}{" "}
                                  baris baru · {s.skipped} dilewati
                                  {s.ppid !== undefined &&
                                    ` · PPID terbaca: ${s.ppid === null ? "null (template kosong)" : s.ppid}`}
                                  {s.e3 !== undefined &&
                                    ` · E3=${s.e3} · E6=${s.e6 ?? "null"}`}
                                  {s.headerRow != null &&
                                    s.headerRow > 0 &&
                                    ` · header baris ${s.headerRow}`}
                                </p>
                                {s.sampleRows.length > 0 && (
                                  <div className="mt-1 overflow-x-auto">
                                    <table className="w-full min-w-[480px] text-left font-mono text-[10px]">
                                      <tbody>
                                        {s.sampleRows.map((row, ri) => (
                                          <tr
                                            key={ri}
                                            className="border-t border-slate-100 first:border-t-0"
                                          >
                                            <th
                                              scope="row"
                                              className="px-1 py-0.5 text-slate-400"
                                            >
                                              R{ri + 1}
                                            </th>
                                            {row.map((cell, ci) => (
                                              <td
                                                key={ci}
                                                className="max-w-[160px] truncate px-1 py-0.5 text-slate-600"
                                                title={cell}
                                              >
                                                {cell === "" ? "·" : cell}
                                              </td>
                                            ))}
                                          </tr>
                                        ))}
                                      </tbody>
                                    </table>
                                  </div>
                                )}
                              </div>
                            ))}
                            <p className="text-[11px] text-slate-400">
                              Sampel dibatasi 6 baris x 20 kolom pertama per
                              sheet; unduhan JSON memuat struktur yang sama.
                            </p>
                          </div>
                        </details>
                      )}
                    </div>
                  )}
                  {parseAudit && !parseAudit.allZero && parseAudit.totalRows > 0 &&
                    (parseAudit.formulaWithoutValue > 0 ||
                      parseAudit.zeroFeeRows / parseAudit.totalRows >= 0.5) && (
                    <div
                      role="alert"
                      className="w-full space-y-1 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2"
                    >
                      <p className="text-xs font-bold text-amber-800">
                        Peringatan: {parseAudit.zeroFeeRows} dari {parseAudit.totalRows} baris terbaca Rp 0.
                      </p>
                      <p className="text-xs leading-relaxed text-amber-700">
                        Periksa baris Rp 0 pada preview — kemungkinan kolom fee
                        salah petakan untuk sebagian baris
                        {parseAudit.formulaWithoutValue > 0 &&
                          ` atau sel formula tanpa nilai tersimpan (terdeteksi ${parseAudit.formulaWithoutValue} sel — buka file di Excel lalu Save dan unggah ulang)`}
                        .
                      </p>
                    </div>
                  )}
                  <div className="ml-auto flex flex-wrap items-center gap-2">
                    <label className="flex items-center gap-1.5 text-xs font-semibold text-slate-600">
                      Periode
                      <select
                        value={bulan}
                        onChange={(e) =>
                          applyPeriode(Number(e.target.value), tahun)
                        }
                        aria-label="Bulan periode"
                        className="rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-xs font-semibold text-slate-700 focus:border-emerald-500 focus:outline-none"
                      >
                        {BULAN_LIST.map((b, i) => (
                          <option key={b} value={i + 1}>
                            {b}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="flex items-center gap-1.5 text-xs font-semibold text-slate-600">
                      <span className="sr-only">Tahun periode</span>
                      <select
                        value={tahun}
                        onChange={(e) =>
                          applyPeriode(bulan, Number(e.target.value))
                        }
                        aria-label="Tahun periode"
                        className="rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-xs font-semibold text-slate-700 focus:border-emerald-500 focus:outline-none"
                      >
                        {[2024, 2025, 2026, 2027].map((y) => (
                          <option key={y} value={y}>
                            {y}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="flex items-center gap-1.5 text-xs font-semibold text-slate-600">
                      Termin
                      <select
                        value={termin}
                        onChange={(e) =>
                          applyPeriode(bulan, tahun, Number(e.target.value))
                        }
                        aria-label="Termin periode"
                        title="T1/T2/T3 membuat periode unik (mis. September 2026 - T1) agar tidak menimpa termin lain"
                        className="rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-xs font-semibold text-slate-700 focus:border-emerald-500 focus:outline-none"
                      >
                        <option value={0}>Tanpa Termin</option>
                        <option value={1}>T1</option>
                        <option value={2}>T2</option>
                        <option value={3}>T3</option>
                      </select>
                    </label>
                    <button
                      type="button"
                      onClick={() => void handleSave()}
                      disabled={saving || !isAdmin}
                      title={isAdmin ? "Simpan ke database" : "Khusus ADMIN"}
                      className="inline-flex items-center gap-2 rounded-lg bg-gradient-to-r from-slate-900 to-emerald-700 px-4 py-2 text-xs font-semibold text-white hover:opacity-90 disabled:opacity-40"
                    >
                      {saving && <Loader2 className="size-4 animate-spin" aria-hidden />}
                      {saving
                        ? saveProgress && saveProgress.total > 1
                          ? `Batch ${saveProgress.done}/${saveProgress.total}…`
                          : "Menyimpan…"
                        : "Simpan ke Database"}
                    </button>
                  </div>
                </div>
                <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
                  <table className="w-full min-w-[640px] text-left text-xs">
                    <thead className="bg-slate-900 text-[11px] tracking-wider text-slate-200 uppercase">
                      <tr>
                        <th scope="col" className="px-3 py-2 font-semibold">PPID</th>
                        <th scope="col" className="px-3 py-2 font-semibold">Nama Loket</th>
                        <th scope="col" className="px-3 py-2 font-semibold">Periode</th>
                        <th scope="col" className="px-3 py-2 text-right font-semibold">Total Fee</th>
                        <th scope="col" className="px-3 py-2 text-right font-semibold">Modul</th>
                        <th scope="col" className="px-3 py-2 font-semibold">Status</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {preview.slice(0, PREVIEW_LIMIT).map((r) => (
                        <tr key={r.id}>
                          <td className="px-3 py-2 font-mono font-bold text-blue-700">
                            {r.ppid}
                          </td>
                          <td className="px-3 py-2 font-medium text-slate-800">
                            {r.namaLoket}
                          </td>
                          <td className="px-3 py-2 text-slate-600">
                            {formatPeriode(previewPeriode)}
                          </td>
                          <td className="px-3 py-2 text-right font-bold text-emerald-700">
                            {formatRupiah(r.totalFee)}
                          </td>
                          <td className="px-3 py-2 text-right text-slate-500">
                            {r.profil ? `${r.profil.details.length} rincian` : "—"}
                          </td>
                          <td className="px-3 py-2 text-slate-600">{r.status}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                {saving && saveProgress && saveProgress.total > 1 && (
                  <div role="status" aria-live="polite" className="space-y-1.5">
                    <div
                      role="progressbar"
                      aria-valuemin={0}
                      aria-valuemax={saveProgress.total}
                      aria-valuenow={saveProgress.done}
                      aria-label="Kemajuan upload batch"
                      className="h-2 overflow-hidden rounded-full bg-slate-200"
                    >
                      <div
                        className="h-full rounded-full bg-gradient-to-r from-blue-700 to-emerald-600 transition-all duration-300"
                        style={{
                          width: `${Math.round((saveProgress.done / saveProgress.total) * 100)}%`,
                        }}
                      />
                    </div>
                    <p className="text-xs font-medium text-slate-600">
                      Mengirim batch {saveProgress.done}/{saveProgress.total}…
                      ({Math.round((saveProgress.done / saveProgress.total) * 100)}%)
                    </p>
                  </div>
                )}
                {saveResult && (
                  <p role="status" className="flex items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-medium text-emerald-700">
                    <CheckCircle2 className="size-4" aria-hidden />
                    {saveResult}
                  </p>
                )}
                {verifyInfo && (
                  <div
                    role="status"
                    className={cn(
                      "rounded-lg border px-3 py-2 text-xs font-medium",
                      verifyInfo.rows > 0 && verifyInfo.zeros === verifyInfo.rows
                        ? "border-red-200 bg-red-50 text-red-700"
                        : "border-blue-200 bg-blue-50 text-blue-800"
                    )}
                  >
                    Verifikasi DB — {formatPeriode(verifyInfo.periode)}:{" "}
                    {verifyInfo.rows} baris, total {formatRupiah(verifyInfo.sum)},{" "}
                    {verifyInfo.zeros} baris Rp 0.
                    {verifyInfo.truncated && (
                      <> Menampilkan {verifyInfo.rows} dari {verifyInfo.total} baris (terpotong batas muat).</>
                    )}
                    {verifyInfo.rows > 0 && verifyInfo.zeros === verifyInfo.rows && (
                      <> Periksa mapping kolom fee sebelum menyimpan ulang.</>
                    )}
                  </div>
                )}
              </div>
            )}
          </section>

          {/* Riwayat upload (dari database) */}
          <section className="cf-card overflow-hidden">
            <div className="flex items-center gap-2 border-b border-slate-200 px-4 py-3">
              <History className="size-4 text-slate-400" aria-hidden />
              <h2 className="text-sm font-bold text-slate-900">
                Riwayat Upload ({logs.length})
              </h2>
            </div>
            {logsError ? (
              <p role="alert" className="p-4 text-sm text-slate-500">{logsError}</p>
            ) : logs.length === 0 ? (
              <p className="p-8 text-center text-sm text-slate-500">
                Belum ada riwayat upload.
              </p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[720px] text-left text-sm">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-900 text-xs tracking-wider text-slate-200 uppercase">
                      <th scope="col" className="px-4 py-3 font-semibold">Tanggal Upload</th>
                      <th scope="col" className="px-4 py-3 font-semibold">Nama File</th>
                      <th scope="col" className="px-4 py-3 text-right font-semibold">Jumlah Baris</th>
                      <th scope="col" className="px-4 py-3 font-semibold">Periode</th>
                      <th scope="col" className="px-4 py-3 font-semibold">Diunggah Oleh</th>
                    </tr>
                  </thead>
                  <tbody>
                    {logs.map((log) => (
                      <tr key={log.id} className="border-b border-slate-100 last:border-0">
                        <td className="px-4 py-3 text-slate-600">
                          {formatDateTime(log.tanggalUpload)}
                        </td>
                        <td className="px-4 py-3 font-mono text-xs text-slate-800">
                          {log.namaFile}
                        </td>
                        <td className="px-4 py-3 text-right font-semibold text-slate-900">
                          {log.jumlahBaris}
                        </td>
                        <td className="px-4 py-3 text-slate-600">
                          {formatPeriode(log.periode)}
                        </td>
                        <td className="px-4 py-3 text-slate-600">{log.diunggahOleh}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          {/* Zona berbahaya: reset total database fee (khusus ADMIN). */}
          <section
            aria-label="Zona berbahaya"
            className="overflow-hidden rounded-2xl border-2 border-red-200 bg-white"
          >
            <div className="flex flex-wrap items-center gap-3 px-4 py-3 sm:px-5">
              <span className="flex size-9 items-center justify-center rounded-xl bg-red-50 ring-1 ring-red-200">
                <AlertTriangle className="size-5 text-red-600" aria-hidden />
              </span>
              <div className="min-w-0 flex-1">
                <h2 className="text-sm font-extrabold tracking-tight text-slate-900">
                  Zona Berbahaya
                </h2>
                <p className="mt-0.5 text-xs leading-relaxed text-slate-500">
                  Hapus <em>seluruh</em> data fee (profil, rincian modul,
                  dan legacy) agar bisa re-import bersih dari awal. Riwayat
                  upload dipertahankan. Tindakan ini tidak dapat dibatalkan.
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  setDropError(null);
                  setDropOpen(true);
                }}
                disabled={!isAdmin || dropping || listLoading}
                title={isAdmin ? "Hapus seluruh data fee" : "Khusus ADMIN"}
                className="inline-flex items-center gap-2 rounded-lg bg-red-600 px-4 py-2.5 text-sm font-bold text-white shadow-sm transition-opacity hover:bg-red-500 disabled:cursor-not-allowed disabled:opacity-40"
              >
                <Trash2 className="size-4" aria-hidden />
                Drop All Data
              </button>
            </div>
            {!isAdmin && (
              <p className="border-t border-red-100 bg-red-50/60 px-4 py-2 text-xs font-medium text-red-600 sm:px-5">
                Mode demo — tombol Drop All Data khusus ADMIN.
              </p>
            )}
          </section>
        </>
      )}

      {/* Modal konfirmasi hapus (cegah hapus tidak sengaja) */}
      <Dialog.Root
        open={deleteTarget !== null}
        onOpenChange={(open) => {
          if (!open && !deleting) setDeleteTarget(null);
        }}
      >
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-50 bg-slate-950/50 backdrop-blur-[2px]" />
          <Dialog.Content
            aria-describedby={undefined}
            className="fixed top-1/2 left-1/2 z-50 w-[calc(100%-2rem)] max-w-md -translate-x-1/2 -translate-y-1/2 rounded-2xl bg-white p-6 shadow-2xl focus:outline-none"
          >
            {deleteTarget && (
              <>
                <div className="mb-1 flex items-start justify-between gap-3">
                  <Dialog.Title className="text-lg font-extrabold tracking-tight text-slate-900">
                    Hapus Fee
                  </Dialog.Title>
                  <Dialog.Close
                    aria-label="Tutup"
                    className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                  >
                    <X className="size-5" aria-hidden />
                  </Dialog.Close>
                </div>
                <p className="mb-4 text-sm text-slate-500">
                  Hapus fee{" "}
                  <span className="font-mono font-bold text-blue-700">
                    {deleteTarget.ppid}
                  </span>{" "}
                  · {displayNamaLoket(deleteTarget)} ·{" "}
                  {formatPeriode(deleteTarget.periode)} ·{" "}
                  {formatRupiah(deleteTarget.totalFee)}? Tindakan ini tidak
                  dapat dibatalkan.
                </p>
                {deleteError && (
                  <p role="alert" className="mb-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs font-medium text-red-700">
                    {deleteError}
                  </p>
                )}
                <div className="flex justify-end gap-2">
                  <Dialog.Close
                    disabled={deleting}
                    className="rounded-lg border border-slate-200 px-4 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                  >
                    Batal
                  </Dialog.Close>
                  <button
                    type="button"
                    onClick={() => void handleDeleteConfirm()}
                    disabled={deleting}
                    className="inline-flex items-center justify-center gap-2 rounded-lg bg-red-600 px-5 py-2.5 text-sm font-semibold text-white shadow-sm transition-opacity hover:bg-red-500 disabled:opacity-60"
                  >
                    {deleting && <Loader2 className="size-4 animate-spin" aria-hidden />}
                    {deleting ? "Menghapus…" : "Ya, Hapus"}
                  </button>
                </div>
              </>
            )}
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>

      {/* Modal konfirmasi Drop All Data — "Are you sure?" */}
      <Dialog.Root
        open={dropOpen}
        onOpenChange={(open) => {
          if (!open && !dropping) {
            setDropOpen(false);
            setDropError(null);
          }
        }}
      >
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-50 bg-slate-950/50 backdrop-blur-[2px]" />
          <Dialog.Content
            aria-describedby={undefined}
            className="fixed top-1/2 left-1/2 z-50 w-[calc(100%-2rem)] max-w-md -translate-x-1/2 -translate-y-1/2 rounded-2xl bg-white p-6 shadow-2xl focus:outline-none"
          >
            <div className="mb-1 flex items-start justify-between gap-3">
              <Dialog.Title className="flex items-center gap-2 text-lg font-extrabold tracking-tight text-red-700">
                <AlertTriangle className="size-5" aria-hidden />
                Are you sure?
              </Dialog.Title>
              <Dialog.Close
                aria-label="Tutup"
                className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
              >
                <X className="size-5" aria-hidden />
              </Dialog.Close>
            </div>
            <p className="mb-4 text-sm leading-relaxed text-slate-500">
              Seluruh data fee akan dihapus permanen dari{" "}
              <span className="font-mono font-bold text-slate-700">
                loket_profiles
              </span>
              ,{" "}
              <span className="font-mono font-bold text-slate-700">
                loket_transaction_details
              </span>
              ,{" "}
              <span className="font-mono font-bold text-slate-700">
                fee_loket
              </span>{" "}
              dan{" "}
              <span className="font-mono font-bold text-slate-700">
                fee_upload_logs
              </span>{" "}
              (riwayat upload ikut dibersihkan). Tindakan ini tidak dapat
              dibatalkan — gunakan untuk re-import bersih dari awal.
            </p>
            {dropError && (
              <p role="alert" className="mb-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs font-medium text-red-700">
                {dropError}
              </p>
            )}
            <div className="flex justify-end gap-2">
              <Dialog.Close
                disabled={dropping}
                className="rounded-lg border border-slate-200 px-4 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
              >
                Batal
              </Dialog.Close>
              <button
                type="button"
                onClick={() => void handleDropAllConfirm()}
                disabled={dropping}
                className="inline-flex items-center justify-center gap-2 rounded-lg bg-red-600 px-5 py-2.5 text-sm font-bold text-white shadow-sm transition-opacity hover:bg-red-500 disabled:opacity-60"
              >
                {dropping && <Loader2 className="size-4 animate-spin" aria-hidden />}
                {dropping ? "Menghapus…" : "Ya, Hapus Semua"}
              </button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>

      {/* Modal detail fee (slip Master 2 kolom ala `Cari`) */}
      <Dialog.Root
        open={selected !== null}
        onOpenChange={(open) => {
          if (!open) {
            setSelected(null);
            clearModalLookup();
          }
        }}
      >
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-50 bg-slate-950/50 backdrop-blur-[2px] print:hidden" />
          <Dialog.Content
            aria-describedby={undefined}
            className="slip-print-modal fixed top-1/2 left-1/2 z-50 max-h-[90vh] w-[calc(100%-2rem)] max-w-6xl -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-2xl bg-white shadow-2xl focus:outline-none"
          >
            {modalLoading ? (
              <p role="status" className="flex items-center justify-center gap-2 p-10 text-sm text-slate-500">
                <Loader2 className="size-5 animate-spin text-cyan-600" aria-hidden />
                Memuat slip Master…
              </p>
            ) : modalProfile ? (
              <div className="overflow-hidden">
                <div className="flex flex-wrap items-center gap-3 border-b-2 border-slate-800 bg-slate-50 px-4 py-3 sm:px-6">
                  <Dialog.Title className="min-w-0 text-sm text-slate-700">
                    Slip Fee Loket :{" "}
                    <span className="font-mono text-base font-extrabold tracking-wide text-slate-900 uppercase">
                      {modalProfile.ppid === "" ? "—" : modalProfile.ppid}
                    </span>
                    <span className="ml-2 text-xs font-semibold text-slate-500">
                      {modalProfile.periode === ""
                        ? ""
                        : `· ${formatPeriode(modalProfile.periode)}`}
                    </span>
                  </Dialog.Title>
                  <span className="ml-auto flex flex-wrap gap-2 print:hidden">
                    <button
                      type="button"
                      onClick={() => void downloadSlipPng()}
                      disabled={imgBusy !== null}
                      title="Unduh slip sebagai gambar PNG"
                      className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white shadow-sm hover:bg-emerald-500 disabled:opacity-60"
                    >
                      {imgBusy === "png" ? (
                        <Loader2 className="size-3.5 animate-spin" aria-hidden />
                      ) : (
                        <Download className="size-3.5" aria-hidden />
                      )}
                      {imgBusy === "png" ? "Merender…" : "Download PNG"}
                    </button>
                    <button
                      type="button"
                      onClick={() => void copySlipImage()}
                      disabled={imgBusy !== null}
                      title="Salin slip sebagai gambar ke clipboard"
                      aria-live="polite"
                      className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-1.5 text-xs font-semibold text-emerald-700 hover:bg-emerald-100 disabled:opacity-60"
                    >
                      {imgBusy === "copy" ? (
                        <Loader2 className="size-3.5 animate-spin" aria-hidden />
                      ) : imgCopied === "modal" ? (
                        <Check className="size-3.5" aria-hidden />
                      ) : (
                        <ImageIcon className="size-3.5" aria-hidden />
                      )}
                      {imgBusy === "copy"
                        ? "Menyalin…"
                        : imgCopied === "modal"
                          ? "Tersalin!"
                          : "Salin Gambar"}
                    </button>
                    <button
                      type="button"
                      onClick={() => void copySlipSummaryImage()}
                      disabled={imgBusy !== null}
                      title="Salin slip ringkas (profil + rekap fee, tanpa tabel rincian) ke clipboard"
                      aria-live="polite"
                      className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-60"
                    >
                      {imgBusy === "copy" ? (
                        <Loader2 className="size-3.5 animate-spin" aria-hidden />
                      ) : imgCopied === "modal-summary" ? (
                        <Check className="size-3.5 text-emerald-600" aria-hidden />
                      ) : (
                        <FileText className="size-3.5" aria-hidden />
                      )}
                      {imgBusy === "copy"
                        ? "Menyalin…"
                        : imgCopied === "modal-summary"
                          ? "Tersalin!"
                          : "Salin Slip Ringkas"}
                    </button>
                    <button
                      type="button"
                      onClick={() => window.print()}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                    >
                      <Printer className="size-3.5" aria-hidden />
                      Cetak / PDF
                    </button>
                    <Dialog.Close
                      aria-label="Tutup"
                      className="rounded-lg border border-slate-200 bg-white p-1.5 text-slate-400 hover:bg-slate-50 hover:text-slate-700"
                    >
                      <X className="size-4" aria-hidden />
                    </Dialog.Close>
                  </span>
                </div>
                {imgError && (
                  <p role="alert" className="border-b border-red-200 bg-red-50 px-4 py-2 text-xs font-medium text-red-700 sm:px-6">
                    {imgError}
                  </p>
                )}
                <div aria-hidden className="border-t border-dashed border-slate-400" />
                {/* Area yang dirender menjadi PNG (latar putih solid). */}
                <div ref={modalSlipRef} className="bg-white">
                  <CariSlipGrid
                    profile={modalProfile}
                    details={modalDetails}
                    legacy={modalLegacy}
                    summaryRef={modalSummaryRef}
                  />
                </div>
                <p className="border-t border-slate-100 px-4 py-2.5 font-mono text-[11px] text-slate-400 sm:px-6">
                  Sumber: loket_profiles + rincian modul (Excel Master) · CultFlow Workspace
                </p>
              </div>
            ) : (
              liveSelected && (
                <div className="mx-auto max-w-md p-6">
                  <div className="mb-1 flex items-start justify-between gap-3">
                    <Dialog.Title className="text-lg font-extrabold tracking-tight text-slate-900">
                      Slip Fee Loket
                    </Dialog.Title>
                    <Dialog.Close
                      aria-label="Tutup"
                      className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                    >
                      <X className="size-5" aria-hidden />
                    </Dialog.Close>
                  </div>
                  {modalError && (
                    <p role="alert" className="mb-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs font-medium text-amber-700">
                      Rincian Master tak termuat ({modalError}) — menampilkan ringkasan fee.
                    </p>
                  )}
                  <div className="mb-4 grid grid-cols-[130px_12px_1fr] items-baseline gap-1 text-sm">
                    <dt className="text-slate-500">PPID</dt>
                    <dd aria-hidden className="text-slate-400">:</dd>
                    <dd className="font-mono font-bold text-blue-700">{liveSelected.ppid === "" ? "—" : liveSelected.ppid}</dd>
                    <dt className="text-slate-500">Nama Loket</dt>
                    <dd aria-hidden className="text-slate-400">:</dd>
                    <dd className="font-semibold text-slate-900">{displayNamaLoket(liveSelected) === "" ? "—" : displayNamaLoket(liveSelected)}</dd>
                    <dt className="text-slate-500">Periode</dt>
                    <dd aria-hidden className="text-slate-400">:</dd>
                    <dd className="text-slate-900">{formatPeriode(liveSelected.periode)}</dd>
                    <dt className="text-slate-500">Status</dt>
                    <dd aria-hidden className="text-slate-400">:</dd>
                    <dd className="font-semibold text-slate-900">
                      {liveSelected.status === "TERBAYAR" ? "Terbayar" : "Pending"}
                    </dd>
                  </div>
                  <div aria-hidden className="border-t border-dashed border-slate-300" />
                  <dl className="space-y-1.5 py-3">
                    {liveSelected.rincian.length === 0 ? (
                      <p className="text-sm text-slate-400">Belum ada rincian fee.</p>
                    ) : (
                      liveSelected.rincian.map((d) => (
                        <div key={d.label} className="flex items-baseline justify-between gap-3 text-sm">
                          <dt className="text-slate-600">{d.label}</dt>
                          <dd className="font-semibold text-slate-900">
                            {d.nilai < 0 ? `-${formatRupiah(Math.abs(d.nilai))}` : formatRupiah(d.nilai)}
                          </dd>
                        </div>
                      ))
                    )}
                  </dl>
                  <div aria-hidden className="border-t border-dashed border-slate-300" />
                  <div className="flex items-baseline justify-between gap-3 py-3 text-sm">
                    <span className="font-bold text-slate-900">TOTAL FEE</span>
                    <span className="font-extrabold text-emerald-700">
                      {formatRupiah(liveSelected.totalFee)}
                    </span>
                  </div>
                  <div className="mt-1 flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() => void copyText(buildFeeSlipText({ ...liveSelected, namaLoket: displayNamaLoket(liveSelected) }))}
                      className={cn(
                        "inline-flex flex-1 items-center justify-center gap-2 rounded-lg px-4 py-2.5 text-sm font-semibold text-white",
                        copied ? "bg-emerald-600" : "bg-slate-900 hover:opacity-90"
                      )}
                    >
                      {copied ? (
                        <Check className="size-4" aria-hidden />
                      ) : (
                        <Copy className="size-4" aria-hidden />
                      )}
                      {copied ? "Tersalin!" : "Salin Slip"}
                    </button>
                    <button
                      type="button"
                      onClick={() => window.print()}
                      className="inline-flex flex-1 items-center justify-center gap-2 rounded-lg border border-slate-200 bg-white px-4 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-50"
                    >
                      <Printer className="size-4" aria-hidden />
                      Cetak / PDF
                    </button>
                  </div>
                </div>
              )
            )}
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>

      {toast && (
        <div
          role="status"
          className="fixed right-4 bottom-4 z-[60] flex max-w-sm items-start gap-3 rounded-xl border border-emerald-200 bg-white p-4 shadow-2xl print:hidden"
        >
          <CheckCircle2 className="size-5 shrink-0 text-emerald-600" aria-hidden />
          <p className="text-sm font-bold text-slate-900">{toast}</p>
          <button
            type="button"
            onClick={() => setToast(null)}
            aria-label="Tutup notifikasi"
            className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
          >
            <X className="size-4" aria-hidden />
          </button>
        </div>
      )}
    </div>
  );
}
