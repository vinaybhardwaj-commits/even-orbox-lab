// OT3 fix lane 1 (refuter findings F1-F7): reopen by port, uid-form agreement, the clock sources, the stored gain, the lock
// across a re-exec, the timedatectl process group. No sound card, no network.
import CaptureCore
import Foundation
import RecorderCore
import TapeCore
import XCTest
@testable import BenchCore

private func card(_ n: Int, _ usbID: String, port: String?, alsa: String) -> RawCaptureCard {
    RawCaptureCard(card: n, usbID: usbID, port: port, name: "TONOR TM20 Audio Device", alsaName: alsa)
}
private let mic34 = card(1, "0d8c:0134", port: "3-4", alsa: "hw:CARD=Device,DEV=0")
private let mic36 = card(0, "0d8c:0134", port: "3-6", alsa: "hw:CARD=Device_1,DEV=0")

final class ReopenByPortTests: XCTestCase {
    private func listed(_ name: String, _ card: Int, _ port: String?) -> ListedCapture {
        ListedCapture(stableName: name, card: card, device: 0, usbID: "0d8c:0134", port: port)
    }

    /// The refuter's S1: a pin on 3-4 was hw:CARD=Device; after the outage the ids swapped (Device is now on 3-6).
    func testIdsSwappedAfterAnOutageStillFollowsThePort() {
        let pin = PinnedUSBIdentity("usb:0d8c:0134@3-4")!
        let swapped = [listed("hw:CARD=Device,DEV=0", 0, "3-6"), listed("hw:CARD=Device_1,DEV=0", 1, "3-4")]
        XCTAssertEqual(ReopenResolution.stableName(identity: pin, pinnedName: "hw:CARD=Device,DEV=0", listed: swapped), "hw:CARD=Device_1,DEV=0",
                       "the card on 3-4, under its new name; never the old name, which is the other mic now")
    }

    func testSameNamesStillResolveToThePortCard() {
        let pin = PinnedUSBIdentity("usb:0d8c:0134@3-4")!
        let same = [listed("hw:CARD=Device_1,DEV=0", 0, "3-6"), listed("hw:CARD=Device,DEV=0", 1, "3-4")]
        XCTAssertEqual(ReopenResolution.stableName(identity: pin, pinnedName: "hw:CARD=Device,DEV=0", listed: same), "hw:CARD=Device,DEV=0")
    }

    func testNothingOnThePortMeansAbsentEvenWhenTheOldNameIsListed() {
        let pin = PinnedUSBIdentity("usb:0d8c:0134@3-4")!
        let onlyOther = [listed("hw:CARD=Device,DEV=0", 0, "3-6")]  // the old name, but on another port
        XCTAssertNil(ReopenResolution.stableName(identity: pin, pinnedName: "hw:CARD=Device,DEV=0", listed: onlyOther))
        XCTAssertNil(ReopenResolution.stableName(identity: pin, pinnedName: "hw:CARD=Device,DEV=0", listed: []))
    }

    func testBarePinKeepsReopeningByName() {
        let bare = PinnedUSBIdentity("usb:0d8c:0134")!
        let any = [listed("hw:CARD=Device,DEV=0", 0, "3-6")]
        XCTAssertEqual(ReopenResolution.stableName(identity: bare, pinnedName: "hw:CARD=Device,DEV=0", listed: any), "hw:CARD=Device,DEV=0")
        XCTAssertNil(ReopenResolution.stableName(identity: bare, pinnedName: "hw:CARD=Other,DEV=0", listed: any))
        XCTAssertEqual(ReopenResolution.stableName(identity: nil, pinnedName: "hw:CARD=Device,DEV=0", listed: any), "hw:CARD=Device,DEV=0", "--device mode")
    }
}

extension EngineTests {
    /// F2(b): the @3-4 instance with the 3-6 mic unplugged still lists the remaining mic as @3-4 (it is the configured form).
    func testListingKeepsThePortFormWhenTheOtherMicIsUnplugged() async throws {
        let r = try rig(devices: CaptureDeviceListing.build([mic34]), deviceUID: "usb:0d8c:0134@3-4")
        let fields = await r.engine.installFields()
        XCTAssertEqual(fields.inputDevices?.map(\.uid), ["usb:0d8c:0134@3-4"])
        XCTAssertEqual(fields.inputDevices?.map(\.isDefault), [true])
    }

