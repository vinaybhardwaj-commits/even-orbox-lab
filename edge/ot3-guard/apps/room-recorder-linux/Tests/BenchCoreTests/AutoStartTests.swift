import Foundation
import XCTest
@testable import BenchCore

/// O26 / lane D1: self-start after the reaper ended the room's session, and the tape follower across a mono_ns reset.
final class LockedCount: @unchecked Sendable {
    private let lock = NSLock()
    private var n = 0
    func next() -> Int { lock.withLock { n += 1; return n } }
}

extension EngineTests {
    static let noneJSON = #"{"ok":true,"resumable":false,"session":null,"next_idx":null,"reason":"none","handover_pending":false,"tab_gone":false}"#
    static let createdJSON = #"{"session":{"id":"s9","room_id":"r1","status":"recording"}}"#

    func autoRig(alwaysOn: Bool = true, reason: String = "none", cancelAfter: Int = 6, reuse: RoomStore? = nil, advancing: Bool = false) throws -> Rig {
        let r = try rig(cancelAfter: cancelAfter, alwaysOn: alwaysOn, reuse: reuse, advancing: advancing)
        r.transport.onJSON("GET /api/bench/sessions/active",
                           #"{"ok":true,"resumable":false,"session":null,"next_idx":null,"reason":"\#(reason)","handover_pending":false,"tab_gone":false}"#)
        r.transport.onJSON("GET /api/bench/commands", #"{"ok":true,"commands":[]}"#)
        r.transport.onJSON("POST /api/bench/sessions", Self.createdJSON)
        return r
    }

    func creates(_ r: Rig) -> Int { r.transport.requests.filter { $0.method == "POST" && $0.url.path == "/api/bench/sessions" }.count }
    func selfStartLines(_ r: Rig) -> [String] { r.lines.all.filter { $0.contains("self-start:") } }

    func testReaperEndedWithFlagOnStarts() async throws {
        for reason in ["none", "previous_day", "stalled"] {
            let r = try autoRig(reason: reason, cancelAfter: 2)
            _ = await r.engine.run()
            XCTAssertEqual(creates(r), 1, reason)
            let calls = await r.lane.calls.filter { $0.hasPrefix("start") }
            XCTAssertEqual(calls.count, 1, reason)
            XCTAssertTrue(calls[0].hasPrefix("start s9 0 startDay"), "the start_day path: \(calls[0])")
            XCTAssertEqual(try r.store.loadDayMarker()?.kind, .started)
            XCTAssertEqual(selfStartLines(r).count, 1, "one line per decision: \(selfStartLines(r))")
            XCTAssertTrue(selfStartLines(r)[0].contains("started session s9"))
        }
    }

    func testEndedReasonOrUnknownReasonNeverStarts() async throws {
        for reason in ["ended", "lookup_failed", "ok"] {
            let r = try autoRig(reason: reason, cancelAfter: 2)
            _ = await r.engine.run()
            XCTAssertEqual(creates(r), 0, reason)
            XCTAssertEqual(selfStartLines(r).count, 1)
            XCTAssertTrue(selfStartLines(r)[0].contains("skipped"))
        }
    }

    func testEndDayCompletedHereGivesNoStartAfterARestart() async throws {
        // Engine 1 is recording s1, a person sends end_day; engine 2 (the restart) finds nothing to resume.
        let first = try autoRig(cancelAfter: 1)
        echoAcks(first.transport)
        first.transport.onJSON("POST /api/bench/sessions", Self.createdJSON)
        first.transport.onJSON("PATCH /api/bench/sessions/s9", #"{"ok":true}"#)
        await first.engine.handle(BenchCommand(id: "c0", kind: .startDay))
        XCTAssertEqual(try first.store.loadDayMarker()?.kind, .started)
        await first.engine.handle(BenchCommand(id: "c1", kind: .endDay))
        XCTAssertEqual(try first.store.loadDayMarker()?.kind, .endDay)

        let second = try autoRig(reuse: first.store)
        _ = await second.engine.run()
        XCTAssertEqual(creates(second), 0)
        XCTAssertTrue(selfStartLines(second).contains { $0.contains("skipped") && $0.contains("end_day") }, "\(selfStartLines(second))")
    }

    func testPauseDayMarkerGivesNoStart() async throws {
        let r = try autoRig(cancelAfter: 2)
        try r.store.saveDayMarker(DayMarker(kind: .pauseDay, at: Date()))
        _ = await r.engine.run()
        XCTAssertEqual(creates(r), 0)
        XCTAssertTrue(selfStartLines(r)[0].contains("pause_day"))
    }

    func testStartDayAfterEndDayClearsTheMarker() async throws {
        let r = try autoRig(cancelAfter: 1)
        try r.store.saveDayMarker(DayMarker(kind: .endDay, at: Date()))
        echoAcks(r.transport)
        r.transport.onJSON("POST /api/bench/sessions", Self.createdJSON)
        await r.engine.handle(BenchCommand(id: "c2", kind: .startDay))
        XCTAssertEqual(try r.store.loadDayMarker()?.kind, .started)
    }

    func testFlagOffGivesNoStart() async throws {
        let r = try autoRig(alwaysOn: false, cancelAfter: 3)
        _ = await r.engine.run()
        XCTAssertEqual(creates(r), 0)
        XCTAssertEqual(selfStartLines(r).count, 1)
        XCTAssertTrue(selfStartLines(r)[0].contains("always_on is off"))
    }

    func testMissingKeyInConfigJSONMeansFalseAndIsNotWrittenBack() throws {
        let store = RoomStore(root: temporaryRoot())
        try store.saveConfig(RoomConfig(origin: URL(string: "https://x.example")!, roomSlug: "r", deviceUID: "usb:0d8c:0134"))
        let text = try String(contentsOf: store.configURL, encoding: .utf8)
        XCTAssertFalse(text.contains("always_on"), "a config that never had the key never gains it")
        XCTAssertFalse(try XCTUnwrap(store.loadConfig()).alwaysOn)
        var on = try XCTUnwrap(store.loadConfig())
        on.alwaysOn = true
        try store.saveConfig(on)
        XCTAssertTrue(try XCTUnwrap(store.loadConfig()).alwaysOn)
        let bad = text.replacingOccurrences(of: "\"channel_locked\"", with: "\"always_on\" : \"yes\",\n  \"channel_locked\"")
        try store.writeBytes(Data(bad.utf8), to: store.configURL)
        XCTAssertFalse(try XCTUnwrap(store.loadConfig()).alwaysOn, "a value that is not a boolean is false")
    }

    func testClientErrorRefusalGivesNoStartAndNoLoop() async throws {
        for status in [400, 403, 404, 409] {
            let r = try autoRig(cancelAfter: 60, advancing: true)
            r.transport.onJSON("POST /api/bench/sessions", status: status, #"{"ok":false,"error":"NO"}"#)
            _ = await r.engine.run()
            XCTAssertEqual(creates(r), 1, "HTTP \(status): asked once, refused, final for this trigger, over 90 s of turns")
            let starts = await r.lane.calls.filter { $0.hasPrefix("start") }
            XCTAssertTrue(starts.isEmpty)
            XCTAssertEqual(selfStartLines(r).count, 1)
            XCTAssertTrue(selfStartLines(r)[0].contains("final"))
            XCTAssertNotEqual(try r.store.loadDayMarker()?.kind, .started)
        }
    }

    // MARK: O26b — defects A and B: the self-start's own backoff, and what is retried

    func testDefectA_NetworkFailureOnCreateBacksOffAndDoesNotFollowThePollCadence() async throws {
        let r = try autoRig(cancelAfter: 40, advancing: true)   // 40 poll turns of 1.5 s = 60 s of fake time
        r.transport.on("POST /api/bench/sessions") { _ in throw URLError(.notConnectedToInternet) }
        _ = await r.engine.run()
        let n = creates(r)
        XCTAssertGreaterThanOrEqual(n, 3)
        XCTAssertLessThanOrEqual(n, 5, "5 s, 10 s, 20 s ladder: about 4 attempts in 60 s, not one per 1.5 s poll")
        XCTAssertEqual(selfStartLines(r).count, n)
        XCTAssertTrue(selfStartLines(r).contains { $0.contains("trying again in 5 s") })
        XCTAssertTrue(selfStartLines(r).contains { $0.contains("trying again in 10 s") })
        XCTAssertTrue(selfStartLines(r).contains { $0.contains("trying again in 20 s") })
    }

    func testDefectA_LadderCapsAtThirtySeconds() async throws {
        let r = try autoRig(cancelAfter: 120, advancing: true)   // 180 s
        r.transport.on("POST /api/bench/sessions") { _ in throw URLError(.timedOut) }
        _ = await r.engine.run()
        XCTAssertTrue(selfStartLines(r).contains { $0.contains("trying again in 30 s") })
        XCTAssertFalse(selfStartLines(r).contains { $0.contains("trying again in 40 s") || $0.contains("trying again in 60 s") })
        XCTAssertLessThanOrEqual(creates(r), 9)
    }

    func testDefectB_TransientFaultsAreRetriedUntilTheyClear() async throws {
        let faults: [(String, @Sendable () -> HTTPResponse)] = [
            ("503", { HTTPResponse(status: 503, body: Data(#"{"ok":false}"#.utf8)) }),
            ("502", { HTTPResponse(status: 502, body: Data()) }),
            ("429", { HTTPResponse(status: 429, body: Data(#"{"ok":false}"#.utf8)) }),
            ("unreadable 200", { HTTPResponse(status: 200, body: Data("<html>".utf8)) }),
        ]
        for (name, fault) in faults {
            let r = try autoRig(cancelAfter: 30, advancing: true)
            let calls = LockedCount()
            r.transport.on("POST /api/bench/sessions") { _ in
                calls.next() <= 2 ? fault() : HTTPResponse(status: 200, body: Data(Self.createdJSON.utf8))
            }
            _ = await r.engine.run()
            XCTAssertEqual(creates(r), 3, "\(name): two faults, then the start")
            let starts = await r.lane.calls.filter { $0.hasPrefix("start s9") }
            XCTAssertEqual(starts.count, 1, name)
            XCTAssertTrue(selfStartLines(r).last?.contains("started session s9") == true, name)
        }
    }

    func testDefectB_LookupFailedIsRetriedThenStarts() async throws {
        let r = try autoRig(cancelAfter: 30, advancing: true)
        let gets = LockedCount()
        r.transport.on("GET /api/bench/sessions/active") { _ in
            let reason = gets.next() <= 2 ? "lookup_failed" : "none"
            return HTTPResponse(status: 200, body: Data(#"{"ok":true,"resumable":false,"session":null,"next_idx":null,"reason":"\#(reason)","handover_pending":false,"tab_gone":false}"#.utf8))
        }
        _ = await r.engine.run()
        XCTAssertEqual(creates(r), 1)
        XCTAssertTrue(selfStartLines(r).contains { $0.contains("lookup_failed") && $0.contains("trying again") })
        XCTAssertTrue(selfStartLines(r).last?.contains("started session s9") == true)
    }

    // MARK: O26b — defect C: a server end mid-run is eligible, whichever way the process booted

    func testDefectC_BootedByAdoptingThenTheServerEndsItStartsAgain() async throws {
        let r = try autoRig(cancelAfter: 8, advancing: true)
        let gets = LockedCount()
        r.transport.on("GET /api/bench/sessions/active") { _ in
            let body = gets.next() == 1
                ? #"{"ok":true,"resumable":true,"session":{"id":"s1","room_id":"r1","status":"recording"},"next_idx":{"primary":3,"backup":0},"handover_pending":false,"tab_gone":false}"#
                : Self.noneJSON
            return HTTPResponse(status: 200, body: Data(body.utf8))
        }
        await r.lane.setEndAtDrain(2)   // drain 1 is run()'s own; drain 2 is the first turn of the loop
        _ = await r.engine.run()
        let starts = await r.lane.calls.filter { $0.hasPrefix("start") }
        XCTAssertEqual(starts.count, 2, "\(starts)")
        XCTAssertTrue(starts[0].hasPrefix("start s1 3 reconciliation"))
        XCTAssertTrue(starts[1].hasPrefix("start s9 0 startDay"))
        XCTAssertEqual(creates(r), 1)
        XCTAssertEqual(try r.store.loadDayMarker()?.kind, .started)
    }

    func testDefectC_BootedBySelfStartingThenTheServerEndsItStartsAgain() async throws {
        let r = try autoRig(cancelAfter: 30, advancing: true)
        await r.lane.setEndAtDrain(4)   // 1 run(), 2 the self-start's own, 3 and 4 the first two loop turns
        _ = await r.engine.run()
        XCTAssertEqual(creates(r), 2, "the same rule on both boot paths")
        XCTAssertEqual(selfStartLines(r).filter { $0.contains("started session") }.count, 2)
        XCTAssertFalse(selfStartLines(r).contains { $0.contains("already decided") })
    }

    // MARK: O26c

    /// F1: the ladder keeps climbing while sessions die young, and resets only after one lived 10 minutes.
    func testF1_LadderResetsOnlyAfterASessionStayedAliveTenMinutes() async throws {
        let r = try autoRig(cancelAfter: 1, advancing: true)
        let clock = r.lane.clock
        let none = try JSONDecoder().decode(ActiveSessionResponse.self, from: Data(Self.noneJSON.utf8))
        func step(_ advance: TimeInterval) async throws {
            clock.advance(advance)
            try await r.engine.adopt(none)
        }
        try await r.engine.adopt(none)
        XCTAssertEqual(creates(r), 1)
        try await step(3); XCTAssertEqual(creates(r), 1, "died after 3 s: waits")
        XCTAssertTrue(selfStartLines(r).last?.contains("trying again in 5 s") == true)
        try await step(6); XCTAssertEqual(creates(r), 2, "the rung served, it starts")
        try await step(3); XCTAssertEqual(creates(r), 2)
        XCTAssertTrue(selfStartLines(r).last?.contains("trying again in 10 s") == true, "climbing, not reset by the start")
        try await step(11); XCTAssertEqual(creates(r), 3)
        try await step(3); XCTAssertEqual(creates(r), 3)
        XCTAssertTrue(selfStartLines(r).last?.contains("trying again in 20 s") == true)
        try await step(21); XCTAssertEqual(creates(r), 4)
        // This one stays alive 11 minutes: the ladder starts again, and the restart is immediate.
        try await step(660); XCTAssertEqual(creates(r), 5, "lived long enough: no wait")
        try await step(3); XCTAssertEqual(creates(r), 5)
        XCTAssertTrue(selfStartLines(r).last?.contains("trying again in 5 s") == true, "back at the bottom rung")
    }

    func testF1_AServerThatEndsEverySessionIsNotRestartedEveryPollTurn() async throws {
        let r = try autoRig(cancelAfter: 40, advancing: true)   // 60 s of fake time
        await r.lane.setEndedByServer(true)
        _ = await r.engine.run()
        XCTAssertGreaterThanOrEqual(creates(r), 3)
        XCTAssertLessThanOrEqual(creates(r), 5, "it was 41 before O26c")
    }

    /// F2: a dead mic stays final even when the clean-up PATCH also fails.
    func testF2_DeadMicStaysFinalWhenTheCleanUpPatchFails() async throws {
        let r = try autoRig(cancelAfter: 120, advancing: true)   // 180 s
        r.transport.onJSON("PATCH /api/bench/sessions/s9", status: 503, #"{"ok":false}"#)
        await r.lane.setStartError(RoomEngineError.io("no durable growth"))
        _ = await r.engine.run()
        XCTAssertEqual(creates(r), 1, "one attempt, not a retry ladder")
        XCTAssertEqual(r.transport.requests.filter { $0.method == "PATCH" }.count, 1)
        XCTAssertTrue(selfStartLines(r).contains { $0.contains("final") && $0.contains("no durable growth") }, "\(selfStartLines(r))")
        XCTAssertFalse(selfStartLines(r).contains { $0.contains("trying again") })
    }

    // MARK: O26b — the marker write is a precondition

    func testMarkerWriteFailureRefusesTheCommandAndBlocksSelfStart() async throws {
        let r = try autoRig(cancelAfter: 1, advancing: true)
        echoAcks(r.transport)
        r.transport.onJSON("POST /api/bench/sessions", Self.createdJSON)
        r.transport.onJSON("PATCH /api/bench/sessions/s9", #"{"ok":true}"#)
        await r.engine.handle(BenchCommand(id: "c0", kind: .startDay))
        // The marker can no longer be written: a directory sits where the file was.
        try FileManager.default.removeItem(at: r.store.dayMarkerURL)
        try FileManager.default.createDirectory(at: r.store.dayMarkerURL, withIntermediateDirectories: false)
        for (id, kind) in [("c1", BenchCommandKind.pauseDay), ("c2", BenchCommandKind.endDay)] {
            await r.engine.handle(BenchCommand(id: id, kind: kind))
            let ack = try XCTUnwrap(acks(r.transport).last(where: { $0.0 == id }))
            XCTAssertEqual(ack.1["ok"] as? Bool, false, "\(kind): the command is not acknowledged as done")
            XCTAssertEqual(ack.1["error"] as? String, "day_marker_unwritable")
        }
        XCTAssertFalse(r.transport.requests.contains { $0.method == "PATCH" }, "neither the pause nor the end reached the server")
        let phase = await r.engine.phase
        XCTAssertEqual(phase, .recording, "the room keeps recording")
        // The server then ends the session by itself, and the engine is asked to reconcile: it must not self-start.
        let none = try JSONDecoder().decode(ActiveSessionResponse.self, from: Data(Self.noneJSON.utf8))
        let before = creates(r)
        try await r.engine.adopt(none)
        XCTAssertEqual(creates(r), before)
        XCTAssertTrue(selfStartLines(r).last?.contains("marker could not be written") == true, "\(selfStartLines(r))")
        // A person starting the day again lifts the block.
        try FileManager.default.removeItem(at: r.store.dayMarkerURL)
        await r.engine.handle(BenchCommand(id: "c3", kind: .startDay))
        r.lane.clock.advance(700)   // that session lived long enough: no young-end wait (O26c)
        try await r.engine.adopt(none)
        XCTAssertEqual(creates(r), before + 2, "start_day created one; the lifted block lets the self-start create another")
    }

    func testAlwaysOffIsLoggedOncePerProcess() async throws {
        let r = try autoRig(alwaysOn: false)
        let none = try JSONDecoder().decode(ActiveSessionResponse.self, from: Data(Self.noneJSON.utf8))
        for _ in 0..<4 { try await r.engine.adopt(none) }
        XCTAssertEqual(selfStartLines(r).count, 1)
        XCTAssertTrue(selfStartLines(r)[0].contains("always_on is off"))
    }

    func testRoomPausedFromTheServerGivesNoStartAndNoRetryLoop() async throws {
        let r = try autoRig(cancelAfter: 8)
        // adopt sees nothing to resume; by the time start_day's own lookup runs, the room holds a paused (consent) session.
        let gets = LockedCount()
        r.transport.on("GET /api/bench/sessions/active") { _ in
            let body = gets.next() == 1
                ? Self.noneJSON
                : #"{"ok":true,"resumable":true,"session":{"id":"s1","room_id":"r1","status":"paused"},"next_idx":{"primary":4,"backup":0},"handover_pending":false,"tab_gone":false}"#
            return HTTPResponse(status: 200, body: Data(body.utf8))
        }
        _ = await r.engine.run()
        XCTAssertEqual(creates(r), 0)
        let starts = await r.lane.calls.filter { $0.hasPrefix("start") }
        XCTAssertTrue(starts.isEmpty)
        XCTAssertEqual(r.transport.requests.filter { $0.method == "GET" && $0.url.path == "/api/bench/sessions/active" }.count, 2,
                       "one lookup by adopt, one by the start path, none after the refusal")
        XCTAssertEqual(selfStartLines(r).count, 1)
        XCTAssertTrue(selfStartLines(r)[0].contains("room_paused"))
    }

    func testRealPausedSessionIsAdoptedNotStartedOver() async throws {
        let r = try autoRig(cancelAfter: 2)
        r.transport.onJSON("GET /api/bench/sessions/active", #"{"ok":true,"resumable":true,"session":{"id":"s1","room_id":"r1","status":"paused"},"next_idx":{"primary":4,"backup":0},"handover_pending":false,"tab_gone":false}"#)
        _ = await r.engine.run()
        XCTAssertEqual(creates(r), 0)
        XCTAssertTrue(selfStartLines(r).isEmpty)
    }
}

/// The follower and the planner across a reset of mono_ns (31 Oct: about 2 226 684 s down to 31 s after a power cut).
final class MonoResetTests: XCTestCase {
    func line(_ samples: Int64, mono: UInt64, wall: UInt64, extra: String = "") -> String {
        #"{"byte_offset":\#(samples * 2),"device":"usb:0d8c:0134","mono_ns":\#(mono),"samples":\#(samples),"wall_ns":\#(wall)\#(extra)}"# + "\n"
    }

    func append(_ text: String, to path: String) throws {
        let handle: FileHandle
        if let h = FileHandle(forWritingAtPath: path) { handle = h } else {
            FileManager.default.createFile(atPath: path, contents: nil)
            handle = try XCTUnwrap(FileHandle(forWritingAtPath: path))
        }
        defer { try? handle.close() }
        try handle.seekToEnd()
        try handle.write(contentsOf: Data(text.utf8))
    }

    func testMonoNSResetMidTapeGivesContinuousPieces() throws {
        for withRestartRecord in [false, true] {
            let path = temporaryRoot().appendingPathComponent("tape.idx").path
            let follower = TapeIndexFollower(path: path)
            let step: Int64 = 480_000
            let wall0: UInt64 = 1_788_000_000_000_000_000
            func wall(_ s: Int64) -> UInt64 { wall0 + UInt64(s) * 62_500 }
            var text = line(0, mono: 2_226_000_000_000_000, wall: wall(0), extra: #","discontinuity":"restart""#)
            for i in 1...12 { text += line(Int64(i) * step, mono: 2_226_000_000_000_000 + UInt64(i) * 30_000_000_000, wall: wall(Int64(i) * step)) }
            try append(text, to: path)
            var records = follower.readNew()
            XCTAssertEqual(records.count, 13)
            // The power cut: mono_ns restarts near zero; the next lines are written by a later process.
            var after = ""
            for i in 13...30 {
                let s = Int64(i) * step
                let mono = 31_000_000_000 + UInt64(i - 13) * 30_000_000_000
                let extra = (withRestartRecord && i == 13) ? #","discontinuity":"restart""# : ""
                after += line(s, mono: mono, wall: wall(s), extra: extra)
            }
            try append(after, to: path)
            records += follower.readNew()
            XCTAssertFalse(follower.didReset)
            XCTAssertEqual(records.count, 13 + 18)
            XCTAssertTrue(zip(records, records.dropFirst()).allSatisfy { $1.samples! >= $0.samples! && $1.wallNS >= $0.wallNS })

            let plans = try PiecePlanner.plan(records: records, sessionID: "s", segmentID: "tape", startingIndex: 0, startingSample: 0, finalFlush: true)
            XCTAssertFalse(plans.isEmpty)
            XCTAssertEqual(plans.first?.sampleStart, 0)
            XCTAssertEqual(plans.last?.sampleEnd, 30 * step)
            for (a, b) in zip(plans, plans.dropFirst()) {
                XCTAssertEqual(a.sampleEnd, b.sampleStart, "no hole and no overlap in samples (restart record: \(withRestartRecord))")
                XCTAssertLessThanOrEqual(a.endedAtMS, b.startedAtMS + 1, "no overlap in time")
            }
            for p in plans {
                XCTAssertGreaterThan(p.durationMS, 0)
                XCTAssertGreaterThanOrEqual(p.endedAtMS, p.startedAtMS)
            }
            XCTAssertEqual(plans.map(\.durationMS).reduce(0, +), 30 * step / 16, "every sample accounted for exactly once")
        }
    }
}
