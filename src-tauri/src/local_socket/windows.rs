//! `AF_UNIX` streams whose blocked calls always end when the stream does.
//!
//! **The peer closes.** On Windows a blocking `recv` that is already waiting
//! when the peer closes sometimes never returns: about one in 2,000 short
//! connections in a stress run. A read issued afterwards does see the end of
//! the stream. The reader's thread, socket and connection slot stayed taken
//! for the life of the process. So a read first waits in `WSAPoll`, which did
//! not miss a close in the same run, and calls `recv` only when it has
//! something to return.
//!
//! A `recv` with `SO_RCVTIMEO` that is retried would also notice, but Windows
//! leaves a socket whose `recv` timed out in an undefined state, and terminal
//! input goes through here.
//!
//! **Another thread shuts the stream down.** Windows does not wake a `send`,
//! `recv` or `WSAPoll` that is already blocked, unlike Linux. Without the
//! peer's help it stayed blocked, so a client that stopped reading kept the
//! daemon from handing its session to the next one. `shutdown` therefore also
//! cancels what is pending on the socket, through any of its handles.

use std::io::{self, Read, Write};
use std::net::Shutdown;
use std::os::windows::io::AsRawSocket;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use uds_windows::{SocketAddr, UnixListener, UnixStream};
use windows_sys::Win32::Networking::WinSock::{WSAPoll, POLLRDNORM, SOCKET_ERROR, WSAPOLLFD};
use windows_sys::Win32::System::IO::CancelIoEx;

/// Longest single wait. What one wait missed is seen at the next, because
/// `WSAPoll` reports the state and not the event.
const POLL_SLICE: Duration = Duration::from_secs(30);

#[derive(Debug)]
pub struct Stream {
    socket: UnixStream,
    /// Reading was shut down here, through this handle or a clone. `WSAPoll`
    /// does not report that, while `recv` fails at once.
    read_shut: Arc<AtomicBool>,
}

impl Stream {
    fn new(socket: UnixStream) -> Self {
        Self {
            socket,
            read_shut: Arc::default(),
        }
    }

    pub fn connect(path: impl AsRef<Path>) -> io::Result<Self> {
        UnixStream::connect(path).map(Self::new)
    }

    pub fn try_clone(&self) -> io::Result<Self> {
        Ok(Self {
            socket: self.socket.try_clone()?,
            read_shut: Arc::clone(&self.read_shut),
        })
    }

    pub fn set_read_timeout(&self, timeout: Option<Duration>) -> io::Result<()> {
        self.socket.set_read_timeout(timeout)
    }

    pub fn set_write_timeout(&self, timeout: Option<Duration>) -> io::Result<()> {
        self.socket.set_write_timeout(timeout)
    }

    /// `Shutdown::Both` also ends calls other threads are blocked in.
    pub fn shutdown(&self, how: Shutdown) -> io::Result<()> {
        if how != Shutdown::Write {
            self.read_shut.store(true, Ordering::Release);
        }
        let result = self.socket.shutdown(how);
        if how == Shutdown::Both {
            // SAFETY: the handle is open for as long as `self` is, and a null
            // `OVERLAPPED` names every pending request. Failing only means
            // that nothing was pending.
            unsafe { CancelIoEx(self.socket.as_raw_socket() as _, std::ptr::null()) };
        }
        result
    }

    /// Wait until a `recv` would return at once: bytes, the end of the stream
    /// or an error. Fails with `TimedOut` after the stream's read timeout.
    fn wait_readable(&self) -> io::Result<()> {
        let deadline = self
            .socket
            .read_timeout()?
            .map(|timeout| Instant::now() + timeout);
        // Checked at every turn: a shutdown may come just before the wait.
        while !self.read_shut.load(Ordering::Acquire) {
            let wait = match deadline {
                Some(deadline) => deadline
                    .saturating_duration_since(Instant::now())
                    .min(POLL_SLICE),
                None => POLL_SLICE,
            };
            let mut poll = WSAPOLLFD {
                fd: self.socket.as_raw_socket() as usize,
                events: POLLRDNORM,
                revents: 0,
            };
            // Rounded up, so a wait shorter than 1 ms does not spin.
            let wait_ms = wait.as_micros().div_ceil(1_000) as i32;
            // SAFETY: `poll` is one valid, writable entry for the whole call,
            // and `self` keeps the socket open.
            match unsafe { WSAPoll(&mut poll, 1, wait_ms) } {
                SOCKET_ERROR => return Err(io::Error::last_os_error()),
                0 if deadline.is_some_and(|deadline| Instant::now() >= deadline) => {
                    return Err(io::Error::new(
                        io::ErrorKind::TimedOut,
                        "local socket read timed out",
                    ));
                }
                0 => {}
                _ => return Ok(()),
            }
        }
        Ok(())
    }
}

impl Read for &Stream {
    fn read(&mut self, buffer: &mut [u8]) -> io::Result<usize> {
        self.wait_readable()?;
        (&self.socket).read(buffer)
    }
}

impl Read for Stream {
    fn read(&mut self, buffer: &mut [u8]) -> io::Result<usize> {
        (&*self).read(buffer)
    }
}

impl Write for &Stream {
    fn write(&mut self, buffer: &[u8]) -> io::Result<usize> {
        (&self.socket).write(buffer)
    }

    fn flush(&mut self) -> io::Result<()> {
        (&self.socket).flush()
    }
}

impl Write for Stream {
    fn write(&mut self, buffer: &[u8]) -> io::Result<usize> {
        (&*self).write(buffer)
    }

    fn flush(&mut self) -> io::Result<()> {
        (&*self).flush()
    }
}

/// Hands out [`Stream`]s, so every accepted connection reads the same way.
#[derive(Debug)]
pub struct Listener(UnixListener);

impl Listener {
    pub fn bind(path: impl AsRef<Path>) -> io::Result<Self> {
        UnixListener::bind(path).map(Self)
    }

    pub fn accept(&self) -> io::Result<(Stream, SocketAddr)> {
        let (stream, address) = self.0.accept()?;
        Ok((Stream::new(stream), address))
    }

    pub fn incoming(&self) -> impl Iterator<Item = io::Result<Stream>> + '_ {
        std::iter::repeat_with(|| self.accept().map(|(stream, _)| stream))
    }
}
