//! Linux vsock. Owned FDs are wrapped exactly once. All FFI calls borrow live
//! repr(C) socket addresses and lengths for the duration of the syscall.
use anyhow::{Context, Result, bail};
use std::{
    fs::File,
    io,
    mem::size_of,
    os::fd::{FromRawFd, RawFd},
    os::raw::{c_int, c_void},
};

const TIMEOUT: u64 = 120;
const HOST_CID: u32 = 2;

fn ok(r: c_int) -> io::Result<()> {
    if r == 0 {
        Ok(())
    } else {
        Err(io::Error::last_os_error())
    }
}

fn addr(cid: u32, port: u32) -> libc::sockaddr_vm {
    let mut a: libc::sockaddr_vm = unsafe { std::mem::zeroed() };
    a.svm_family = libc::AF_VSOCK as libc::sa_family_t;
    a.svm_cid = cid;
    a.svm_port = port;
    a
}

fn timeouts(fd: RawFd) -> io::Result<()> {
    let t = libc::timeval {
        tv_sec: TIMEOUT as libc::time_t,
        tv_usec: 0,
    };
    for o in [libc::SO_RCVTIMEO, libc::SO_SNDTIMEO] {
        ok(unsafe {
            libc::setsockopt(
                fd,
                libc::SOL_SOCKET,
                o,
                &t as *const _ as *const c_void,
                size_of::<libc::timeval>() as libc::socklen_t,
            )
        })?;
    }
    Ok(())
}

fn nonblock(fd: RawFd, on: bool) -> io::Result<()> {
    let f = unsafe { libc::fcntl(fd, libc::F_GETFL) };
    if f < 0 {
        return Err(io::Error::last_os_error());
    }
    ok(unsafe {
        libc::fcntl(
            fd,
            libc::F_SETFL,
            if on {
                f | libc::O_NONBLOCK
            } else {
                f & !libc::O_NONBLOCK
            },
        )
    })
}

fn connect(fd: RawFd, a: &libc::sockaddr_vm) -> io::Result<()> {
    nonblock(fd, true)?;
    let n = size_of::<libc::sockaddr_vm>() as libc::socklen_t;
    if unsafe { libc::connect(fd, a as *const _ as *const libc::sockaddr, n) } != 0 {
        let e = io::Error::last_os_error();
        if e.raw_os_error() != Some(libc::EINPROGRESS) {
            return Err(e);
        }
        let mut p = libc::pollfd {
            fd,
            events: libc::POLLOUT,
            revents: 0,
        };
        if unsafe { libc::poll(&mut p, 1, 2_000) } <= 0 {
            return Err(io::Error::new(
                io::ErrorKind::TimedOut,
                "vsock connect timeout",
            ));
        }
        let (mut serr, mut len) = (0 as c_int, size_of::<c_int>() as libc::socklen_t);
        ok(unsafe {
            libc::getsockopt(
                fd,
                libc::SOL_SOCKET,
                libc::SO_ERROR,
                &mut serr as *mut _ as *mut c_void,
                &mut len,
            )
        })?;
        if serr != 0 {
            return Err(io::Error::from_raw_os_error(serr));
        }
    }
    nonblock(fd, false)
}

pub fn dial(cid: u32, port: u32) -> Result<File> {
    if cid < 3 || cid == u32::MAX || port == 0 || port == u32::MAX {
        bail!("bad vsock address");
    }
    let fd = unsafe { libc::socket(libc::AF_VSOCK, libc::SOCK_STREAM | libc::SOCK_CLOEXEC, 0) };
    if fd < 0 {
        return Err(io::Error::last_os_error().into());
    }
    let file = unsafe { File::from_raw_fd(fd) };
    timeouts(fd)?;
    connect(fd, &addr(cid, port)).context("vsock connect")?;
    Ok(file)
}

/// Retry only before any connection has been established. Never replay a job.
pub fn wait_for_worker(cid: u32, port: u32) -> Result<File> {
    use std::time::{Duration, Instant};
    let start = Instant::now();
    let mut delay = Duration::from_millis(200);
    loop {
        match dial(cid, port) {
            Ok(file) => return Ok(file),
            Err(error) => {
                let transient = error.downcast_ref::<io::Error>().is_some_and(|e| {
                    matches!(
                        e.kind(),
                        io::ErrorKind::ConnectionRefused
                            | io::ErrorKind::TimedOut
                            | io::ErrorKind::ConnectionReset
                    )
                });
                if !transient || start.elapsed() >= Duration::from_secs(20) {
                    return Err(error);
                }
                std::thread::sleep(delay);
                delay = (delay * 2).min(Duration::from_secs(2));
            }
        }
    }
}

pub fn accept(port: u32) -> Result<File> {
    if port == 0 || port == u32::MAX {
        bail!("bad vsock port");
    }
    let fd = unsafe { libc::socket(libc::AF_VSOCK, libc::SOCK_STREAM | libc::SOCK_CLOEXEC, 0) };
    if fd < 0 {
        return Err(io::Error::last_os_error().into());
    }
    let _listener = unsafe { File::from_raw_fd(fd) };
    let a = addr(u32::MAX, port);
    let n = size_of::<libc::sockaddr_vm>() as libc::socklen_t;
    ok(unsafe { libc::bind(fd, &a as *const _ as *const libc::sockaddr, n) })
        .context("vsock bind")?;
    ok(unsafe { libc::listen(fd, 8) }).context("vsock listen")?;
    let cfd = unsafe {
        libc::accept4(
            fd,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            libc::SOCK_CLOEXEC,
        )
    };
    if cfd < 0 {
        return Err(io::Error::last_os_error().into());
    }
    let file = unsafe { File::from_raw_fd(cfd) };
    timeouts(cfd).context("vsock timeouts")?;
    let mut p: libc::sockaddr_vm = unsafe { std::mem::zeroed() };
    let mut len = n;
    ok(unsafe { libc::getpeername(cfd, &mut p as *mut _ as *mut libc::sockaddr, &mut len) })
        .context("vsock peer")?;
    if len < n || p.svm_family != libc::AF_VSOCK as libc::sa_family_t || p.svm_cid != HOST_CID {
        bail!("rejected vsock peer cid {}", p.svm_cid);
    }
    Ok(file)
}
#[test]
fn reserved_addresses_are_rejected() {
    for cid in [0, 1, 2, u32::MAX] {
        assert!(dial(cid, 5555).is_err())
    }
    assert!(accept(0).is_err());
}