    /// ORB2 parity: a bare configured uid lists a lone mic bare, exactly as before.
    func testBareConfigListingIsUnchanged() async throws {
        let r = try rig(devices: CaptureDeviceListing.build([mic34]), deviceUID: "usb:0d8c:0134")
        let fields = await r.engine.installFields()
        XCTAssertEqual(fields.inputDevices?.map(\.uid), ["usb:0d8c:0134"])
        XCTAssertEqual(fields.inputDevices?.map(\.isDefault), [true])
    }

    /// F2(a), the verdict's unplugged-mic case: a desk echoing a bare uid cannot turn the @3-4 pin into a bare one.
    func testBareRequestKeepsThePortPinWhenTheOtherMicIsUnplugged() async throws {
        let r = try rig(devices: CaptureDeviceListing.build([mic34]), switchAnswer: .switched, deviceUID: "usb:0d8c:0134@3-4")
        echoAcks(r.transport)
        await r.engine.handle(BenchCommand(id: "k1", kind: .setAudioInput, args: .object(["device_uid": .string("usb:0d8c:0134")])))
        let ack = try XCTUnwrap(acks(r.transport).last?.1)
        XCTAssertEqual(ack["ok"] as? Bool, true)
        XCTAssertEqual(ack["applied_device_uid"] as? String, "usb:0d8c:0134@3-4")
        XCTAssertEqual(try r.store.loadConfig()?.deviceUID, "usb:0d8c:0134@3-4", "no write")
    }

    func testBareRequestKeepsThePortPinWhenBothMicsAreAttached() async throws {
        let r = try rig(devices: CaptureDeviceListing.build([mic36, mic34]), switchAnswer: .switched, deviceUID: "usb:0d8c:0134@3-4")
        echoAcks(r.transport)
        await r.engine.handle(BenchCommand(id: "k2", kind: .setAudioInput, args: .object(["device_uid": .string("usb:0d8c:0134")])))
        XCTAssertEqual(try r.store.loadConfig()?.deviceUID, "usb:0d8c:0134@3-4", "bare would have resolved to the lowest card, 3-6")
    }

    func testRequestCarryingAPortStillSwitches() async throws {
        let r = try rig(devices: CaptureDeviceListing.build([mic36, mic34]), switchAnswer: .switched, deviceUID: "usb:0d8c:0134@3-4")
        echoAcks(r.transport)
        await r.engine.handle(BenchCommand(id: "k3", kind: .setAudioInput, args: .object(["device_uid": .string("usb:0d8c:0134@3-6")])))
        XCTAssertEqual(acks(r.transport).last?.1["applied_device_uid"] as? String, "usb:0d8c:0134@3-6")
        XCTAssertEqual(try r.store.loadConfig()?.deviceUID, "usb:0d8c:0134@3-6")
    }

    /// F4: a stored volume goes back onto the card on the configured port at start; a bare uid does nothing (ORB2).
    func testStoredVolumeIsReappliedToThePortCardOnly() async throws {
        let devices = CaptureDeviceListing.build([mic36, mic34])
        let r = try rig(devices: devices, deviceUID: "usb:0d8c:0134@3-4", inputVolume: 0.5)
        let floor = try XCTUnwrap(USBDeviceUID("usb:0d8c:0134@3-4")), ceiling = try XCTUnwrap(USBDeviceUID("usb:0d8c:0134@3-6"))
        r.volume.values[floor] = InputVolumeReading(value: 0.1, settable: true)
        r.volume.values[ceiling] = InputVolumeReading(value: 0.9, settable: true)
        _ = await r.engine.run()
        XCTAssertEqual(r.volume.sets.map { $0.0 }, [floor])
        XCTAssertEqual(r.volume.sets.first?.1, 0.5)
        XCTAssertEqual(r.volume.values[ceiling]?.value, 0.9, "the other mic's gain was not touched")
    }

    func testStoredVolumeIsNotReappliedForABareUID() async throws {
        let r = try rig(devices: CaptureDeviceListing.build([mic34]), deviceUID: "usb:0d8c:0134", inputVolume: 0.5)
        r.volume.values[try XCTUnwrap(USBDeviceUID("usb:0d8c:0134"))] = InputVolumeReading(value: 0.1, settable: true)
        _ = await r.engine.run()
        XCTAssertTrue(r.volume.sets.isEmpty, "ORB2-style bare config: start-up behaviour unchanged")
    }

