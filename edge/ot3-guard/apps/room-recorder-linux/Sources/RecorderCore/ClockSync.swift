// OT3 D3: is the system clock NTP-synchronised? Journalled at start and every ten minutes, and written into
// capture-device.json as `clock_synced`. Information for whoever aligns several tapes afterwards; the capture never
// waits on it, and nothing here can fail a recording. The probe itself (a file test and a bounded `timedatectl`) is in
// room-recorder; this file is the pure part.
import CTimex
import Foundation
#if canImport(Glibc)
import Glibc
#endif

public struct ClockSyncReading: Equatable, Sendable {
    public var synced: Bool
    /// ISO 8601 UTC, whole seconds.
    public var checkedAt: String
    /// What decided it: `adjtimex` (the kernel's own NTP state), `timesyncd` (the flag file), `timedatectl`, or `unknown`
    /// (no source answered; `synced` is then false).
    public var via: String

    public init(synced: Bool, checkedAt: String, via: String) {
        self.synced = synced
        self.checkedAt = checkedAt
        self.via = via
    }
}

public enum ClockSync {
    /// How often the check repeats.
    public static let intervalSeconds: Double = 600
    /// systemd-timesyncd creates this file once it has synchronised.
    public static let timesyncFlagPath = "/run/systemd/timesync/synchronized"

    /// `timedatectl show -p NTPSynchronized` prints `NTPSynchronized=yes` or `=no`. Anything else is nil (no answer).
    public static func parseTimedatectl(_ output: String) -> Bool? {
        for line in output.split(whereSeparator: \.isNewline) {
            let parts = line.split(separator: "=", maxSplits: 1, omittingEmptySubsequences: false)
            guard parts.count == 2, parts[0] == "NTPSynchronized" else { continue }
            switch parts[1].trimmingCharacters(in: .whitespaces).lowercased() {
            case "yes": return true
            case "no": return false
            default: return nil
            }
        }
        return nil
    }

    /// The kernel's NTP state, as `adjtimex(2)` with modes 0 (read-only) reports it.
    public struct KernelState: Equatable, Sendable {
        public var status: Int
        /// Microseconds.
        public var maxError: Int
        public init(status: Int, maxError: Int) {
            self.status = status
            self.maxError = maxError
        }
    }

    /// STA_UNSYNC in <sys/timex.h>: the kernel sets it until a time source has disciplined the clock.
    public static let staUnsync = 0x0040
    /// The kernel itself pins maxerror at 16 s (NTP_PHASE_LIMIT) while nothing disciplines the clock.
    public static let maxErrorLimitMicros = 16_000_000

    /// Synchronised iff the kernel does not flag it unsynchronised AND its error bound is under 16 s.
    public static func kernelSynced(_ state: KernelState) -> Bool {
        state.status & staUnsync == 0 && state.maxError < maxErrorLimitMicros
    }

    /// True when this process runs under a seccomp FILTER (/proc/self/status `Seccomp: 2`). Measured under systemd 259: with
    /// `SystemCallFilter=@system-service` (the room-recorder@ unit) adjtimex is not in the allow list and the default action
    /// KILLS the process with SIGSYS (with or without ProtectClock=yes, which denies the @clock group as well). So under a
    /// filter the kernel source is not tried: the flag file and timedatectl answer instead.
    public static func underSeccompFilter(status: String? = try? String(contentsOfFile: "/proc/self/status", encoding: .utf8)) -> Bool {
        guard let status else { return true }  // cannot tell: assume a filter, never risk a SIGSYS
        for line in status.split(separator: "\n") where line.hasPrefix("Seccomp:") {
            return line.dropFirst("Seccomp:".count).trimmingCharacters(in: .whitespaces) != "0"
        }
        return false  // no Seccomp line: a kernel without seccomp support
    }

    /// `adjtimex` with modes 0 changes nothing. Nil when it is not tried (a seccomp filter is active, see above) or fails.
    public static func readKernel() -> KernelState? {
        guard !underSeccompFilter() else { return nil }
        var status = 0, maxError = 0
        guard ctimex_read(&status, &maxError) == 0 else { return nil }
        return KernelState(status: status, maxError: maxError)
    }

