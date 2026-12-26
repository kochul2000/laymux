//! 기록을 파일에 쓰는 전용 스레드. 로그를 남기는 스레드에 디스크 I/O를 두지 않는다.
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{mpsc, Arc};
use std::time::{Duration, Instant};

use super::scrub::Scrubber;
use super::Entry;
use crate::constants::{
    APP_LOG_FLUSH_RETRY, APP_LOG_MAX_BYTES, APP_LOG_QUEUE, APP_LOG_THREAD, APP_PREVIOUS_LOG,
    LIFECYCLE_LOG_MAX_BYTES, LIFECYCLE_PREVIOUS_LOG,
};
use crate::diagnostic_log::append_unshared;
use crate::error::AppError;

#[cfg(test)]
mod tests;

pub(super) enum Message {
    Entry {
        entry: Entry,
        /// 이 기록 바로 앞에서 큐가 가득 차 버린 수.
        lost: u64,
    },
    /// 앞서 넣은 기록을 모두 쓴 뒤 응답한다.
    Flush(mpsc::SyncSender<()>),
}

/// 기록이 가는 두 파일.
pub(super) struct Files {
    /// 모든 기록.
    pub(super) app: PathBuf,
    /// 수명 주기 단계만. 다른 기록이 밀어내지 못한다.
    pub(super) lifecycle: PathBuf,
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

    /// 기다리지 않는다. 가득 차면 버리고, 버린 수는 다음에 들어간 기록이 그 자리에 남긴다.
    pub(super) fn push(&self, entry: Entry) {
        let lost = self.dropped.swap(0, Ordering::Relaxed);
        if self
            .sender
            .try_send(Message::Entry { entry, lost })
            .is_err()
        {
            self.dropped.fetch_add(lost + 1, Ordering::Relaxed);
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
                    std::thread::sleep(APP_LOG_FLUSH_RETRY);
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

pub(super) fn spawn(files: Files, scrubber: Scrubber) -> std::io::Result<Queue> {
    let (queue, receiver, dropped) = Queue::bounded(APP_LOG_QUEUE);
    std::thread::Builder::new()
        .name(APP_LOG_THREAD.into())
        .spawn(move || run(receiver, &files, &scrubber, &dropped))?;
    Ok(queue)
}

/// 보내는 쪽이 모두 사라질 때까지 돈다.
pub(super) fn run(
    receiver: mpsc::Receiver<Message>,
    files: &Files,
    scrubber: &Scrubber,
    dropped: &AtomicU64,
) {
    let mut sink = Sinks::new(files);
    for message in receiver {
        match message {
            Message::Entry { mut entry, lost } => {
                if lost > 0 {
                    sink.write(&Entry::dropped(lost, entry.at_ms));
                }
                scrubber.apply(&mut entry);
                sink.write(&entry);
            }
            Message::Flush(done) => {
                // 뒤따르는 기록이 없으면 버린 수가 남지 않는다.
                let lost = dropped.swap(0, Ordering::Relaxed);
                if lost > 0 {
                    sink.write(&Entry::dropped(
                        lost,
                        crate::frontend_health::epoch_millis(),
                    ));
                }
                let _ = done.try_send(());
            }
        }
    }
}

/// 기록이 가는 두 파일. 한 파일을 쓰지 못해도 다른 파일에는 남긴다.
struct Sinks<'a> {
    app: Sink<'a>,
    lifecycle: Sink<'a>,
}

impl<'a> Sinks<'a> {
    fn new(files: &'a Files) -> Self {
        Self {
            app: Sink {
                path: &files.app,
                previous: APP_PREVIOUS_LOG,
                limit: APP_LOG_MAX_BYTES,
                unwritten: 0,
            },
            lifecycle: Sink {
                path: &files.lifecycle,
                previous: LIFECYCLE_PREVIOUS_LOG,
                limit: LIFECYCLE_LOG_MAX_BYTES,
                unwritten: 0,
            },
        }
    }

    fn write(&mut self, entry: &Entry) {
        self.app.write(entry);
        if entry.lifecycle {
            self.lifecycle.write(entry);
        }
    }
}

/// 파일 하나에 쓰고, 쓰지 못한 수를 다음에 쓴 줄 뒤에 남긴다.
struct Sink<'a> {
    path: &'a Path,
    previous: &'static str,
    limit: u64,
    unwritten: u64,
}

impl Sink<'_> {
    fn write(&mut self, entry: &Entry) {
        if self.append(entry).is_err() {
            self.unwritten += 1;
        } else if self.unwritten > 0 {
            let gap = Entry::unwritten(self.unwritten, entry.at_ms);
            if self.append(&gap).is_ok() {
                self.unwritten = 0;
            }
        }
    }

    /// 실패는 알릴 곳이 없다. 여기서 `tracing`을 부르면 실패가 자기 자신을 다시 부른다.
    ///
    /// 이 파일은 이 스레드만 쓴다. 다른 진단 파일의 쓰기를 기다리지 않는다.
    fn append(&self, entry: &Entry) -> Result<(), AppError> {
        append_unshared(self.path, self.previous, entry, self.limit)
    }
}
