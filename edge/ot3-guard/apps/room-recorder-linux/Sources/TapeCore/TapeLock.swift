// OT3 D2: one recorder per tape. The recorder holds an exclusive flock on <tape>/tape.lock for its whole life; a second
// recorder pointed at the same directory is refused (room-recorder exits 6) instead of silently interleaving two writers
// into one tape. The kernel drops the lock when the process dies, however it dies, so a crash never leaves a stale lock.
// room-bench takes no lock: it only reads the tape.
//
// The descriptor is close-on-exec, except across the re-exec that a device re-pin does: `prepareForExec()` clears the flag
// and names the descriptor in the environment, and the new image recognises it (same file, flock still ours) instead of
// opening and locking afresh. So the lock is never released in between, and a second recorder cannot win that window.
import Foundation
#if canImport(Glibc)
import Glibc
#endif

public struct TapeLockError: Error, CustomStringConvertible, Equatable {
    public enum Kind: Equatable, Sendable {
        /// Another process holds the lock. `holderPID` is what that process wrote into the file, when readable.
        case held(holderPID: Int32?)
        /// The lock file or its directory could not be made or opened.
        case io
    }
    public let kind: Kind
    public let path: String
    public let message: String
    public var description: String { message }
}

public final class TapeLock: @unchecked Sendable {
    public static let fileName = "tape.lock"
    /// Names the descriptor a re-exec passes on. It is only a hint: the new image checks it is the lock file and locks it.
    public static let inheritVariable = "ROOM_RECORDER_TAPE_LOCK_FD"

    public let path: String
    private var fd: Int32

    private init(path: String, fd: Int32) {
        self.path = path
        self.fd = fd
    }

    /// Takes the lock without waiting. Creates the tape directory if it does not exist yet. Throws `.held` when another
    /// process (or another open of the file in this one) holds it.
    public static func acquire(directory: URL) throws -> TapeLock {
        do { try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true) } catch {
            throw TapeLockError(kind: .io, path: directory.path, message: "cannot create the tape directory \(directory.path): \(error)")
        }
        let path = directory.appendingPathComponent(fileName).path
        if let inherited = inheritedLock(path: path) { return inherited }
        let fd = open(path, O_RDWR | O_CREAT | O_CLOEXEC | O_NOFOLLOW, 0o600)
        guard fd >= 0 else {
            throw TapeLockError(kind: .io, path: path, message: "cannot open \(path): \(String(cString: strerror(errno)))")
        }
        guard flock(fd, LOCK_EX | LOCK_NB) == 0 else {
            let why = errno
            let holder = holderPID(fd)
            close(fd)
            if why == EWOULDBLOCK {
                let who = holder.map { " (pid \($0))" } ?? ""
                throw TapeLockError(kind: .held(holderPID: holder), path: path,
                                    message: "TAPE LOCKED: another room-recorder\(who) already holds \(path); two recorders must never share a tape. Exiting without touching it.")
            }
            throw TapeLockError(kind: .io, path: path, message: "cannot lock \(path): \(String(cString: strerror(why)))")
        }
        // Diagnostic only: who holds it. The lock is the flock, never this text.
        if ftruncate(fd, 0) == 0 {
            let text = "\(getpid())\n"
            _ = text.withCString { pwrite(fd, $0, strlen($0), 0) }
        }
        return TapeLock(path: path, fd: fd)
    }

    /// The descriptor a re-exec'd image inherited, when it is this tape's lock file and the flock is (still) ours. flock(2)
    /// on a descriptor that already holds the lock succeeds; one held by anyone else's open file description would not.
    private static func inheritedLock(path: String) -> TapeLock? {
        guard let raw = getenv(inheritVariable), let fd = Int32(String(cString: raw)), fd > 2 else { return nil }
        unsetenv(inheritVariable)
        var mine = stat(), named = stat()
        // Anything that is not this tape's lock file is left alone (the variable is only a hint).
        guard fstat(fd, &mine) == 0, stat(path, &named) == 0, mine.st_dev == named.st_dev, mine.st_ino == named.st_ino else { return nil }
        guard flock(fd, LOCK_EX | LOCK_NB) == 0 else {
            close(fd)  // the lock file, but someone else holds it: drop our copy and let the ordinary path report it
            return nil
        }
        _ = fcntl(fd, F_SETFD, FD_CLOEXEC)
        return TapeLock(path: path, fd: fd)
    }

    /// Call just before `execv`: the descriptor survives the exec and the environment names it. Returns the descriptor.
    @discardableResult
    public func prepareForExec() -> Int32? {
        guard fd >= 0 else { return nil }
        let flags = fcntl(fd, F_GETFD)
        guard flags >= 0, fcntl(fd, F_SETFD, flags & ~FD_CLOEXEC) == 0 else { return nil }
        setenv(Self.inheritVariable, String(fd), 1)
        return fd
    }

    /// Releases the lock now (a process exit does the same).
    public func release() {
        guard fd >= 0 else { return }
        close(fd)
        fd = -1
    }

    deinit { release() }

    private static func holderPID(_ fd: Int32) -> Int32? {
        var buffer = [UInt8](repeating: 0, count: 32)
        let n = pread(fd, &buffer, buffer.count, 0)
        guard n > 0 else { return nil }
        return Int32(String(decoding: buffer[0..<n], as: UTF8.self).trimmingCharacters(in: .whitespacesAndNewlines))
    }
}
