//! `AF_UNIX` streams whose blocked calls always end when the stream does.
//! Windows needs help with it in three cases.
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
//! cancels what is pending on the socket.
//!
//! **A child process holds a copy.** `uds_windows` makes a socket inheritable
//! and corrects that a moment later. A child started in between keeps a copy,
//! and the peer sees no close until that child exits. Connecting sockets are
//! therefore created not inheritable, and clones share one handle instead of
//! duplicating it. Accepted sockets cannot avoid the moment, so the last
//! [`Stream`] shuts its socket down, which counts for every copy.

use std::io::{self, Read, Write};
use std::net::Shutdown;
use std::os::windows::io::{AsRawSocket, FromRawSocket};
use std::path::Path;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Once};
use std::thread;
use std::time::{Duration, Instant};

use uds_windows::{SocketAddr, UnixListener, UnixStream};
use windows_sys::Win32::Networking::WinSock::{
    connect, WSAPoll, WSASocketW, WSAStartup, AF_UNIX, INVALID_SOCKET, POLLRDNORM, SOCKADDR_UN,
    SOCKET, SOCKET_ERROR, SOCK_STREAM, WSADATA, WSAPOLLFD, WSA_FLAG_NO_HANDLE_INHERIT,
    WSA_FLAG_OVERLAPPED,
};
use windows_sys::Win32::System::IO::CancelIoEx;

/// Longest single wait. What one wait missed is seen at the next, because
/// `WSAPoll` reports the state and not the event.
const POLL_SLICE: Duration = Duration::from_secs(30);

/// Longest a `shutdown` spends ending reads that were about to wait.
const CANCEL_LIMIT: Duration = Duration::from_millis(200);

/// One socket, shared by every [`Stream`] cloned from the first.
#[derive(Debug)]
struct Shared {
    socket: UnixStream,
    /// Reading was shut down on this side. `WSAPoll` does not report that,
    /// while `recv` fails at once.
    read_shut: AtomicBool,
    /// Reads that saw `read_shut` unset and may be waiting, or be about to.
    reads_waiting: AtomicUsize,
}

impl Shared {
    fn raw_socket(&self) -> SOCKET {
        self.socket.as_raw_socket() as SOCKET
    }
}

impl Drop for Shared {
    fn drop(&mut self) {
        // Both halves: a peer blocked in a write is not released by the end
        // of ours. Fails if the stream has ended already.
        let _ = self.socket.shutdown(Shutdown::Both);
    }
}

#[derive(Debug)]
pub struct Stream(Arc<Shared>);

impl Stream {
    fn new(socket: UnixStream) -> Self {
        Self(Arc::new(Shared {
            socket,
            read_shut: AtomicBool::new(false),
            reads_waiting: AtomicUsize::new(0),
        }))
    }

    pub fn connect(path: impl AsRef<Path>) -> io::Result<Self> {
        connect_not_inheritable(path.as_ref()).map(Self::new)
    }

    /// Another owner of the same socket. Unlike handles duplicated by
    /// `uds_windows`, clones share their timeouts, as on Linux.
    pub fn try_clone(&self) -> io::Result<Self> {
        Ok(Self(Arc::clone(&self.0)))
    }

    pub fn set_read_timeout(&self, timeout: Option<Duration>) -> io::Result<()> {
        self.0.socket.set_read_timeout(timeout)
    }

    pub fn set_write_timeout(&self, timeout: Option<Duration>) -> io::Result<()> {
        self.0.socket.set_write_timeout(timeout)
    }

    /// `Shutdown::Both` also ends calls other threads are blocked in.
    pub fn shutdown(&self, how: Shutdown) -> io::Result<()> {
        if how != Shutdown::Write {
            self.0.read_shut.store(true, Ordering::SeqCst);
        }
        let result = self.0.socket.shutdown(how);
        if how == Shutdown::Both {
            self.cancel_pending();
        }
        result
    }

    /// End the calls blocked on this socket. A read may have checked
    /// `read_shut` just before it was set and not wait yet, so there is
    /// nothing to cancel for a moment: repeat until no read is left that could
    /// still wait.
    fn cancel_pending(&self) {
        let started = Instant::now();
        loop {
            // SAFETY: the handle is open for as long as `self` is, and a null
            // `OVERLAPPED` names every pending request. Failing only means
            // that nothing was pending.
            unsafe { CancelIoEx(self.0.raw_socket() as _, std::ptr::null()) };
            if self.0.reads_waiting.load(Ordering::SeqCst) == 0 || started.elapsed() > CANCEL_LIMIT
            {
                return;
            }
            thread::yield_now();
        }
    }

    /// Wait until a `recv` would return at once: bytes, the end of the stream
    /// or an error. Fails with `TimedOut` after the stream's read timeout.
    fn wait_readable(&self) -> io::Result<()> {
        // Counted before `read_shut` is checked: a shutdown sees this read, or
        // this read sees the shutdown.
        self.0.reads_waiting.fetch_add(1, Ordering::SeqCst);
        let result = self.poll_readable();
        self.0.reads_waiting.fetch_sub(1, Ordering::SeqCst);
        result
    }

