import Foundation

/// Spec S5. Linux has no CoreAudio `device_uid`, so it presents `usb:<VID>:<PID>` — four lower-case hex digits each —
/// and resolves it by EXACT match against the USB capture devices enumerated now. `usb:0d8c:0134` is the TONOR TM20.
///
/// OT3 D1: `usb:<VID>:<PID>@<port>` adds the kernel USB port path of the device (`3-4`, `1-1.3`), which is what tells
/// two identical microphones apart. Without `@port` the uid means what it always meant (any device with that id, the
/// first); with it, only the device on that port matches, and nothing else ever stands in for it.
public struct USBDeviceUID: Equatable, Hashable, Sendable, CustomStringConvertible {
    public let vendor: String
    public let product: String
    public let port: String?

    /// Accepts `usb:VVVV:PPPP` or `usb:VVVV:PPPP@port` (hex, case-insensitive on input, normalised to lower case).
    public init?(_ raw: String) {
        let halves = raw.split(separator: "@", maxSplits: 1, omittingEmptySubsequences: false)
        let parts = halves[0].split(separator: ":", omittingEmptySubsequences: false)
        guard parts.count == 3, parts[0] == "usb", Self.isHex4(parts[1]), Self.isHex4(parts[2]) else { return nil }
        if halves.count == 2 {
            guard Self.isPortPath(halves[1]) else { return nil }
            port = String(halves[1])
        } else {
            port = nil
        }
        vendor = parts[1].lowercased()
        product = parts[2].lowercased()
    }

    /// From `/proc/asound/cardN/usbid`'s `VVVV:PPPP`, and the card's USB port path when it has one.
    public init?(procUSBID: String, port: String? = nil) {
        self.init("usb:" + procUSBID.trimmingCharacters(in: .whitespacesAndNewlines) + (port.map { "@" + $0 } ?? ""))
    }

    public var description: String { "usb:\(vendor):\(product)" + (port.map { "@\($0)" } ?? "") }

    /// The same device without its port: the form a bare `usb:V:P` configuration matches against.
    public var withoutPort: USBDeviceUID { USBDeviceUID("usb:\(vendor):\(product)")! }

    static func isHex4(_ s: Substring) -> Bool {
        s.count == 4 && s.allSatisfy { $0.isHexDigit }
    }

    /// `<bus>-<port>[.<port>]...`, digits only (the kernel's name for a USB device), at most 32 characters.
    static func isPortPath(_ s: Substring) -> Bool {
        guard !s.isEmpty, s.count <= 32 else { return false }
        let halves = s.split(separator: "-", omittingEmptySubsequences: false)
        guard halves.count == 2, isDigits(halves[0]) else { return false }
        let ports = halves[1].split(separator: ".", omittingEmptySubsequences: false)
        return ports.allSatisfy(isDigits)
    }

    private static func isDigits(_ s: Substring) -> Bool {
        !s.isEmpty && s.count <= 4 && s.allSatisfy { $0 >= "0" && $0 <= "9" }
    }
}

/// One USB capture device present now.
public struct EnumeratedCaptureDevice: Equatable, Sendable {
    /// What the device is called in listings and polls. Carries `@port` only when more than one attached device shares
    /// its vid:pid (OT3 D1) — a lone microphone is listed exactly as before, so a bare configured uid still matches it.
    public var uid: USBDeviceUID
    public var name: String
    /// `hw:CARD=<id>,DEV=<n>`, the stable ALSA name, for the capture side.
    public var alsaName: String
    public var card: Int
    /// The device's USB port path, whenever it could be read, whether or not `uid` shows it.
    public var port: String?

    public init(uid: USBDeviceUID, name: String, alsaName: String, card: Int, port: String? = nil) {
        self.uid = uid
        self.name = name
        self.alsaName = alsaName
        self.card = card
        self.port = port
    }

    /// The uid with its port, whenever the port is known: the form to pin in config.json.
    public var pinnableUID: USBDeviceUID {
        guard let port = port ?? uid.port else { return uid }
        return USBDeviceUID(procUSBID: "\(uid.vendor):\(uid.product)", port: port) ?? uid
    }
}

/// A capture card as the enumerator reads it, before listing rules are applied.
public struct RawCaptureCard: Equatable, Sendable {
    public var card: Int
    public var usbID: String
    public var port: String?
    public var name: String
    public var alsaName: String
    public init(card: Int, usbID: String, port: String?, name: String, alsaName: String) {
        self.card = card
        self.usbID = usbID
        self.port = port
        self.name = name
        self.alsaName = alsaName
    }
}

