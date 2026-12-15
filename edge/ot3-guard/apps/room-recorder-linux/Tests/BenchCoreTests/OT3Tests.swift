// OT3 D1 (port-path identity), D2 (tape.lock) and D3 (clock state). No sound card, no network, no real clock source.
import CaptureCore
import Foundation
import RecorderCore
import TapeCore
import XCTest
@testable import BenchCore

private func card(_ n: Int, _ usbID: String, port: String?, alsa: String) -> RawCaptureCard {
    RawCaptureCard(card: n, usbID: usbID, port: port, name: "TONOR TM20 Audio Device", alsaName: alsa)
}

/// The ORB3 layout: card0 on usb port 3-6, card1 on 3-4, both TONOR TM20 (0d8c:0134), plus a non-USB card 2.
private let orb3Cards = [card(0, "0d8c:0134", port: "3-6", alsa: "hw:CARD=Device_1,DEV=0"),
                         card(1, "0d8c:0134", port: "3-4", alsa: "hw:CARD=Device,DEV=0")]

final class PortIdentityTests: XCTestCase {
    func testPortPathFromSysfs() {
        // The two links read on ORB3 (read-only): the interface is the last component, its parent is the USB device.
        XCTAssertEqual(USBPortPath.fromResolvedDevicePath("/sys/devices/pci0000:00/0000:00:14.0/usb3/3-6/3-6:1.0"), "3-6")
        XCTAssertEqual(USBPortPath.fromResolvedDevicePath("/sys/devices/pci0000:00/0000:00:14.0/usb3/3-4/3-4:1.0"), "3-4")
        XCTAssertEqual(USBPortPath.fromResolvedDevicePath("/sys/devices/platform/scb/fd500000.pcie/usb1/1-1/1-1.3/1-1.3:1.0"), "1-1.3")
        XCTAssertNil(USBPortPath.fromResolvedDevicePath("/sys/devices/pci0000:00/0000:00:1f.3"), "a non-USB card has no port")
        XCTAssertNil(USBPortPath.fromResolvedDevicePath("/sys/devices/pci0000:00/0000:00:14.0/usb3/3-4/3-6:1.0"), "interface of another device")
        XCTAssertNil(USBPortPath.fromResolvedDevicePath(""))
        XCTAssertNil(USBPortPath.fromResolvedDevicePath("3-4:1.0"))
    }

    func testBothPortGrammarsAgree() {
        let good = ["3-4", "1-1.3", "1-1.4.2", "10-12", "3-6"]
        let bad = ["", "3", "3-", "-4", "3-4.", "3-4:1.0", "usb3", "3-4 ", "a-b", "3--4", "3-4.x", "3_4", "00000-1",
                   String(repeating: "1", count: 33)]
        for p in good {
            XCTAssertTrue(USBPortPath.isValid(p), p)
            XCTAssertNotNil(USBDeviceUID("usb:0d8c:0134@\(p)"), p)
            XCTAssertNotNil(PinnedUSBIdentity("usb:0d8c:0134@\(p)"), p)
        }
        for p in bad {
            XCTAssertFalse(USBPortPath.isValid(p), p)
            XCTAssertNil(USBDeviceUID("usb:0d8c:0134@\(p)"), p)
            XCTAssertNil(PinnedUSBIdentity("usb:0d8c:0134@\(p)"), p)
        }
    }

