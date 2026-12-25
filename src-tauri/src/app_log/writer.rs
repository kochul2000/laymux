//! 기록을 파일에 쓰는 전용 스레드. 로그를 남기는 스레드에 디스크 I/O를 두지 않는다.
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{mpsc, Arc};
use std::time::{Duration, Instant};

use super::scrub::Scrubber;
use super::Entry;
use crate::constants::{APP_LOG_MAX_BYTES, APP_LOG_QUEUE, APP_PREVIOUS_LOG};

pub(super) enum Message {
    Entry(Entry),
    /// 앞서 넣은 기록을 모두 쓴 뒤 응답한다.
    Flush(mpsc::SyncSender<()>),
}

#[derive(Clone)]
pub(crate) struct Queue {
    sender: mpsc::SyncSender<Message>,
    dropped: Arc<AtomicU64>,
}

impl Queue {
    fn bounded(capacity: usize) -> (Self, mpsc::Receiver<Message>, Arc<AtomicU64>) {
        let (sender, receiver) = mpsc::sync_channel(capacity);
        let dropped = Arc::new(AtomicU64::new(0));
        let queue = Self {
            sender,
            dropped: Arc::clone(&dropped),
        };
        (queue, receiver, dropped)
    }

    /// 기다리지 않는다. 가득 차면 버리고 수만 센다.
    pub(super) fn push(&self, entry: Entry) {
        if self.sender.try_send(Message::Entry(entry)).is_err() {
            self.dropped.fetch_add(1, Ordering::Relaxed);
        }
    }

    /// 지금까지 넣은 기록이 파일에 닿을 때까지 `limit` 안에서 기다린다.
    pub(crate) fn flush(&self, limit: Duration) -> bool {
        let deadline = Instant::now() + limit;
        let (done, written) = mpsc::sync_channel(1);
        let mut message = Message::Flush(done);
        loop {
            match self.sender.try_send(message) {
                Ok(()) => break,
                Err(mpsc::TrySendError::Full(refused)) if Instant::now() < deadline => {
                    message = refused;
                    std::thread::sleep(Duration::from_millis(5));
                }
                Err(_) => return false,
            }
        }
        written
            .recv_timeout(deadline.saturating_duration_since(Instant::now()))
            .is_ok()
    }

    #[cfg(test)]
    pub(super) fn for_test(capacity: usize) -> (Self, mpsc::Receiver<Message>, Arc<AtomicU64>) {
        Self::bounded(capacity)
    }
}

pub(super) fn spawn(path: PathBuf, scrubber: Scrubber) -> std::io::Result<Queue> {
    let (queue, receiver, dropped) = Queue::bounded(APP_LOG_QUEUE);
    std::thread::Builder::new()
        .name("app-log".into())
        .spawn(move || run(receiver, &path, &scrubber, &dropped))?;
    Ok(queue)
}

/// 보내는 쪽이 모두 사라질 때까지 돈다.
///
/// 쓰기 실패는 알릴 곳이 없다. 여기서 `tracing`을 부르면 실패가 자기 자신을 다시 부른다.
pub(super) fn run(
    receiver: mpsc::Receiver<Message>,
    path: &Path,
    scrubber: &Scrubber,
    dropped: &AtomicU64,
) {
    for message in receiver {
        match message {
            Message::Entry(mut entry) => {
                let lost = dropped.swap(0, Ordering::Relaxed);
                if lost > 0 {
                    write(path, &Entry::dropped(lost, entry.at_ms));
                }
                scrubber.apply(&mut entry);
                write(path, &entry);
            }
            Message::Flush(done) => {
                let _ = done.try_send(());
            }
        }
    }
}

fn write(path: &Path, entry: &Entry) {
    let _ = crate::diagnostic_log::append(path, APP_PREVIOUS_LOG, entry, APP_LOG_MAX_BYTES);
}