    /// The decision, with every source passed in (nil = that source gave no answer): the kernel's NTP state first (it
    /// covers chrony, ntpd and timesyncd alike and needs no D-Bus), then the timesyncd flag file, then timedatectl.
    /// None answering is `synced: false`, via `unknown`.
    public static func decide(kernel: KernelState? = nil, flagFilePresent: Bool, timedatectlOutput: String?, checkedAt: String) -> ClockSyncReading {
        if let kernel { return ClockSyncReading(synced: kernelSynced(kernel), checkedAt: checkedAt, via: "adjtimex") }
        if flagFilePresent { return ClockSyncReading(synced: true, checkedAt: checkedAt, via: "timesyncd") }
        if let output = timedatectlOutput, let synced = parseTimedatectl(output) {
            return ClockSyncReading(synced: synced, checkedAt: checkedAt, via: "timedatectl")
        }
        return ClockSyncReading(synced: false, checkedAt: checkedAt, via: "unknown")
    }

    /// One reading, trying the sources in order and stopping at the first that answers (so timedatectl, the slow one, runs
    /// only when the kernel call and the flag file gave nothing).
    public static func read(kernel: () -> KernelState? = { readKernel() }, flagPath: String = timesyncFlagPath,
                            timedatectlPath: String = "/usr/bin/timedatectl", timeoutSeconds: Double = 3, now: Date = Date()) -> ClockSyncReading {
        let at = iso8601(now)
        if let state = kernel() { return decide(kernel: state, flagFilePresent: false, timedatectlOutput: nil, checkedAt: at) }
        if FileManager.default.fileExists(atPath: flagPath) { return decide(flagFilePresent: true, timedatectlOutput: nil, checkedAt: at) }
        return decide(flagFilePresent: false, timedatectlOutput: runTimedatectl(path: timedatectlPath, timeoutSeconds: timeoutSeconds), checkedAt: at)
    }

    /// `timedatectl show -p NTPSynchronized`, abandoned after `timeoutSeconds`; nil when it is missing, fails or times out.
    /// The child is made leader of its own process group and a timeout kills the whole group, so anything it spawned goes too.
    public static func runTimedatectl(path: String, timeoutSeconds: Double) -> String? {
        var fds: [Int32] = [0, 0]
        guard pipe(&fds) == 0 else { return nil }
        let readEnd = fds[0], writeEnd = fds[1]
        defer { close(readEnd) }
        var actions = posix_spawn_file_actions_t()
        posix_spawn_file_actions_init(&actions)
        defer { posix_spawn_file_actions_destroy(&actions) }
        posix_spawn_file_actions_addopen(&actions, 0, "/dev/null", O_RDONLY, 0)
        posix_spawn_file_actions_adddup2(&actions, writeEnd, 1)
        posix_spawn_file_actions_addopen(&actions, 2, "/dev/null", O_WRONLY, 0)
        posix_spawn_file_actions_addclose(&actions, readEnd)
        posix_spawn_file_actions_addclose(&actions, writeEnd)
        var attr = posix_spawnattr_t()
        posix_spawnattr_init(&attr)
        defer { posix_spawnattr_destroy(&attr) }
        posix_spawnattr_setpgroup(&attr, 0)
        posix_spawnattr_setflags(&attr, Int16(POSIX_SPAWN_SETPGROUP))
        let argv: [UnsafeMutablePointer<CChar>?] = [strdup(path), strdup("show"), strdup("-p"), strdup("NTPSynchronized"), nil]
        defer { argv.forEach { free($0) } }
        var pid: pid_t = 0
        let spawned = posix_spawn(&pid, path, &actions, &attr, argv, environ)
        close(writeEnd)
        guard spawned == 0 else { return nil }
        func monotonic() -> Double {
            var ts = timespec()
            clock_gettime(CLOCK_MONOTONIC, &ts)
            return Double(ts.tv_sec) + Double(ts.tv_nsec) / 1e9
        }
        let deadline = monotonic() + timeoutSeconds
        var status: Int32 = 0
        while true {
            let done = waitpid(pid, &status, WNOHANG)
            if done == pid { break }
            if done < 0 && errno != EINTR { return nil }
            if monotonic() > deadline {
                kill(-pid, SIGKILL)  // the group, not just the child
                _ = waitpid(pid, &status, 0)
                return nil
            }
            usleep(20_000)
        }
        guard status & 0x7f == 0, (status >> 8) & 0xff == 0 else { return nil }  // exited normally, with status 0
        var out = [UInt8](repeating: 0, count: 4096)
        _ = fcntl(readEnd, F_SETFL, O_NONBLOCK)
        let n = Glibc.read(readEnd, &out, out.count)
        return n > 0 ? String(decoding: out[0..<n], as: UTF8.self) : nil
    }

    public static func iso8601(_ date: Date) -> String {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime]
        formatter.timeZone = TimeZone(identifier: "UTC")
        return formatter.string(from: date)
    }
}
