fn main() {
    for path in ["runtime/core", "runtime/tools", "runtime/extensions", "examples/research-starters", "examples/ag-chalcogenide-thermal", "examples/climate-trends"] {
        println!("cargo:rerun-if-changed=../../../{path}");
    }
    tauri_build::build()
}
