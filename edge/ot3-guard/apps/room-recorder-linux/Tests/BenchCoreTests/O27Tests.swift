import Foundation
import XCTest
import ReleaseInfo
@testable import BenchCore

/// O27: the pieces of ORB2's 0.1.22.2 that this tree lacked. Fixtures carry ORB2's key set with placeholder values.
final class O27Tests: XCTestCase {
    static func fixture(_ name: String) throws -> Data {
        let dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("Fixtures")
        return try Data(contentsOf: dir.appendingPathComponent(name))
    }

    static func object(_ data: Data) throws -> [String: Any] {
        try XCTUnwrap(try JSONSerialization.jsonObject(with: data) as? [String: Any])
    }

    static func encoded(_ config: RoomConfig) throws -> [String: Any] {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
        return try object(try encoder.encode(config))
    }

    // MARK: config round trip

    func testORB2ConfigRoundTripsEveryKeyAndValue() throws {
        let data = try Self.fixture("orb2-shaped-config.json")
        let config = try JSONDecoder().decode(RoomConfig.self, from: data)
        XCTAssertEqual(config.inputVolume, 0.7096774193548387)
        XCTAssertNil(config.inputGainDeferred)
        XCTAssertFalse(config.alwaysOn)
        let out = try Self.encoded(config)
        let want = try Self.object(data)
        XCTAssertEqual(Set(out.keys), Set(want.keys), "no key lost and none added (always_on and input_gain_deferred stay absent)")
        for (key, value) in want { XCTAssertEqual("\(out[key]!)", "\(value)", key) }
        XCTAssertEqual(out["input_volume"] as? Double, 0.7096774193548387, "bit for bit")
    }

    func testGainDeferredPresentRoundTrips() throws {
        var object = try Self.object(try Self.fixture("orb2-shaped-config.json"))
        object["input_gain_deferred"] = "device deferred"
        let data = try JSONSerialization.data(withJSONObject: object)
        let config = try JSONDecoder().decode(RoomConfig.self, from: data)
        XCTAssertEqual(config.inputGainDeferred, "device deferred")
        let out = try Self.encoded(config)
        XCTAssertEqual(Set(out.keys), Set(object.keys))
        XCTAssertEqual(out["input_gain_deferred"] as? String, "device deferred")
        XCTAssertEqual(try JSONDecoder().decode(RoomConfig.self, from: JSONEncoder().encode(config)), config)
    }

    func testMissingKeysKeepTodaysDefaultAndAreNotWritten() throws {
        var object = try Self.object(try Self.fixture("orb2-shaped-config.json"))
        object["input_volume"] = nil
        let config = try JSONDecoder().decode(RoomConfig.self, from: try JSONSerialization.data(withJSONObject: object))
        XCTAssertNil(config.inputVolume)
        XCTAssertNil(config.inputGainDeferred)
        XCTAssertEqual(Set(try Self.encoded(config).keys), Set(object.keys))
    }