    func testNoStoredVolumeIsANoOp() async throws {
        let r = try rig(devices: CaptureDeviceListing.build([mic36, mic34]), deviceUID: "usb:0d8c:0134@3-4")
        _ = await r.engine.run()
        XCTAssertTrue(r.volume.sets.isEmpty)
    }
}

final class ClockSourceTests: XCTestCase {
    func testKernelSyncedNeedsNoUnsyncFlagAndAnErrorBoundUnderSixteenSeconds() {
        typealias K = ClockSync.KernelState
        XCTAssertTrue(ClockSync.kernelSynced(K(status: 0x2001, maxError: 120_000)))  // STA_PLL set, UNSYNC clear
        XCTAssertFalse(ClockSync.kernelSynced(K(status: 0x0040, maxError: 100)), "STA_UNSYNC")
        XCTAssertFalse(ClockSync.kernelSynced(K(status: 0x2041, maxError: 100)))
        XCTAssertFalse(ClockSync.kernelSynced(K(status: 0x0001, maxError: 16_000_000)), "at the limit")
        XCTAssertTrue(ClockSync.kernelSynced(K(status: 0x0001, maxError: 15_999_999)))
    }

    func testDecideOrderAndNames() {
        let at = "2026-11-04T12:00:00Z"
        let up = ClockSync.KernelState(status: 1, maxError: 5)
        let down = ClockSync.KernelState(status: 0x40, maxError: 16_000_000)
        XCTAssertEqual(ClockSync.decide(kernel: up, flagFilePresent: false, timedatectlOutput: "NTPSynchronized=no", checkedAt: at),
                       ClockSyncReading(synced: true, checkedAt: at, via: "adjtimex"), "the kernel outranks the others")
        XCTAssertEqual(ClockSync.decide(kernel: down, flagFilePresent: true, timedatectlOutput: nil, checkedAt: at),
                       ClockSyncReading(synced: false, checkedAt: at, via: "adjtimex"))
        XCTAssertEqual(ClockSync.decide(kernel: nil, flagFilePresent: true, timedatectlOutput: nil, checkedAt: at).via, "timesyncd")
        XCTAssertEqual(ClockSync.decide(kernel: nil, flagFilePresent: false, timedatectlOutput: "NTPSynchronized=yes", checkedAt: at).via, "timedatectl")
        XCTAssertEqual(ClockSync.decide(kernel: nil, flagFilePresent: false, timedatectlOutput: nil, checkedAt: at).via, "unknown")
    }

    func testTheRealKernelCallAnswersReadOnly() {
        // Not asserting synced or not (the host decides); only that a read-only adjtimex works here and is self-consistent.
        if let state = ClockSync.readKernel() {
            XCTAssertEqual(ClockSync.kernelSynced(state), state.status & 0x40 == 0 && state.maxError < 16_000_000)
        }
    }

    /// Measured: under SystemCallFilter=@system-service adjtimex kills the process (SIGSYS), so a filtered process never calls it.
    func testSeccompFilterDetection() {
        XCTAssertTrue(ClockSync.underSeccompFilter(status: "Name:\tx\nSeccomp:\t2\nSeccomp_filters:\t1\n"))
        XCTAssertTrue(ClockSync.underSeccompFilter(status: "Seccomp:\t1\n"))
        XCTAssertFalse(ClockSync.underSeccompFilter(status: "Name:\tx\nSeccomp:\t0\nSeccomp_filters:\t0\n"))
        XCTAssertFalse(ClockSync.underSeccompFilter(status: "Name:\tx\n"))
        XCTAssertTrue(ClockSync.underSeccompFilter(status: nil), "unreadable: assume a filter")
    }

