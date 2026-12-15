import ALSACapture
import BenchCore
import CALSA
import Foundation

/// USB capture devices, from ALSA's own listing (/proc/asound/pcm) and each card's /proc/asound/cardN/usbid — the same
/// two sources the capture side pins by (DeviceProbe.swift). A card with no usbid (the Yoga's own DMIC) is not a USB
/// device and cannot carry an S5 identity, so it is not listed. Two identical microphones on two USB ports are two
/// entries, each listed with its `@port` uid (OT3 D1).
struct ALSADeviceEnumerator: CaptureDeviceEnumerating {
    func usbCaptureDevices() -> [EnumeratedCaptureDevice] {
        // One entry per physical device (OT3 D1): the dedupe key is vid:pid and USB port, applied by CaptureDeviceListing.
        var cards: [RawCaptureCard] = []
        for listed in CaptureDevices.list() {
            guard let raw = CaptureDevices.usbID(card: listed.card) else { continue }
            cards.append(RawCaptureCard(card: listed.card, usbID: raw, port: CaptureDevices.usbPort(card: listed.card),
                                        name: Self.cardName(listed.card) ?? listed.description, alsaName: listed.stableName))
        }
        return CaptureDeviceListing.build(cards)
    }

    /// The card's own name as ALSA reports it ("TONOR TM20 Audio Device"), rather than the PCM's generic "USB Audio".
    static func cardName(_ card: Int) -> String? {
        var name: UnsafeMutablePointer<CChar>?
        guard snd_card_get_name(Int32(card), &name) == 0, let name else { return nil }
        defer { free(name) }
        let text = String(cString: name).trimmingCharacters(in: .whitespacesAndNewlines)
        return text.isEmpty ? nil : text
    }
}