    func testUIDParseFormatRoundTrip() {
        for raw in ["usb:0d8c:0134", "usb:0d8c:0134@3-4", "usb:0d8c:0134@1-1.3"] {
            XCTAssertEqual(USBDeviceUID(raw)?.description, raw, raw)
            XCTAssertEqual(PinnedUSBIdentity(raw)?.description, raw, raw)
            XCTAssertEqual(USBDeviceUID(USBDeviceUID(raw)!.description), USBDeviceUID(raw))
            XCTAssertEqual(PinnedUSBIdentity(PinnedUSBIdentity(raw)!.description), PinnedUSBIdentity(raw))
        }
        XCTAssertEqual(USBDeviceUID("usb:0D8C:0134@3-4")?.description, "usb:0d8c:0134@3-4")
        XCTAssertEqual(PinnedUSBIdentity("usb:0D8C:0134@3-4")?.description, "usb:0d8c:0134@3-4")
        XCTAssertEqual(USBDeviceUID("usb:0d8c:0134@3-4")?.port, "3-4")
        XCTAssertNil(USBDeviceUID("usb:0d8c:0134")?.port)
        XCTAssertNotEqual(USBDeviceUID("usb:0d8c:0134@3-4"), USBDeviceUID("usb:0d8c:0134@3-6"))
        XCTAssertNotEqual(USBDeviceUID("usb:0d8c:0134@3-4"), USBDeviceUID("usb:0d8c:0134"))
        XCTAssertEqual(USBDeviceUID("usb:0d8c:0134@3-4")?.withoutPort, USBDeviceUID("usb:0d8c:0134"))
        for bad in ["usb:0d8c:0134@", "usb:0d8c:0134@@3-4", "usb:0d8c:0134@3-4@3-6", "usb:0d8c@3-4", "@3-4", "usb:0d8c:0134:3-4"] {
            XCTAssertNil(USBDeviceUID(bad), bad)
            XCTAssertNil(PinnedUSBIdentity(bad), bad)
        }
        XCTAssertEqual(USBDeviceUID(procUSBID: "0d8c:0134\n", port: "3-6")?.description, "usb:0d8c:0134@3-6")
        XCTAssertEqual(PinnedUSBIdentity("usb:0d8c:0134@3-4")?.procUSBID, "0d8c:0134")
    }

    // MARK: capture side

    private let twoTonors = [ListedCapture(stableName: "hw:CARD=Device_1,DEV=0", card: 0, device: 0, usbID: "0d8c:0134", port: "3-6"),
                             ListedCapture(stableName: "hw:CARD=Device,DEV=0", card: 1, device: 0, usbID: "0d8c:0134", port: "3-4"),
                             ListedCapture(stableName: "hw:CARD=PCH,DEV=0", card: 2, device: 0, usbID: nil, port: nil)]

    func testResolvePicksTheCardOnThePort() {
        // Two identical usb ids. The lower card (0) is on 3-6; asking for 3-4 must give card 1, not card 0.
        XCTAssertEqual(DeviceIdentityResolution.resolve(PinnedUSBIdentity("usb:0d8c:0134@3-4")!, in: twoTonors)?.card, 1)
        XCTAssertEqual(DeviceIdentityResolution.resolve(PinnedUSBIdentity("usb:0d8c:0134@3-6")!, in: twoTonors)?.card, 0)
        XCTAssertEqual(DeviceIdentityResolution.resolve(PinnedUSBIdentity("usb:0d8c:0134@3-4")!, in: twoTonors.reversed())?.card, 1, "order of the list is irrelevant")
    }

    func testPortMismatchIsAbsentNeverAnotherPort() {
        XCTAssertNil(DeviceIdentityResolution.resolve(PinnedUSBIdentity("usb:0d8c:0134@3-5")!, in: twoTonors))
        XCTAssertNil(DeviceIdentityResolution.resolve(PinnedUSBIdentity("usb:0d8c:0134@3-4")!, in: [twoTonors[0]]), "only 3-6 attached")
        let noPortKnown = [ListedCapture(stableName: "hw:CARD=Device,DEV=0", card: 1, device: 0, usbID: "0d8c:0134")]
        XCTAssertNil(DeviceIdentityResolution.resolve(PinnedUSBIdentity("usb:0d8c:0134@3-4")!, in: noPortKnown), "unreadable port is not a match")
        XCTAssertNil(DeviceIdentityResolution.resolve(PinnedUSBIdentity("usb:1234:5678@3-4")!, in: twoTonors), "usbid must match too")
    }

