import Foundation
import XCTest
import ReleaseInfo
@testable import BenchCore

/// O27b: app_version is always numeric (R20 blocker A).
final class O27bTests: XCTestCase {
    static func fixture(_ name: String) throws -> Data { try O27Tests.fixture(name) }

    // MARK: O27b app_version is always numeric

    /// The server's rule, ported from origin/main lib/bench-bus-constants.ts:864-878 (`appVersionAtLeast`):
    ///   const parse = (v) => { const t = typeof v === "string" ? v.trim() : ""; return /^\d+(\.\d+){0,3}$/.test(t) ? t.split(".").map(Number) : null; };
    ///   if (!a || !b) return false; for (k < max(len)) { x = a[k] ?? 0; y = b[k] ?? 0; if (x !== y) return x > y; } return true;
    static func appVersionAtLeast(_ version: String?, _ min: String) -> Bool {
        func parse(_ v: String?) -> [Int]? {
            let t = (v ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            guard t.range(of: #"^[0-9]+(\.[0-9]+){0,3}$"#, options: .regularExpression) != nil else { return nil }
            return t.split(separator: ".").map { Int($0)! }
        }
        guard let a = parse(version), let b = parse(min) else { return false }
        for k in 0..<max(a.count, b.count) {
            let x = k < a.count ? a[k] : 0, y = k < b.count ? b[k] : 0
            if x != y { return x > y }
        }
        return true
    }

    func testCompiledVersionEqualsTheVersionFile() throws {
        let versionFile = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("VERSION")
        let text = try String(contentsOf: versionFile, encoding: .utf8).trimmingCharacters(in: .whitespacesAndNewlines)
        XCTAssertEqual(CompiledVersion.value, text)
    }

    func testServerRulePortBehaves() {
        XCTAssertTrue(Self.appVersionAtLeast("0.1.22.2", "0.1.22"))
        XCTAssertTrue(Self.appVersionAtLeast("0.1.22", "0.1.22"))
        XCTAssertFalse(Self.appVersionAtLeast("0.1.21.9", "0.1.22"))
        XCTAssertFalse(Self.appVersionAtLeast("linux-u3", "0.1.21"))
        XCTAssertFalse(Self.appVersionAtLeast("unknown", "0.1.21"))
    }

    func testAppVersionIsNumericAndPassesTheServerGatesInEveryCase() async throws {
        let stamped = try XCTUnwrap(ReleaseIdentity.parse(try Self.fixture("release.json")))
        let malformed = ReleaseIdentity.parse(Data("{not json".utf8))
        let missing = ReleaseIdentity.besideExecutable("/nonexistent/dir/room-bench")
        XCTAssertNil(malformed)
        let cases: [(String, ReleaseIdentity, String)] = [
            ("stamped", stamped, stamped.version),
            ("stamped, older than compiled", ReleaseIdentity(version: "0.1.22.2", buildSHA: "0123456789ab"), CompiledVersion.value),
            ("stamped 0.1.20", ReleaseIdentity(version: "0.1.20", buildSHA: "0123456789ab"), "0.1.23.0"),
            ("stamped 0.1.24", ReleaseIdentity(version: "0.1.24", buildSHA: "0123456789ab"), "0.1.24"),
            ("stamped equal", ReleaseIdentity(version: "0.1.23", buildSHA: "0123456789ab"), "0.1.23"),
            ("stamped, non-numeric version", ReleaseIdentity(version: "linux-u3", buildSHA: "abc"), CompiledVersion.value),
            ("missing", missing, CompiledVersion.value),
            ("malformed", malformed ?? .unknown, CompiledVersion.value),
            ("unstamped", .unstamped(), CompiledVersion.value),
        ]
        for (name, release, expected) in cases {
            XCTAssertEqual(release.appVersion, expected, name)
            XCTAssertTrue(ReleaseIdentity.isNumericVersion(release.appVersion), name)
            XCTAssertTrue(Self.appVersionAtLeast(release.appVersion, "0.1.22"), name)
            XCTAssertTrue(Self.appVersionAtLeast(release.appVersion, "0.1.21"), name)
        }
        XCTAssertEqual(stamped.appVersion, "0.1.23.0")
        XCTAssertEqual(CompiledVersion.value, "0.1.23.0")
        for bad in ["", "1.", ".1", "1..2", "1.2.3.4.5", "linux-u3", "unknown", "1.2a", "\u{0661}.1"] {
            XCTAssertFalse(ReleaseIdentity.isNumericVersion(bad), bad)
        }
    }
}

extension EngineTests {
    /// The poll's installFields and report_diag send the same numeric app_version (stamped, then unstamped).
    func testPollAndDiagSendTheNumericAppVersion() async throws {
        for (release, expected) in [(ReleaseIdentity(version: "0.1.23.0", buildSHA: "0123456789abcdef0123456789abcdef01234567"), "0.1.23.0"),
                                    (ReleaseIdentity.unknown, CompiledVersion.value)] {
            let r = try rig(release: release)
            echoAcks(r.transport)
            let fields = await r.engine.installFields()
            XCTAssertEqual(fields.appVersion, expected)
            await r.engine.handle(BenchCommand(id: "d1", kind: .reportDiag, args: .null))
            let ack = try XCTUnwrap(acks(r.transport).last?.1)
            let diag = try XCTUnwrap((ack["diag"] ?? (ack["verb"] as? [String: Any])?["diag"]) as? [String: Any])
            XCTAssertEqual(diag["app_version"] as? String, expected)
            XCTAssertTrue(O27bTests.appVersionAtLeast(diag["app_version"] as? String, "0.1.22"))
        }
    }
}
