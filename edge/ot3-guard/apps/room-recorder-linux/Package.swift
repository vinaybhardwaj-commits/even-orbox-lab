// swift-tools-version:6.0
// U0-A: the conformance runner for the room-recorder tape format.
// Build (binding since U1 step 3): docker build -t eta-u1-build -f tools/build.Dockerfile tools
//   docker run --rm -v "$PWD":/w -w /w eta-u1-build swift build -c release --static-swift-stdlib
import PackageDescription

let package = Package(
    name: "room-recorder-linux",
    platforms: [.macOS(.v13)],
    products: [
        .library(name: "ConformanceKit", targets: ["ConformanceKit"]),
        .library(name: "TapeConvert", targets: ["TapeConvert"]),
        .executable(name: "conformance", targets: ["conformance"]),
        .executable(name: "capture-probe", targets: ["capture-probe"]),
        .executable(name: "room-recorder", targets: ["room-recorder"]),
        .executable(name: "room-bench", targets: ["room-bench"]),
    ],
    targets: [
        // Platform-neutral conversion core: no Foundation, no ALSA.
        .target(name: "TapeConvert"),
        .target(name: "ConformanceKit", dependencies: ["TapeConvert", "TapeCore", "CaptureCore", "RecorderCore"]),
        .executableTarget(name: "conformance", dependencies: ["ConformanceKit", "TapeConvert"]),
        // U1 step 2. CaptureCore: the counted ring, no ALSA. ALSACapture: alsa-lib through dlopen.
        .target(name: "CaptureCore"),
        // alsa-lib, linked dynamically against its headers (libasound2-dev in the build image).
        .systemLibrary(name: "CALSA", path: "Sources/CALSA", providers: [.apt(["libasound2-dev"])]),
        // CaptureCore for S3's DeviceState/DeviceWait: the wait decision is pure and ALSA-free, this target only probes.
        .target(name: "ALSACapture", dependencies: ["CALSA", "CaptureCore"]),
        .executableTarget(name: "capture-probe", dependencies: ["CaptureCore", "ALSACapture"]),
        // U1 step 3. TapeCore: the tape writer, no ALSA import.
        .target(name: "TapeCore"),
        // U1 step 5. RecorderCore: the writer loop (ring → decimator → tape), shared with the fixture generator. No ALSA.
        .target(name: "CTimex"),
        .target(name: "RecorderCore", dependencies: ["CaptureCore", "TapeConvert", "TapeCore", "CTimex"]),
        .executableTarget(name: "room-recorder", dependencies: ["ALSACapture", "CaptureCore", "RecorderCore", "TapeCore"]),
        // U3. BenchCore: the server side — HTTP, enrol, the command bus, pieces and the spool. No ALSA; a separate process
        // from the capture, because the capture unit is PrivateNetwork=yes and stays that way.
        .target(name: "BenchCore", dependencies: ["TapeCore", "ReleaseInfo"]),
        // O27. ReleaseInfo: release.json (version, build_sha, per-binary sha256 and build_id), read-only.
        .target(name: "ReleaseInfo"),
        // room-bench: enrol, serve, recut. ALSACapture for USB device enumeration and the capture volume only.
        .executableTarget(name: "room-bench", dependencies: ["BenchCore", "ALSACapture", "ReleaseInfo"]),
        .testTarget(name: "BenchCoreTests", dependencies: ["BenchCore", "TapeCore", "RecorderCore", "ReleaseInfo"], exclude: ["Fixtures"]),
    ]
)