    func testNoPortUIDResolvesExactlyAsBefore() {
        XCTAssertEqual(DeviceIdentityResolution.resolve(PinnedUSBIdentity("usb:0d8c:0134")!, in: twoTonors)?.card, 0, "lowest card")
        XCTAssertEqual(DeviceIdentityResolution.resolve(PinnedUSBIdentity("usb:0d8c:0134")!, in: twoTonors.reversed())?.card, 0)
        let legacy = [ListedCapture(stableName: "hw:CARD=Device,DEV=0", card: 1, device: 0, usbID: "0d8c:0134"),
                      ListedCapture(stableName: "hw:CARD=Spare2,DEV=0", card: 3, device: 0, usbID: "1234:5678"),
                      ListedCapture(stableName: "hw:CARD=Spare,DEV=0", card: 2, device: 0, usbID: "1234:5678")]
        XCTAssertEqual(DeviceIdentityResolution.resolve(PinnedUSBIdentity("usb:1234:5678")!, in: legacy)?.card, 2)
    }

    func testRepinBetweenPortsAndToAbsentPort() {
        let on34 = PinnedUSBIdentity("usb:0d8c:0134@3-4")!
        XCTAssertEqual(RepinDecision.decide(current: on34, configured: "usb:0d8c:0134@3-4", listed: twoTonors), .ignore(reason: "unchanged"))
        XCTAssertEqual(RepinDecision.decide(current: on34, configured: "usb:0d8c:0134@3-6", listed: twoTonors),
                       .switchTo(PinnedUSBIdentity("usb:0d8c:0134@3-6")!, twoTonors[0]))
        XCTAssertEqual(RepinDecision.decide(current: on34, configured: "usb:0d8c:0134@3-9", listed: twoTonors),
                       .refuseAbsent(requested: PinnedUSBIdentity("usb:0d8c:0134@3-9")!))
    }

    func testStartIdentityKeepsThePort() {
        XCTAssertEqual(StartIdentity.choose(configExists: true, configRaw: "usb:0d8c:0134@3-4", defaultRaw: "usb:0d8c:0134")?.identity.port, "3-4")
        XCTAssertEqual(StartIdentity.choose(configExists: false, configRaw: nil, defaultRaw: "usb:0d8c:0134@3-6")?.identity.description, "usb:0d8c:0134@3-6")
    }

    func testRepinExecArgumentsCarryThePort() {
        let previous = PinnedUSBIdentity("usb:0d8c:0134@3-4")!
        XCTAssertEqual(RepinStartup.execArguments(["record", "--tape", "t"], previous: previous),
                       ["record", "--tape", "t", "--repin-from", "usb:0d8c:0134@3-4"])
    }

    // MARK: bench side

    func testBenchKeepsTwoEntriesForTwoPortsEachWithItsPortUID() {
        let devices = CaptureDeviceListing.build(orb3Cards)
        XCTAssertEqual(devices.map(\.uid.description), ["usb:0d8c:0134@3-6", "usb:0d8c:0134@3-4"])
        XCTAssertEqual(devices.map(\.card), [0, 1])
        XCTAssertEqual(devices.map(\.alsaName), ["hw:CARD=Device_1,DEV=0", "hw:CARD=Device,DEV=0"])
    }

    func testBenchStillDedupesTheSamePortAndKeepsALoneMicBare() {
        // One USB device exposing two capture PCMs on the same port is one device.
        let twoPCMs = [card(1, "0d8c:0134", port: "3-4", alsa: "hw:CARD=Device,DEV=0"), card(1, "0d8c:0134", port: "3-4", alsa: "hw:CARD=Device,DEV=1")]
        XCTAssertEqual(CaptureDeviceListing.build(twoPCMs).map(\.uid.description), ["usb:0d8c:0134"], "a lone mic is listed exactly as before")
        XCTAssertEqual(CaptureDeviceListing.build(twoPCMs).first?.port, "3-4", "its port is still known")
        XCTAssertEqual(CaptureDeviceListing.build(twoPCMs).first?.pinnableUID.description, "usb:0d8c:0134@3-4")
        // No port readable at all (old kernel, odd sysfs): the old rule, dedupe by vid:pid.
        let noPorts = [card(0, "0d8c:0134", port: nil, alsa: "a"), card(1, "0d8c:0134", port: nil, alsa: "b")]
        XCTAssertEqual(CaptureDeviceListing.build(noPorts).map(\.card), [0])
        // Different devices never merge.
        let mixed = [card(0, "0d8c:0134", port: "3-6", alsa: "a"), card(1, "1234:5678", port: "3-4", alsa: "b")]
        XCTAssertEqual(CaptureDeviceListing.build(mixed).map(\.uid.description), ["usb:0d8c:0134", "usb:1234:5678"])
    }

