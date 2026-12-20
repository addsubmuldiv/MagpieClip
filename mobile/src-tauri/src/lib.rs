// 主程序只在 iOS 链接 Tauri 和原生桥。存储测试在 Mac 上直接运行。
#[cfg(target_os = "ios")]
mod ios;
#[cfg(any(test, target_os = "ios"))]
mod store;

#[cfg(target_os = "ios")]
mod assistant;

#[cfg(any(test, target_os = "ios"))]
mod nas;
#[cfg(any(test, target_os = "ios"))]
#[path = "../../../src-tauri/src/quick_clip/nas_wire.rs"]
mod nas_wire;

#[cfg(any(test, target_os = "ios"))]
#[path = "../../../src-tauri/src/quick_clip/media.rs"]
mod media;

#[cfg(any(test, target_os = "ios"))]
#[path = "../../../src-tauri/src/public_search.rs"]
mod public_search;
