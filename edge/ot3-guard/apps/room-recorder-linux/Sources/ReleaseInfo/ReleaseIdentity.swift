import Foundation

/// O27. What a build says it is: `release.json`, written next to the binaries by tools/stamp-release.sh at build time.
///
///     { "version": "0.1.23.0", "build_sha": "<40 hex>",
///       "binaries": { "room-bench": { "sha256": "<64 hex>", "build_id": "<hex>" }, ... } }
///
/// Read-only here. Nothing in this module signs, packages or checks a release; it only reports what the file says, and a
/// file that is missing or malformed is `unknown` rather than an error: a build without a stamp must still run.
public struct ReleaseIdentity: Equatable, Sendable {
    public struct Binary: Equatable, Sendable {
        public var sha256: String
        public var buildID: String?
        public init(sha256: String, buildID: String?) {
            self.sha256 = sha256
            self.buildID = buildID
        }
    }

    public var version: String
    public var buildSHA: String
    public var binaries: [String: Binary]

    public init(version: String, buildSHA: String, binaries: [String: Binary] = [:]) {
        self.version = version
        self.buildSHA = buildSHA
        self.binaries = binaries
    }

    /// No release.json: the version and sha say so instead of being empty.
    public static let unknown = ReleaseIdentity.unstamped()

    public static func unstamped() -> ReleaseIdentity { ReleaseIdentity(version: "unknown", buildSHA: "unknown") }

    public var isStamped: Bool { self != Self.unknown }

    /// The `app_version` the poll and report_diag send: the stamped `version` when it is numeric (digits and dots, one to
    /// four parts, the server's own rule) AND at least the compiled-in VERSION, else the compiled-in VERSION. A stale or
    /// wrong release.json (say 0.1.20) must not switch off the verbs the server gates on 0.1.21 / 0.1.22. Never `unknown`.
    public var appVersion: String {
        isStamped && Self.isNumericVersion(version) && Self.versionAtLeast(version, CompiledVersion.value) ? version : CompiledVersion.value
    }

    /// The server's compare (lib/bench-bus-constants.ts appVersionAtLeast): part by part, a missing part is 0. Both
    /// arguments must be numeric versions, else false.
    public static func versionAtLeast(_ version: String, _ minimum: String) -> Bool {
        guard isNumericVersion(version), isNumericVersion(minimum) else { return false }
        let a = version.split(separator: ".").map { Int($0) ?? 0 }
        let b = minimum.split(separator: ".").map { Int($0) ?? 0 }
        for k in 0..<max(a.count, b.count) {
            let x = k < a.count ? a[k] : 0, y = k < b.count ? b[k] : 0
            if x != y { return x > y }
        }
        return true
    }

    /// `^\d+(\.\d+){0,3}$` (ASCII digits), as lib/bench-bus-constants.ts appVersionAtLeast parses it.
    public static func isNumericVersion(_ v: String) -> Bool {
        let parts = v.split(separator: ".", omittingEmptySubsequences: false)
        return (1...4).contains(parts.count)
            && parts.allSatisfy { !$0.isEmpty && $0.utf8.allSatisfy { $0 >= 0x30 && $0 <= 0x39 } }
    }

    /// `nil` when the data is not a release.json: not an object, `version` or `build_sha` missing or empty, a `sha256`
    /// that is not 64 lowercase hex, or a `build_id` that is present and not lowercase hex. A malformed binary entry
    /// rejects the whole file; half a manifest is not read.
    public static func parse(_ data: Data) -> ReleaseIdentity? {
        guard let root = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
              let version = root["version"] as? String, !version.isEmpty,
              let sha = root["build_sha"] as? String, !sha.isEmpty else { return nil }
        var binaries: [String: Binary] = [:]
        if let raw = root["binaries"] {
            guard let table = raw as? [String: Any] else { return nil }
            for (name, entry) in table {
                guard let entry = entry as? [String: Any],
                      let digest = entry["sha256"] as? String, digest.count == 64, Self.isLowerHex(digest) else { return nil }
                var buildID: String?
                if let raw = entry["build_id"], !(raw is NSNull) {
                    guard let id = raw as? String, !id.isEmpty, Self.isLowerHex(id) else { return nil }
                    buildID = id
                }
                binaries[name] = Binary(sha256: digest, buildID: buildID)
            }
        }
        return ReleaseIdentity(version: version, buildSHA: sha, binaries: binaries)
    }

    public static func load(from url: URL) -> ReleaseIdentity? {
        guard let data = try? Data(contentsOf: url) else { return nil }
        return parse(data)
    }

    /// `release.json` in the directory holding the running executable, or `unknown`.
    public static func besideExecutable(_ executablePath: String) -> ReleaseIdentity {
        let dir = URL(fileURLWithPath: executablePath).deletingLastPathComponent()
        return load(from: dir.appendingPathComponent("release.json")) ?? .unknown
    }

    /// The release.json beside the running executable (`/proc/self/exe`, else argv[0]), or `unknown`.
    public static func current() -> ReleaseIdentity {
        let path = (try? FileManager.default.destinationOfSymbolicLink(atPath: "/proc/self/exe")) ?? CommandLine.arguments[0]
        return besideExecutable(path)
    }

    private static func isLowerHex(_ s: String) -> Bool {
        s.utf8.allSatisfy { ($0 >= 0x30 && $0 <= 0x39) || ($0 >= 0x61 && $0 <= 0x66) }
    }
}