    func testResolveForTheBench() {
        let devices = CaptureDeviceListing.build(orb3Cards)
        XCTAssertEqual(DeviceResolution.resolve("usb:0d8c:0134@3-4", in: devices)?.card, 1)
        XCTAssertEqual(DeviceResolution.resolve("usb:0d8c:0134@3-6", in: devices)?.card, 0)
        XCTAssertNil(DeviceResolution.resolve("usb:0d8c:0134@3-5", in: devices))
        XCTAssertEqual(DeviceResolution.resolve("usb:0d8c:0134", in: devices)?.card, 0, "bare uid: the first, as before")
        // A lone mic is listed bare, but a pin to its own port still finds it, and a pin to another port does not.
        let lone = CaptureDeviceListing.build([orb3Cards[1]])
        XCTAssertEqual(lone.map(\.uid.description), ["usb:0d8c:0134"])
        XCTAssertEqual(DeviceResolution.resolve("usb:0d8c:0134@3-4", in: lone)?.card, 1)
        XCTAssertNil(DeviceResolution.resolve("usb:0d8c:0134@3-6", in: lone))
    }

    /// ALSAVolumeControl opens `hw:<card>` of whatever DeviceResolution.resolve returns for the uid (room-bench/ALSAVolume.swift).
    func testVolumeTargetsTheRightCard() {
        let devices = CaptureDeviceListing.build(orb3Cards)
        for (uid, expected) in [("usb:0d8c:0134@3-4", 1), ("usb:0d8c:0134@3-6", 0), ("usb:0d8c:0134", 0)] {
            XCTAssertEqual(DeviceResolution.resolve(uid, in: devices)?.card, expected, uid)
        }
        // And the uid a device is LISTED with resolves back to that same device.
        for device in devices { XCTAssertEqual(DeviceResolution.resolve(device.uid.description, in: devices), device) }
    }

    func testIsConfigured() {
        let devices = CaptureDeviceListing.build(orb3Cards)
        XCTAssertEqual(devices.map { DeviceResolution.isConfigured($0, configuredUID: "usb:0d8c:0134@3-4", in: devices) }, [false, true])
        XCTAssertEqual(devices.map { DeviceResolution.isConfigured($0, configuredUID: "usb:0d8c:0134", in: devices) }, [true, false], "bare: the lowest card")
        XCTAssertEqual(devices.map { DeviceResolution.isConfigured($0, configuredUID: "garbage", in: devices) }, [false, false])
    }

    func testEnrolmentPinsAPortAndRefusesAbsentOne() throws {
        let store = RoomStore(root: temporaryRoot())
        let devices = CaptureDeviceListing.build(orb3Cards)
        let ok = try RoomEnrolment.preflight(store: store, requestedDeviceUID: "usb:0d8c:0134@3-4", devices: devices, ffmpegIsExecutable: true)
        XCTAssertEqual(ok.description, "usb:0d8c:0134@3-4")
        XCTAssertThrowsError(try RoomEnrolment.preflight(store: store, requestedDeviceUID: "usb:0d8c:0134@3-5", devices: devices, ffmpegIsExecutable: true))
    }

    // MARK: engine
}

