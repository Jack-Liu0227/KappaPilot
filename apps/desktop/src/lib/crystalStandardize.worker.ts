import init, { analyze_cell } from "@spglib/moyo-wasm";
import wasmUrl from "@spglib/moyo-wasm/moyo_wasm_bg.wasm?url";
import type { CrystalStandardizeRequest, CrystalStandardizeResponse } from "./crystalExport";

self.onmessage = async (event: MessageEvent<CrystalStandardizeRequest>) => {
  let response: CrystalStandardizeResponse;
  try {
    const { cell, kind, symprec } = event.data;
    if (!Number.isFinite(symprec) || symprec < 1e-6 || symprec > 0.1) throw new Error("Invalid symmetry tolerance");
    await init({ module_or_path: wasmUrl });
    const result = analyze_cell(JSON.stringify(cell), symprec, "Standard");
    response = { ok: true, cell: kind === "primitive" ? result.prim_std_cell : result.std_cell, spaceGroup: `${result.hm_symbol} (${result.number})` };
  } catch (cause) {
    response = { ok: false, error: cause instanceof Error ? cause.message : String(cause) };
  }
  self.postMessage(response);
};
