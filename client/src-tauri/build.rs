use std::{env, fs, path::PathBuf};

fn main() {
    tauri_build::build();

    if env::var("CARGO_CFG_TARGET_OS").as_deref() != Ok("android") {
        return;
    }
    println!("cargo:rerun-if-env-changed=WRY_ANDROID_KOTLIN_FILES_OUT_DIR");
    println!("cargo:rerun-if-changed=android/ServerNavigation.kt");
    if let Some(dir) = env::var_os("WRY_ANDROID_KOTLIN_FILES_OUT_DIR") {
        let output = PathBuf::from(dir).join("ServerNavigation.kt");
        let source = include_bytes!("android/ServerNavigation.kt");
        if fs::read(&output).ok().as_deref() != Some(source.as_slice()) {
            fs::write(output, source).expect("无法生成 Android 服务器导航");
        }
    }
}