// OT3 D1 through the engine: it shares EngineTests' rig.
extension EngineTests {
    /// set_audio_input names the second mic by port: the config and the ack carry the port uid, and the volume is set on THAT
    /// device (the fake mixer is keyed by uid, as the real one resolves the uid to a card).
    func testEngineSetAudioInputByPortTargetsThatMic() async throws {
        let devices = CaptureDeviceListing.build(orb3Cards)
        let r = try rig(devices: devices, switchAnswer: .switched)
        let ceiling = try XCTUnwrap(USBDeviceUID("usb:0d8c:0134@3-6")), floor = try XCTUnwrap(USBDeviceUID("usb:0d8c:0134@3-4"))
        r.volume.values[ceiling] = InputVolumeReading(value: 0.1, settable: true)
        r.volume.values[floor] = InputVolumeReading(value: 0.2, settable: true)
        echoAcks(r.transport)
        await r.engine.handle(BenchCommand(id: "p1", kind: .setAudioInput,
                                           args: .object(["device_uid": .string("usb:0d8c:0134@3-4"), "input_volume": .number(0.5)])))
        let ack = try XCTUnwrap(acks(r.transport).last?.1)
        XCTAssertEqual(ack["ok"] as? Bool, true)
        XCTAssertEqual(ack["applied_device_uid"] as? String, "usb:0d8c:0134@3-4")
        XCTAssertEqual(try r.store.loadConfig()?.deviceUID, "usb:0d8c:0134@3-4")
        XCTAssertEqual(r.volume.sets.map { $0.0 }, [floor], "only the 3-4 mic's gain moved")
        XCTAssertEqual(r.volume.values[ceiling]?.value, 0.1)
    }

    func testEngineRefusesAPortThatIsNotAttached() async throws {
        let r = try rig(devices: CaptureDeviceListing.build(orb3Cards), switchAnswer: .switched)
        echoAcks(r.transport)
        await r.engine.handle(BenchCommand(id: "p2", kind: .setAudioInput, args: .object(["device_uid": .string("usb:0d8c:0134@3-5")])))
        XCTAssertEqual(acks(r.transport).last?.1["error"] as? String, "device_not_present")
        XCTAssertEqual(try r.store.loadConfig()?.deviceUID, "usb:0d8c:0134", "unchanged")
    }

    /// A lone mic on a host that pins a bare uid: nothing about the request, the config or the ack changes.
    func testEngineBareUIDBehavesAsBefore() async throws {
        let r = try rig(switchAnswer: .switched)
        echoAcks(r.transport)
        await r.engine.handle(BenchCommand(id: "p3", kind: .setAudioInput, args: .object(["device_uid": .string("usb:1234:5678")])))
        XCTAssertEqual(acks(r.transport).last?.1["applied_device_uid"] as? String, "usb:1234:5678")
        XCTAssertEqual(try r.store.loadConfig()?.deviceUID, "usb:1234:5678")
    }
}

final class TapeLockTests: XCTestCase {
    func testSecondLockOnTheSameTapeDirIsRefused() throws {
        let dir = temporaryRoot().appendingPathComponent("tape")
        let first = try TapeLock.acquire(directory: dir)
        XCTAssertTrue(FileManager.default.fileExists(atPath: dir.appendingPathComponent("tape.lock").path))
        do {
            _ = try TapeLock.acquire(directory: dir)
            XCTFail("a second recorder took the same tape")
        } catch let error as TapeLockError {
            XCTAssertEqual(error.kind, .held(holderPID: getpid()))
            XCTAssertTrue(error.message.contains("TAPE LOCKED"))
        }
        // A different tape dir is independent.
        let other = try TapeLock.acquire(directory: temporaryRoot().appendingPathComponent("tape"))
        other.release()
        // The lock is released with its holder, and can then be taken again.
        first.release()
        let again = try TapeLock.acquire(directory: dir)
        again.release()
    }

    func testReleaseOnDeinit() throws {
        let dir = temporaryRoot().appendingPathComponent("tape")
        do { _ = try TapeLock.acquire(directory: dir) }
        _ = try TapeLock.acquire(directory: dir).release()
    }

