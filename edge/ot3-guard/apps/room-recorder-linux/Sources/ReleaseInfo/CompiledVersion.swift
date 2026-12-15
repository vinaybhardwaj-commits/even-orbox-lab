/// O27b. The version this source tree was built from, compiled in. It MUST equal apps/room-recorder-linux/VERSION; a test
/// (O27bTests.testCompiledVersionEqualsTheVersionFile) fails the build gate when they differ, so a version bump touches both.
/// It is what the poll and report_diag send as `app_version` when release.json is missing, malformed or not numeric: the
/// server gates verbs on a numeric app_version (lib/bench-bus-constants.ts appVersionAtLeast), so it is never a label.
public enum CompiledVersion {
    public static let value = "0.1.23.0"
}
