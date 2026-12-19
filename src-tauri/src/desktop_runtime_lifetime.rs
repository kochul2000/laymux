//! #1372. Wry 초기화에 필요한 Common Controls v6 매니페스트는
//! tauri-build가 바이너리에만 연결하므로 laymux 바이너리에서 검사한다.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

#[test]
fn worker_cloned_app_handle_does_not_keep_the_event_loop_alive() {
    let profile = tempfile::tempdir().expect("테스트 프로필 생성");
    std::env::set_var("WEBVIEW2_USER_DATA_FOLDER", profile.path());
    // 실제 Wry 런타임만 만든다. run을 호출하지 않아 창과 자동화 서버는 뜨지 않는다.
    let app = tauri::Builder::<tauri::Wry>::default()
        .any_thread()
        .build(tauri::generate_context!())
        .expect("Tauri 런타임 생성");
    let handle = app.handle().clone();
    // 비동기 IPC처럼 작업 스레드에서 핸들을 복제하고 원본을 해제한다.
    // 경합을 유발하지 않아도 구버전은 복제본이 이벤트 루프 대상을 계속 소유한다.
    let handle = std::thread::spawn(move || handle.clone())
        .join()
        .expect("작업 스레드에서 핸들 복제");
    let called = Arc::new(AtomicBool::new(false));
    let mark_called = || {
        let called = called.clone();
        move || called.store(true, Ordering::SeqCst)
    };
    handle
        .run_on_main_thread(mark_called())
        .expect("런타임이 살아 있으면 메인 스레드에서 실행");
    assert!(called.swap(false, Ordering::SeqCst));

    drop(app);
    let result = handle.run_on_main_thread(mark_called());
    assert!(
        matches!(result, Err(tauri::Error::Runtime(_))),
        "{result:?}"
    );
    assert!(!called.load(Ordering::SeqCst));
}