    func testLockDoesNotDisturbTheTape() throws {
        let dir = temporaryRoot().appendingPathComponent("tape")
        let lock = try TapeLock.acquire(directory: dir)
        // A new tape in a directory that already holds only tape.lock starts a new tape (tape.lock is not a tape file).
        let writer = try TapeWriter(directory: dir, device: "hw:CARD=Test,DEV=0", inputSampleRate: 48_000, monoNow: { 1 }, wallNow: { 2 })
        _ = writer
        lock.release()
    }

    func testExitCodeFromAnotherProcess() throws {
        // A real second process: flock(1) from util-linux, when present, holds the file's lock while we try.
        guard FileManager.default.isExecutableFile(atPath: "/usr/bin/flock") else { throw XCTSkip("no /usr/bin/flock") }
        let dir = temporaryRoot().appendingPathComponent("tape")
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let holder = Process()
        holder.executableURL = URL(fileURLWithPath: "/usr/bin/flock")
        holder.arguments = ["-x", dir.appendingPathComponent("tape.lock").path, "-c", "sleep 5"]
        try holder.run()
        defer { holder.terminate() }
        usleep(500_000)
        do {
            _ = try TapeLock.acquire(directory: dir)
            XCTFail("took a lock another process held")
        } catch let error as TapeLockError {
            guard case .held = error.kind else { return XCTFail("\(error)") }
        }
    }
}

final class ClockStateTests: XCTestCase {
    func testParseTimedatectl() {
        XCTAssertEqual(ClockSync.parseTimedatectl("NTPSynchronized=yes\n"), true)
        XCTAssertEqual(ClockSync.parseTimedatectl("NTPSynchronized=no\n"), false)
        XCTAssertNil(ClockSync.parseTimedatectl(""))
        XCTAssertNil(ClockSync.parseTimedatectl("NTPSynchronized=maybe"))
        XCTAssertNil(ClockSync.parseTimedatectl("Timezone=Asia/Kolkata"))
    }

    func testDecide() {
        let at = "2026-11-04T12:00:00Z"
        XCTAssertEqual(ClockSync.decide(flagFilePresent: true, timedatectlOutput: nil, checkedAt: at), ClockSyncReading(synced: true, checkedAt: at, via: "timesyncd"))
        XCTAssertEqual(ClockSync.decide(flagFilePresent: false, timedatectlOutput: "NTPSynchronized=yes", checkedAt: at).synced, true)
        XCTAssertEqual(ClockSync.decide(flagFilePresent: false, timedatectlOutput: "NTPSynchronized=no", checkedAt: at), ClockSyncReading(synced: false, checkedAt: at, via: "timedatectl"))
        XCTAssertEqual(ClockSync.decide(flagFilePresent: false, timedatectlOutput: nil, checkedAt: at), ClockSyncReading(synced: false, checkedAt: at, via: "unknown"))
        XCTAssertEqual(ClockSync.iso8601(Date(timeIntervalSince1970: 0)), "1970-01-01T00:00:00Z")
    }

