# Mindray research findings (Sonnet 5.5, web-only, read-only)

**Headline: this pass is thin.** Operator's manuals and interface specs were not reachable.
Web search engines were blocked or useless (DuckDuckGo bot-check, Bing returned only generic Mindray pages, manualslib 403).
Mindray's own manual downloads sit behind a contact/asset gate, and the only PDF I found linked was a brochure.
Only Mindray marketing pages were readable. Everything not cited below is **UNVERIFIED**.
No EHRC system or device was contacted.

## Machine identification
- "W800Ex": **UNVERIFIED**. It appears on no Mindray page I could read (EX-65 page and anaesthesia index checked).
- Mindray's current anaesthesia catalogue (https://www.mindray.com/en/products/anesthesia) lists:
  - A-series: A9, A8, A7, A5, A3, A1.
  - WATO series: EX-65 Pro, EX-65/EX-55, EX-35, EX-30, EX-20.
- Best guess is WATO EX-series, but this is a guess. Biomed must read the nameplate.
- Page cited for the WATO EX-65: https://www.mindray.com/en/products/anesthesia/wato-ex-65. It mentions a plug-and-play multi-gas module and BIS, and gives no interface details.

## Patient monitor candidates (Mindray catalogue, https://www.mindray.com/en/products/patient-monitoring)
- BeneVision N22/N19, N17/N15/N12, N1, V series.
- ePM series, ePM10, uMEC.
- BeneView TDS (transport).
- "iPM" and "BeneView T-series" are NOT on the current catalogue. They may be older or regional models. UNVERIFIED.
- Which monitor EHRC actually pairs with the anaesthesia machine: UNVERIFIED.

## Q1. SpO2 pulse tone
- Pitch Tone / variable-pitch tone: **UNVERIFIED**. This is the standard behaviour in many monitors, but I found no Mindray source.
- Pitch-to-SpO2 mapping (Hz, step per 1 %): UNVERIFIED.
- Default on/off: UNVERIFIED.
- Which tone follows the HR source (ECG vs SpO2): UNVERIFIED.
- Needed source: the BeneVision N-series or ePM Operator's Manual, "Alarms" and "Monitoring SpO2" chapters, which are gated.

## Q2. Alarm tones
- Mindray ISO vs Mode 1/2 patterns, and frequencies and durations: **UNVERIFIED**. No source found.
- The N22/N19 page mentions only "infographic alarm indications" (https://www.mindray.com/en/products/patient-monitoring/continuous-patient-monitoring/benevision-n22-n19).
- IEC 60601-1-8 itself is a paid standard, so I did not check it. It defines the high/medium/low burst patterns in general terms.

## Q3. Data export (from Mindray public pages)
- **eGateway** (https://www.mindray.com/en/products/it-products/egateway):
  - Passes data to the EMR/HIS over "the open HL7 protocol".
  - Can take data from up to 200 Mindray patient monitors.
  - Connects over the existing network, with customizable configuration profiles.
  - The page does not say which vitals, alarms or waveforms it carries, nor any timestamp format, hardware or licence.
- **BeneLink** (https://www.mindray.com/en/products/it-products/benelink):
  - A module that connects up to 4 external devices, including ventilators and anaesthesia machines, to the BeneView platform.
  - Captures patient readings, device settings and alarms.
  - Uses a library of device drivers. The physical link (serial or LAN) is not described.
  - The monitor and N22/N19 pages say BeneLink integrates bedside devices (same N22/N19 URL as above).
- **BeneVision CMS** (centralized monitoring) is listed at /en/products/patient-monitoring/centralized-monitoring/benevision-cms. No details read.
- Not found anywhere: DIAP, MDIP, Hypervisor, serial or HL7 message specs, licence or hardware requirements. All UNVERIFIED.
- Whether the monitor itself can output HL7 without eGateway or CMS: UNVERIFIED.

## Q4. Anaesthesia machine data output
- The WATO EX-65 public page gives no connectivity details (no RS-232, LAN, HL7 or CMS mention).
- That BeneLink supports anaesthesia machines is stated generically; support for WATO EX or "W800Ex" specifically is UNVERIFIED.
- Whether the machine feeds the monitor or CMS at EHRC: UNVERIFIED.

## Sources worth chasing (not reached)
- Mindray Resource Center / "contact/asset" PDFs: operator's manuals for the N-series, ePM and WATO EX, plus the eGateway and BeneLink compatibility lists.
- The Mindray India distributor or service route, which likely has the manuals. Biomed may already hold them.

## What to ask biomed
1. Exact model and serial from the nameplates of the anaesthesia machine and the patient monitor, and the software versions.
2. Is there a BeneLink module, eGateway or BeneVision CMS in the network? Is it licensed and enabled?
3. Does the monitor have a network jack or serial port, and is HL7 output enabled? What is the licence status?
4. Is the anaesthesia machine connected to the monitor (BeneLink or serial)? Which parameters flow?
5. Can they supply the operator's manuals and the HL7 / interface specification for both devices?
6. Monitor settings: is Pitch Tone on, which source is selected as the HR (pulse) tone source, and which alarm sound mode (ISO, Mode 1 or Mode 2)?
7. Whether the audio can legitimately be tapped, or a monitor-side data feed provided, so there is a ground truth to check the audio-derived HR and SpO2 against.
