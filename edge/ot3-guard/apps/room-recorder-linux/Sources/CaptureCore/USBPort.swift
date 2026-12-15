// OT3 D1: the kernel USB port path of a sound card's USB device (`3-4`, `1-1.3`), the one thing that tells two identical
// microphones apart (same VID:PID, same serial). Pure string work, no file I/O: ALSACapture reads the sysfs link and
// hands the resolved path here.

public enum USBPortPath {
    /// `<bus>-<port>[.<port>]...`, digits only, at most 32 characters. Root hubs (`usb3`) and interfaces (`3-4:1.0`) are not ports.
    public static func isValid<S: StringProtocol>(_ raw: S) -> Bool {
        let text = Substring(raw)
        guard !text.isEmpty, text.count <= 32 else { return false }
        let halves = text.split(separator: "-", omittingEmptySubsequences: false)
        guard halves.count == 2, isDigits(halves[0]) else { return false }
        let ports = halves[1].split(separator: ".", omittingEmptySubsequences: false)
        return !ports.isEmpty && ports.allSatisfy(isDigits)
    }

    /// From `readlink -f /sys/class/sound/cardN/device`, e.g. `/sys/devices/pci0000:00/0000:00:14.0/usb3/3-4/3-4:1.0`:
    /// the last component is the USB interface and its parent is the USB device, whose name is the port path. Nil for a
    /// non-USB card, or a path that does not have that shape. The interface name must begin with its parent's name.
    public static func fromResolvedDevicePath(_ path: String) -> String? {
        let parts = path.split(separator: "/", omittingEmptySubsequences: true)
        guard parts.count >= 2 else { return nil }
        let interface = parts[parts.count - 1], device = parts[parts.count - 2]
        guard isValid(device), interface.hasPrefix(device + ":") else { return nil }
        return String(device)
    }

    private static func isDigits(_ s: Substring) -> Bool {
        !s.isEmpty && s.count <= 4 && s.allSatisfy { $0 >= "0" && $0 <= "9" }
    }
}