public enum CaptureDeviceListing {
    /// OT3 D1: one entry per physical device. The dedupe key is vid:pid AND port, so two identical microphones on two
    /// ports are two entries (they used to collapse into one); cards that share a key (a device with several capture
    /// PCMs) still list once, the first. Input order is kept. A device whose port could not be read is keyed by vid:pid
    /// alone, as before. Where several entries share a vid:pid and carry ports, each is listed with `@port`; a lone one
    /// keeps its bare uid.
    public static func build(_ cards: [RawCaptureCard]) -> [EnumeratedCaptureDevice] {
        struct Key: Hashable { var vidpid: USBDeviceUID; var port: String? }
        var seen = Set<Key>()
        var kept: [(device: EnumeratedCaptureDevice, key: Key)] = []
        for card in cards {
            guard let bare = USBDeviceUID(procUSBID: card.usbID) else { continue }
            let key = Key(vidpid: bare, port: card.port)
            guard !seen.contains(key) else { continue }
            seen.insert(key)
            kept.append((EnumeratedCaptureDevice(uid: bare, name: card.name, alsaName: card.alsaName, card: card.card, port: card.port), key))
        }
        let crowded = Dictionary(grouping: kept, by: { $0.key.vidpid }).filter { $0.value.count > 1 }.keys
        return kept.map { entry in
            var device = entry.device
            if crowded.contains(entry.key.vidpid), let port = device.port,
               let qualified = USBDeviceUID(procUSBID: "\(device.uid.vendor):\(device.uid.product)", port: port) {
                device.uid = qualified
            }
            return device
        }
    }
}

extension CaptureDeviceListing {
    /// OT3 F2(b): when the CONFIGURED uid carries a port, a device of that vid:pid is listed with its `@port` even if it is
    /// the only one attached, so the poll's uid keeps the form the pin has when the other microphone is unplugged. A bare
    /// configured uid changes nothing here (ORB2's poll stays byte-identical).
    public static func qualifying(_ devices: [EnumeratedCaptureDevice], configuredUID: String) -> [EnumeratedCaptureDevice] {
        guard let configured = USBDeviceUID(configuredUID), configured.port != nil else { return devices }
        return devices.map { entry in
            guard entry.uid.port == nil, entry.uid.vendor == configured.vendor, entry.uid.product == configured.product,
                  let port = entry.port,
                  let qualified = USBDeviceUID(procUSBID: "\(entry.uid.vendor):\(entry.uid.product)", port: port) else { return entry }
            var device = entry
            device.uid = qualified
            return device
        }
    }
}

/// The seam over ALSA: BenchCore has no ALSA import. room-bench provides the real one.
public protocol CaptureDeviceEnumerating: Sendable {
    func usbCaptureDevices() -> [EnumeratedCaptureDevice]
}

/// A capture device's input volume, as `set_audio_input` reads and writes it (R4-D4): a 0-1 scalar, or nil when there
/// is no reading.
public struct InputVolumeReading: Equatable, Sendable {
    public var value: Double?
    public var settable: Bool
    public init(value: Double?, settable: Bool) {
        self.value = value
        self.settable = settable
    }
}

public protocol InputVolumeControlling: Sendable {
    /// Nil when the device is absent or would not answer.
    func inputVolume(uid: USBDeviceUID) -> InputVolumeReading?
    /// Clamped 0-1. Throws when absent or not settable.
    func setInputVolume(uid: USBDeviceUID, value: Double) throws
}

public enum DeviceResolution {
    /// A bare `usb:V:P` matches the first device with that id (lowest card), exactly as before. A uid with `@port`
    /// matches only a device on that port. Never a nearest match and never a fallback to another port.
    public static func resolve(_ uid: String, in devices: [EnumeratedCaptureDevice]) -> EnumeratedCaptureDevice? {
        guard let wanted = USBDeviceUID(uid) else { return nil }
        return devices.first { device in
            guard device.uid.vendor == wanted.vendor, device.uid.product == wanted.product else { return false }
            guard let port = wanted.port else { return true }
            return (device.port ?? device.uid.port) == port
        }
    }

    /// Whether `device` is the one `configuredUID` names (what a poll's `is_default` means).
    public static func isConfigured(_ device: EnumeratedCaptureDevice, configuredUID: String, in devices: [EnumeratedCaptureDevice]) -> Bool {
        resolve(configuredUID, in: devices) == device
    }
}
