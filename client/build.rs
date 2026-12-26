fn main() {
    // 发行脚本从目标平台的 Cargo 依赖图生成清单。源码构建不依赖发行目录。
    println!("cargo:rerun-if-env-changed=TRAAUTH_DEPENDENCY_REPORT");
    let report = std::env::var_os("TRAAUTH_DEPENDENCY_REPORT")
        .map(|path| {
            let path = std::path::PathBuf::from(path);
            println!("cargo:rerun-if-changed={}", path.display());
            std::fs::read(path).expect("读取第三方依赖清单")
        })
        .unwrap_or_default();
    let out =
        std::path::PathBuf::from(std::env::var_os("OUT_DIR").expect("Cargo output directory"));
    std::fs::write(out.join("dependencies.txt"), report).expect("保存第三方依赖清单");
    #[cfg(windows)]
    {
        println!("cargo:rerun-if-changed=app.rc");
        println!("cargo:rerun-if-changed=assets/traaauth.ico");
        embed_resource::compile("app.rc", embed_resource::NONE)
            .manifest_required()
            .expect("failed to embed the TraaAuth icon");
    }
}
