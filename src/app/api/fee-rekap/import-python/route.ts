import { NextResponse } from "next/server";
import { spawn } from "child_process";
import { writeFile, unlink, mkdir, rm } from "fs/promises";
import path from "path";
import os from "os";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function POST(req: Request) {
  try {
    if (req.method !== "POST") {
      // This branch is technically unreachable since we export only POST,
      // but kept for defensive programming & consistent error format.
      return NextResponse.json(
        { error: "Method tidak diizinkan, gunakan POST" },
        { status: 405 }
      );
    }

    // Gunakan req.formData() (App Router, tidak butuh formidable)
    const formData = await req.formData();
    const file = formData.get("file") as File | null;

    if (!file) {
      return NextResponse.json(
        { error: "Tidak ada field file yang dikirim" },
        { status: 400 }
      );
    }

    // Validasi ekstensi .xlsb
    if (!file.name.toLowerCase().endsWith(".xlsb")) {
      return NextResponse.json(
        { error: "Ekstensi file harus .xlsb" },
        { status: 400 }
      );
    }

    // Validasi ukuran file: maksimal 25MB, minimal 1 byte (sinkron dengan MAX_FEE_EXCEL_SIZE_BYTES di lib/fileValidation.ts)
    const MAX_SIZE = 25 * 1024 * 1024; // 25 MB
    const fileBytes = await file.arrayBuffer();
    const fileSize = fileBytes.byteLength;
    if (fileSize === 0 || fileSize > MAX_SIZE) {
      return NextResponse.json(
        {
          error: `File ukuran tidak valid. Maksimal ${MAX_SIZE / 1024 / 1024}MB, minimal 1 byte`,
        },
        { status: 400 }
      );
    }

    // Buat folder temp di os.tmpdir() untuk file sementara
    const tmpDir = path.join(os.tmpdir(), `fee-import-${Date.now()}`);
    try {
      await mkdir(tmpDir, { recursive: true });
    } catch (e) {
      return NextResponse.json(
        { error: "Gagal membuat folder temp" },
        { status: 500 }
      );
    }

    // Simpan file sementara ke folder temp
    const tempFilePath = path.join(os.tmpdir(), `fee-import-${Date.now()}`);
    try {
      const buffer = await file.arrayBuffer();
      // Konversi ArrayBuffer ke Buffer Node.js agar kompatibel dengan writeFile
      const bufferNode = Buffer.from(buffer);
      await writeFile(tempFilePath, bufferNode);
    } catch (e) {
      // Pastikan folder temp dibersihkan jika gagal menyimpan
      try {
        await rm(tmpDir, { recursive: true, force: true }).catch(() => {});
      } catch (e2) {
        // Abai
      }
      return NextResponse.json(
        { error: "Gagal menyimpan file sementara" },
        { status: 500 }
      );
    }

    // Path script Python (pakai env PYTHON_BIN atau fallback python3)
    const pythonBin = process.env.PYTHON_BIN || "python3";
    const pythonScript = path.join(process.cwd(), "src/scripts/read_xlsb.py");
    const pythonTempPath = tempFilePath; // gunakan langsung path di tmpDir

    // Jalankan script Python dengan spawn (array args = anti injection)
    // Capture stdout/stderr, pastikan cleanup di finally
    let py_stdout = "";
    let py_stderr = "";

    const pyProc = spawn(pythonBin, [pythonScript, pythonTempPath], {
      cwd: process.cwd(),
      timeout: 60000, // 60 detik
    });

    pyProc.stdout?.on("data", (data) => {
      py_stdout += data.toString();
    });
    pyProc.stderr?.on("data", (data) => {
      py_stderr += data.toString();
    });

    pyProc.on("error", (err) => {
      console.error("Python process error:", err);
    });

    await new Promise<void>((resolve, reject) => {
      pyProc.on("close", (code) => {
        if (code === 0) resolve();
        else reject(new Error(`Python exit code ${code}`));
      });
    });

    // Bersihkan file dan folder temp di finally (wajib)
    try {
      await unlink(pythonTempPath).catch(() => {});
    } catch (e) {
      // Abai
    }
    try {
      await rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    } catch (e) {
      // Abai, jangan crash
    }

    // Parse hasil JSON dari Python
    let result: any;
    try {
      result = JSON.parse(py_stdout.trim());
    } catch {
      result = {
        error: "Response Python bukan JSON valid",
        rawOutput: py_stdout,
      };
    }

    if (result.error) {
      return NextResponse.json(
        { error: result.error },
        { status: 400 }
      );
    }

    // Kembalikan data: { sheetNames, rows, data }
    // rows diambil dari sheet pertama jika ada
    const sheetsData = result.sheetsData ?? [];
    const firstSheetRows = sheetsData.length > 0 ? sheetsData[0].rows ?? [] : [];
    const rows = firstSheetRows; // atau bisa diflatmap jika butuh semua sheet

    return NextResponse.json({
      success: true,
      data: result,
      sheetNames: result.sheetNames ?? [],
      rows,
    });
  } catch (error: any) {
    console.error("Error di endpoint import-python:", error);
    // Pastikan cleanup folder temp punya error terlalu
    try {
      // coba bersih apa adanya
    } catch (e) {
      // Abai
    }
    return NextResponse.json(
      {
        error:
          "Gagal proses import via Python: " + (error.message || String(error)),
      },
      { status: 500 }
    );
  }
}