    func testClockSyncedIsWrittenIntoCaptureDeviceJSONAndSurvivesADecision() throws {
        let root = temporaryRoot()
        let config = root.appendingPathComponent("config.json").path
        let status = CaptureDeviceStatus(deviceUID: "usb:0d8c:0134@3-4", requestedUID: "usb:0d8c:0134@3-4", outcome: .started,
                                         alsaName: "hw:CARD=Device,DEV=0", reason: nil, atWallNS: 100, pid: 1)
        // No status yet: recording the clock is a no-op, never a crash, never a file.
        try DeviceConfigFile.recordClock(ClockSyncReading(synced: true, checkedAt: "x", via: "y"), besideConfig: config)
        XCTAssertNil(DeviceConfigFile.readStatus(besideConfig: config))
        try DeviceConfigFile.writeStatus(status, besideConfig: config)
        var raw = try JSONSerialization.jsonObject(with: Data(contentsOf: URL(fileURLWithPath: DeviceConfigFile.statusPath(besideConfig: config)))) as! [String: Any]
        XCTAssertNil(raw["clock_synced"], "absent until the first check")
        try DeviceConfigFile.recordClock(ClockSyncReading(synced: true, checkedAt: "2026-11-04T12:00:00Z", via: "timedatectl"), besideConfig: config)
        raw = try JSONSerialization.jsonObject(with: Data(contentsOf: URL(fileURLWithPath: DeviceConfigFile.statusPath(besideConfig: config)))) as! [String: Any]
        XCTAssertEqual(raw["clock_synced"] as? Bool, true)
        XCTAssertEqual(raw["checked_at"] as? String, "2026-11-04T12:00:00Z")
        XCTAssertEqual(raw["device_uid"] as? String, "usb:0d8c:0134@3-4", "the decision fields are untouched")
        // A later decision (a re-pin refusal) replaces the decision but keeps the last clock reading.
        var refusal = status
        refusal.outcome = .refusedAbsent
        try DeviceConfigFile.writeStatus(refusal, besideConfig: config)
        let after = try XCTUnwrap(DeviceConfigFile.readStatus(besideConfig: config))
        XCTAssertEqual(after.outcome, .refusedAbsent)
        XCTAssertEqual(after.clockSynced, true)
        XCTAssertEqual(after.clockCheckedAt, "2026-11-04T12:00:00Z")
        // The bench's reader still decodes the file (it ignores keys it does not know).
        XCTAssertNoThrow(try JSONDecoder().decode(CaptureDeviceReport.self, from: Data(contentsOf: URL(fileURLWithPath: DeviceConfigFile.statusPath(besideConfig: config)))))
    }
}

final class EnrolTapeDirTests: XCTestCase {
    func testValidateTapeDir() throws {
        XCTAssertEqual(try RoomEnrolment.validateTapeDir("/var/lib/room-recorder-a/tape"), "/var/lib/room-recorder-a/tape")
        XCTAssertEqual(try RoomEnrolment.validateTapeDir("/var/lib//room-recorder-a/tape/"), "/var/lib/room-recorder-a/tape")
        for bad in ["", "tape", "relative/tape", "/", "/a/../b", "/a/./b", "/a\nb", "/a\u{0}b"] {
            XCTAssertThrowsError(try RoomEnrolment.validateTapeDir(bad), bad)
        }
    }

    func testPersistWritesTapeDirAndAReenrolKeepsIt() throws {
        let store = RoomStore(root: temporaryRoot())
        let origin = URL(string: "https://www.evenscribe.app")!
        let enrolled = try JSONDecoder().decode(RoomEnrolmentResponse.self, from: Data(
            #"{"install_id":"inst_1","room_slug":"ot3-ceiling","room_name":"OT3 ceiling","session":{"token":"T","expires_at":"2027-01-01T00:00:00Z"}}"#.utf8))
        let uid = USBDeviceUID("usb:0d8c:0134@3-4")!
        let config = try RoomEnrolment.persist(enrolled, origin: origin, deviceUID: uid, store: store, tapeDir: "/var/lib/room-recorder-ceiling/tape")
        XCTAssertEqual(config.tapeDir, "/var/lib/room-recorder-ceiling/tape")
        XCTAssertEqual(config.deviceUID, "usb:0d8c:0134@3-4")
        XCTAssertEqual(try store.loadConfig()?.tapeDir, "/var/lib/room-recorder-ceiling/tape")
        let dev = CaptureDeviceListing.build(orb3Cards)
        XCTAssertThrowsError(try RoomEnrolment.preflight(store: store, requestedDeviceUID: nil, devices: dev, ffmpegIsExecutable: true,
                                                         requestedTapeDir: "/var/lib/room-recorder-floor/tape"))
        XCTAssertNoThrow(try RoomEnrolment.preflight(store: store, requestedDeviceUID: nil, devices: dev, ffmpegIsExecutable: true,
                                                     requestedTapeDir: "/var/lib/room-recorder-ceiling/tape/"))
        // Without --tape-dir the default is unchanged.
        let other = RoomStore(root: temporaryRoot())
        XCTAssertEqual(try RoomEnrolment.persist(enrolled, origin: origin, deviceUID: USBDeviceUID("usb:0d8c:0134")!, store: other).tapeDir, Pinned.tapeDirectory)
    }
}