    func testReadFallsBackThroughTheSources() throws {
        let dir = temporaryRoot()
        let fake = dir.appendingPathComponent("timedatectl")
        try "#!/bin/sh\necho NTPSynchronized=yes\n".write(to: fake, atomically: true, encoding: .utf8)
        chmod(fake.path, 0o755)
        let flag = dir.appendingPathComponent("synchronized").path
        XCTAssertEqual(ClockSync.read(kernel: { nil }, flagPath: flag, timedatectlPath: fake.path).via, "timedatectl")
        XCTAssertEqual(ClockSync.read(kernel: { nil }, flagPath: flag, timedatectlPath: fake.path).synced, true)
        FileManager.default.createFile(atPath: flag, contents: Data())
        XCTAssertEqual(ClockSync.read(kernel: { nil }, flagPath: flag, timedatectlPath: "/nonexistent").via, "timesyncd")
        XCTAssertEqual(ClockSync.read(kernel: { ClockSync.KernelState(status: 0x40, maxError: 1) }, flagPath: flag).via, "adjtimex")
        XCTAssertEqual(ClockSync.read(kernel: { nil }, flagPath: dir.appendingPathComponent("none").path, timedatectlPath: "/nonexistent").via, "unknown")
    }

    /// F6: a hanging timedatectl that has a child of its own: after the timeout the CHILD is gone too.
    func testTimeoutKillsTheWholeProcessGroup() throws {
        let dir = temporaryRoot()
        let pidFile = dir.appendingPathComponent("grandchild.pid").path
        let fake = dir.appendingPathComponent("timedatectl")
        try "#!/bin/sh\nsleep 60 &\necho $! > '\(pidFile)'\nwait\n".write(to: fake, atomically: true, encoding: .utf8)
        chmod(fake.path, 0o755)
        let started = Date()
        XCTAssertNil(ClockSync.runTimedatectl(path: fake.path, timeoutSeconds: 0.5))
        XCTAssertLessThan(Date().timeIntervalSince(started), 5)
        let pid = try XCTUnwrap(Int32(String(contentsOfFile: pidFile, encoding: .utf8).trimmingCharacters(in: .whitespacesAndNewlines)))
        var gone = false
        for _ in 0..<50 {  // the grandchild is reparented and reaped by init: give it a moment
            if kill(pid, 0) != 0 { gone = true; break }
            // A zombie still answers kill(0); read its state.
            if let stat = try? String(contentsOfFile: "/proc/\(pid)/stat", encoding: .utf8), stat.contains(") Z") { gone = true; break }
            usleep(100_000)
        }
        XCTAssertTrue(gone, "grandchild \(pid) survived the timeout")
    }
}

final class TapeLockExecTests: XCTestCase {
    override func tearDown() { unsetenv(TapeLock.inheritVariable) }

    /// F5: after prepareForExec the descriptor survives an exec, and the re-exec'd image recognises it as its own lock.
    func testReExecdImageInheritsTheLockInsteadOfReopeningIt() throws {
        let dir = temporaryRoot().appendingPathComponent("tape")
        let first = try TapeLock.acquire(directory: dir)
        let fd = try XCTUnwrap(first.prepareForExec())
        XCTAssertEqual(fcntl(fd, F_GETFD) & FD_CLOEXEC, 0, "survives execv")
        XCTAssertEqual(String(cString: getenv(TapeLock.inheritVariable)), String(fd))
        // The new image's startup, simulated: acquire sees the variable and takes the descriptor over without a second open.
        let second = try TapeLock.acquire(directory: dir)
        XCTAssertNil(getenv(TapeLock.inheritVariable), "consumed")
        XCTAssertNotEqual(fcntl(fd, F_GETFD) & FD_CLOEXEC, 0, "close-on-exec again")
        // A third recorder is still refused throughout.
        XCTAssertThrowsError(try TapeLock.acquire(directory: dir))
        _ = second
    }

    func testAForeignDescriptorInTheVariableIsNotTrusted() throws {
        let dir = temporaryRoot().appendingPathComponent("tape")
        let holder = try TapeLock.acquire(directory: dir)
        let other = open("/dev/null", O_RDONLY)
        setenv(TapeLock.inheritVariable, String(other), 1)
        XCTAssertThrowsError(try TapeLock.acquire(directory: dir), "a descriptor that is not the lock file proves nothing")
        XCTAssertGreaterThanOrEqual(fcntl(other, F_GETFD), 0, "and is left open")
        close(other)
        _ = holder
    }

    func testVariableNamingAFreshNonLockIsIgnoredWhenNobodyHolds() throws {
        let dir = temporaryRoot().appendingPathComponent("tape")
        setenv(TapeLock.inheritVariable, "999", 1)
        let lock = try TapeLock.acquire(directory: dir)  // ordinary path
        XCTAssertNil(getenv(TapeLock.inheritVariable))
        _ = lock
    }
}