    func testMalformedGainKeysAreNeverSet() throws {
        var object = try Self.object(try Self.fixture("orb2-shaped-config.json"))
        object["input_volume"] = "loud"
        object["input_gain_deferred"] = 7
        let config = try JSONDecoder().decode(RoomConfig.self, from: try JSONSerialization.data(withJSONObject: object))
        XCTAssertNil(config.inputVolume)
        XCTAssertNil(config.inputGainDeferred)
        let infinite = Data(#"{"origin":"https://bench.example.test","room_slug":"r","device_uid":"usb:0000:0001","ffmpeg_path":"/usr/bin/ffmpeg","input_volume":1e999}"#.utf8)
        XCTAssertNil(try? JSONDecoder().decode(RoomConfig.self, from: infinite).inputVolume)
    }

    func testD1FlagStillRidesBesideTheNewKeys() throws {
        var config = try JSONDecoder().decode(RoomConfig.self, from: try Self.fixture("orb2-shaped-config.json"))
        config.alwaysOn = true
        let out = try Self.encoded(config)
        XCTAssertEqual(out["always_on"] as? Bool, true)
        XCTAssertEqual(out["input_volume"] as? Double, 0.7096774193548387)
        let again = RoomConfig(origin: config.origin, roomSlug: "r", deviceUID: "usb:0000:0001", inputVolume: 0.5, alwaysOn: true)
        XCTAssertTrue(again.alwaysOn)
        XCTAssertEqual(again.inputVolume, 0.5)
    }

    // MARK: capture-device.json

    func testCaptureDeviceReportCarriesDeviceName() throws {
        let report = try JSONDecoder().decode(CaptureDeviceReport.self, from: try Self.fixture("orb2-shaped-capture-device.json"))
        XCTAssertEqual(report.deviceName, "Placeholder USB Microphone")
        XCTAssertEqual(report.outcome, "started")
        XCTAssertEqual(RoomEngine.missingDeviceName(capture: report, configuredUID: "usb:0000:0001"), "Placeholder USB Microphone")
        XCTAssertNil(RoomEngine.missingDeviceName(capture: nil, configuredUID: "usb:0000:0001"))
        var object = try Self.object(try Self.fixture("orb2-shaped-capture-device.json"))
        object["device_name"] = nil
        XCTAssertNil(try JSONDecoder().decode(CaptureDeviceReport.self, from: JSONSerialization.data(withJSONObject: object)).deviceName)
    }

    // MARK: release.json

    func testReleaseInfoParsesTheManifest() throws {
        let release = try XCTUnwrap(ReleaseIdentity.parse(try Self.fixture("release.json")))
        XCTAssertEqual(release.version, "0.1.23.0")
        XCTAssertEqual(release.buildSHA, "0123456789abcdef0123456789abcdef01234567")
        XCTAssertEqual(release.binaries.keys.sorted(), ["room-bench", "room-recorder"])
        XCTAssertEqual(release.binaries["room-bench"]?.sha256, String(repeating: "a", count: 64))
        XCTAssertEqual(release.binaries["room-recorder"]?.buildID, "ffeeddccbbaa99887766554433221100ffeeddcc")
        XCTAssertTrue(release.isStamped)
    }

    func testReleaseInfoRefusesWhatIsNotAManifest() throws {
        for bad in ["", "[]", #"{"version":"1"}"#, #"{"version":"","build_sha":"x"}"#,
                    #"{"version":"1","build_sha":"x","binaries":[]}"#,
                    #"{"version":"1","build_sha":"x","binaries":{"a":{"sha256":"abc"}}}"#,
                    #"{"version":"1","build_sha":"x","binaries":{"a":{"sha256":"\#(String(repeating: "A", count: 64))"}}}"#,
                    #"{"version":"1","build_sha":"x","binaries":{"a":{"sha256":"\#(String(repeating: "a", count: 64))","build_id":"zz"}}}"#] {
            XCTAssertNil(ReleaseIdentity.parse(Data(bad.utf8)), bad)
        }
        let minimal = try XCTUnwrap(ReleaseIdentity.parse(Data(#"{"version":"1","build_sha":"x"}"#.utf8)))
        XCTAssertTrue(minimal.binaries.isEmpty)
        XCTAssertEqual(ReleaseIdentity.besideExecutable("/nonexistent/dir/room-bench"), .unknown)
        XCTAssertFalse(ReleaseIdentity.unknown.isStamped)
    }

    func testReleaseLoadsBesideTheExecutable() throws {
        let dir = temporaryRoot()
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        try Self.fixture("release.json").write(to: dir.appendingPathComponent("release.json"))
        XCTAssertEqual(ReleaseIdentity.besideExecutable(dir.appendingPathComponent("room-bench").path).version, "0.1.23.0")
    }

    // MARK: enrol with the microphone not up yet

    func testPreflightAllowAbsentDevice() throws {
        let store = RoomStore(root: temporaryRoot())
        XCTAssertThrowsError(try RoomEnrolment.preflight(store: store, requestedDeviceUID: "usb:0000:0001", devices: [], ffmpegIsExecutable: true)) {
            XCTAssertEqual($0 as? RoomEnrolmentError, .deviceNotPresent("usb:0000:0001"))
        }
        let uid = try RoomEnrolment.preflight(store: store, requestedDeviceUID: "usb:0000:0001", devices: [], ffmpegIsExecutable: true,
                                              allowAbsentDevice: true)
        XCTAssertEqual(uid.description, "usb:0000:0001")
        XCTAssertThrowsError(try RoomEnrolment.preflight(store: store, requestedDeviceUID: nil, devices: [], ffmpegIsExecutable: true, allowAbsentDevice: true))
        XCTAssertThrowsError(try RoomEnrolment.preflight(store: store, requestedDeviceUID: "usb:0000:0001", devices: [], ffmpegIsExecutable: false, allowAbsentDevice: true))
    }
}

extension EngineTests {
    func testSetAudioInputRecordsTheGainInConfig() async throws {
        let r = try rig()
        echoAcks(r.transport)
        await r.engine.handle(BenchCommand(id: "g1", kind: .setAudioInput, args: .object(["input_volume": .number(0.5)])))
        XCTAssertEqual(acks(r.transport).last?.1["ok"] as? Bool, true)
        let saved = try XCTUnwrap(r.store.loadConfig())
        XCTAssertEqual(saved.inputVolume, 0.5, "the value the desk set survives in config.json")
        XCTAssertEqual(saved.deviceUID, "usb:0d8c:0134")
        await r.engine.handle(BenchCommand(id: "g2", kind: .setAudioInput, args: .object([:])))
        let before = try Data(contentsOf: r.store.configURL)
        r.volume.values[tm20.uid] = InputVolumeReading(value: nil, settable: false)
        await r.engine.handle(BenchCommand(id: "g3", kind: .setAudioInput, args: .object(["input_volume": .number(0.9)])))
        XCTAssertEqual(try Data(contentsOf: r.store.configURL), before, "a refused gain leaves config.json as it was")
    }

    func testCaptureLossAndNeverObservedAreEachLoggedOnce() async throws {
        let r = try rig(devices: [])
        let url = r.store.root.appendingPathComponent("capture-device.json")
        await r.engine.journalNeverObserved(capture: nil, devices: [])
        await r.engine.journalNeverObserved(capture: nil, devices: [])
        XCTAssertEqual(r.lines.all.filter { $0.contains("has reported nothing") }.count, 1)
        await r.engine.journalNeverObserved(capture: nil, devices: [tm20])
        await r.engine.journalNeverObserved(capture: nil, devices: [])
        XCTAssertEqual(r.lines.all.filter { $0.contains("has reported nothing") }.count, 2, "re-armed once the microphone was seen")

        let lost = CaptureDeviceReport(deviceUID: "usb:1234:5678", requestedUID: "usb:0d8c:0134", outcome: "refused_absent", alsaName: "hw",
                                       deviceName: "Spare", reason: "absent", atWallNS: 5, pid: 1)
        try r.store.write(lost, to: url)
        let read = await r.engine.captureReport()
        let report = try XCTUnwrap(read)
        await r.engine.journalCaptureLoss(report)
        await r.engine.journalCaptureLoss(report)
        XCTAssertEqual(r.lines.all.filter { $0.contains("capture is recording") }.count, 1)
        var later = report
        later.atWallNS = 6
        await r.engine.journalCaptureLoss(later)
        XCTAssertEqual(r.lines.all.filter { $0.contains("capture is recording") }.count, 2, "a new report is a new line")
        var fine = report
        fine.deviceUID = "usb:0d8c:0134"
        await r.engine.journalCaptureLoss(fine)
        await r.engine.journalCaptureLoss(report)
        XCTAssertEqual(r.lines.all.filter { $0.contains("capture is recording") }.count, 3, "after the loss cleared, the same loss is news again")
    }

    func testReportDiagNamesTheBuildAndTheCapture() async throws {
        let r = try rig()
        echoAcks(r.transport)
        await r.engine.handle(BenchCommand(id: "d1", kind: .reportDiag, args: .null))
        let ack = try XCTUnwrap(acks(r.transport).last?.1)
        let diag = try XCTUnwrap((ack["diag"] ?? (ack["verb"] as? [String: Any])?["diag"]) as? [String: Any])
        XCTAssertEqual(diag["release_version"] as? String, "unknown")
        XCTAssertTrue(diag.keys.contains("capture"))
        XCTAssertTrue(diag.keys.contains("build_sha"))
    }
}
