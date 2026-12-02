# tab-ipad report
Base head: 0a47944 (0a47944 + this commit on demo/tablet-b). Not pushed.
Engine: Chromium headless (isMobile, hasTouch, DSF 2). WebKit was NOT run: it downloaded but cannot launch here (needs ~20 system libs such as gtk4/gstreamer; no root). Real Safari behaviour (safe-area, Add to Home Screen, Wake Lock) is therefore unverified on a device.
Store: /tmp/tab-ipad-store (fresh copy of /tmp/tab-oref2-store), port 43701, my PID only stopped.
Sizes (port + land): iPad Mini 744x1133, Air 820x1180, Pro11 834x1194, Pro12.9 1024x1366 = 8/8 pass.
Per size: no page scroll; every button >=64 px (sheet min 96); nothing clipped; all 8 tray items visible; Last 5 shows 5 rows and fits; Confirm sheet + stepper fit; drug store, Undo, fluid store all worked; no page errors.
Shots: .bc/scratch/tab-ipad-<size>-<port|land>[-list|-confirm|-undo|-fluid].png
Fixes:
- Whole page scales by one rem: font-size clamp(16px,2.1vmin,24px) (16 px Mini, ~21.5 px Pro12.9), so buttons/text grow with the screen.
- Tray and nav use auto-fill/auto-fit grids (more columns on bigger screens); list sheet likewise; Confirm sheet capped at 56rem and centred.
- Long words wrap inside buttons (Dexmedetomidine overflowed at 12.9" landscape).
- Home Screen: apple-mobile-web-app-capable, status-bar-style black-translucent, title "OR Box", viewport-fit=cover + safe-area padding (main and sheet), no zoom, theme colour, apple-touch-icon, public/tablet.webmanifest (standalone, start_url /tablet?ot=OT3, scope /tablet) + two PNG icons; metadata is page-level, rest of the app unchanged (checked /).
- touch-action manipulation (no double-tap zoom), user-select none, no touch callout, no tap highlight.
- Wake Lock: unchanged guarded call.
Checks: typecheck clean; eslint on tablet files clean; node --test knob+anaes-record+tablet+tablet-guard 103 tests, 102 pass, 0 fail, 1 skip; build ok.
Files: src/app/tablet/page.tsx, src/components/tablet/tablet-page.tsx, public/tablet.webmanifest, public/tablet-icon-{180,512}.png.
Model: Sonnet 5.5 (global.anthropic.claude-sonnet-5-5).