    fn poll_readable(&self) -> io::Result<()> {
        let deadline = self
            .0
            .socket
            .read_timeout()?
            .map(|timeout| Instant::now() + timeout);
        while !self.0.read_shut.load(Ordering::SeqCst) {
            let wait = match deadline {
                Some(deadline) => deadline
                    .saturating_duration_since(Instant::now())
                    .min(POLL_SLICE),
                None => POLL_SLICE,
            };
            let mut poll = WSAPOLLFD {
                fd: self.0.raw_socket(),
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

/// `UnixStream::connect`, except that no child process can inherit the socket.
fn connect_not_inheritable(path: &Path) -> io::Result<UnixStream> {
    static START: Once = Once::new();
    START.call_once(|| {
        // SAFETY: `WSADATA` is plain data that the call fills in. If it fails,
        // so does `WSASocketW` below, which reports it.
        unsafe {
            let mut data: WSADATA = std::mem::zeroed();
            WSAStartup(0x202, &mut data);
        }
    });

    let invalid = |message| io::Error::new(io::ErrorKind::InvalidInput, message);
    let bytes = path
        .to_str()
        .ok_or_else(|| invalid("socket path is not valid UTF-8"))?
        .as_bytes();
    // SAFETY: `SOCKADDR_UN` is plain data; zeros also terminate the path.
    let mut address: SOCKADDR_UN = unsafe { std::mem::zeroed() };
    if bytes.is_empty() || bytes.contains(&0) || bytes.len() >= address.sun_path.len() {
        return Err(invalid("socket path is empty, too long or contains a null"));
    }
    address.sun_family = AF_UNIX;
    for (target, byte) in address.sun_path.iter_mut().zip(bytes) {
        *target = *byte as _;
    }

    // SAFETY: creates a socket that `UnixStream` owns from here on, and passes
    // `connect` a complete address with its real size.
    unsafe {
        let socket = WSASocketW(
            i32::from(AF_UNIX),
            SOCK_STREAM,
            0,
            std::ptr::null(),
            0,
            WSA_FLAG_OVERLAPPED | WSA_FLAG_NO_HANDLE_INHERIT,
        );
        if socket == INVALID_SOCKET {
            return Err(io::Error::last_os_error());
        }
        let stream = UnixStream::from_raw_socket(socket as _);
        let length = std::mem::size_of::<SOCKADDR_UN>() as i32;
        if connect(socket, std::ptr::from_ref(&address).cast(), length) == SOCKET_ERROR {
            return Err(io::Error::last_os_error());
        }
        Ok(stream)
    }
}

impl Read for &Stream {
    fn read(&mut self, buffer: &mut [u8]) -> io::Result<usize> {
        self.wait_readable()?;
        (&self.0.socket).read(buffer)
    }
}

impl Read for Stream {
    fn read(&mut self, buffer: &mut [u8]) -> io::Result<usize> {
        (&*self).read(buffer)
    }
}

impl Write for &Stream {
    fn write(&mut self, buffer: &[u8]) -> io::Result<usize> {
        (&self.0.socket).write(buffer)
    }

    fn flush(&mut self) -> io::Result<()> {
        (&self.0.socket).flush()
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

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::mpsc;
    use windows_sys::Win32::Foundation::{GetHandleInformation, HANDLE_FLAG_INHERIT};

    fn connected_pair() -> (tempfile::TempDir, Stream, Stream) {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("pair.sock");
        let listener = Listener::bind(&path).unwrap();
        let client = Stream::connect(&path).unwrap();
        let (server, _) = listener.accept().unwrap();
        (dir, client, server)
    }

    #[test]
    fn a_child_process_never_inherits_a_connected_socket() {
        let (_dir, client, _server) = connected_pair();
        let mut flags = u32::MAX;
        // SAFETY: the handle is open and `flags` is writable.
        let read = unsafe { GetHandleInformation(client.0.raw_socket() as _, &mut flags) };
        assert_ne!(read, 0);
        assert_eq!(flags & HANDLE_FLAG_INHERIT, 0);
    }

    #[test]
    fn the_last_handle_ends_the_stream_even_if_a_child_inherited_the_socket() {
        let (_dir, mut client, mut server) = connected_pair();
        server
            .set_read_timeout(Some(Duration::from_secs(5)))
            .unwrap();
        // Stands for the copy that a child process holds while it runs.
        let _inherited = client.0.socket.try_clone().unwrap();

        let mut clone = client.try_clone().unwrap();
        client.write_all(b"first ").unwrap();
        drop(client);
        // One handle is left, so the stream goes on.
        clone.write_all(b"last").unwrap();
        drop(clone);
        let mut received = String::new();
        server.read_to_string(&mut received).unwrap();
        assert_eq!(received, "first last");
    }

    #[test]
    fn the_last_handle_also_releases_a_peer_blocked_in_a_write() {
        let (_dir, client, mut server) = connected_pair();
        let _inherited = client.0.socket.try_clone().unwrap();
        let (ended, wait) = mpsc::channel();
        thread::spawn(move || {
            while server.write_all(&[0u8; 64 * 1024]).is_ok() {}
            ended.send(()).unwrap();
        });
        thread::sleep(Duration::from_millis(300));
        drop(client);
        wait.recv_timeout(Duration::from_secs(5))
            .expect("the peer's write must end with the stream");
    }
}
