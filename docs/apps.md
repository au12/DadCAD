# The iPhone, iPad and Android apps

The apps show the web app's own screens, from files inside the app, so they always look and work the same. What a web page
can't do goes through a small bridge to the phone. Nothing is loaded from a network: the apps work in airplane mode from the
first start.

## Installing

- **Android** (10 or newer): get `DadCAD-….apk` from the [latest release](https://github.com/au12/dadcad/releases/latest) and open it. Android asks once
  whether your browser may install apps. A newer one goes on over the old one, and your parts stay. [Obtainium](https://github.com/ImranR98/Obtainium)
  can watch for new releases for you.
- **iPhone and iPad** (iOS 17 or newer): the release has an unsigned `DadCAD-…-unsigned.ipa`, for a sideloading tool that signs it with your own Apple ID.

## Without a server, or with one

By itself, a part is kept in the app's storage, with a second copy among the app's own files. That copy is what your phone's
backup saves, and what the parts come back from if the phone ever clears the web view's storage.

Parts you made in a browser stay in that browser. They come to the app through a server that both are connected to, or one by
one as `.dadcad` files: *Export* there, *Open with DadCAD* on the phone.

**Settings → Server** connects DadCAD to a server of your own. Put in its address (`192.168.1.20:3000`, or
`cad.example.com` behind a proxy). If the server has a password, you're asked for it once. The app swaps it for a key of its
own and forgets the password. In the web app, *Settings → About → Phones and tablets* lists what's connected, and signs a lost
phone out without changing anything else.

<img src="screenshots/phone-app-server.png" width="260" alt="Settings, Server: DadCAD works by itself, and a box for your server's address">

- Plain `http` is used only for addresses at home (`192.168.…`, `10.…`, `172.16–31.…`, Tailscale's `100.64–127.…`, `.local`,
  `.lan` and bare names). Anything else is spoken to in `https`.
- A server from before v0.30 has no keys to give. Without a password it works all the same; with one, update it first.
- A proxy that asks for a sign-in of its own (Authelia, Cloudflare Access) stands in the app's way. Let `/api/` through, or use
  the address at home.

## Files

STL, 3MF, STEP, OBJ, OpenSCAD and `.dadcad` files open in DadCAD from Files, a browser's downloads or a chat: *Open with* or
*Share → DadCAD*. Exports go to the share sheet, so to your slicer in two taps, or to a folder with *Save it*.

## When something's wrong

*Settings → About → Check everything* tries each part DadCAD needs. *Make a report* puts what happened in one file, with no
part, name, address or password in it. Nothing is sent by itself. With *Debug mode* on (it goes off after a week) the report has
every step in it.

## Not yet

- The modeling runs in the web view, as in a browser. The kernel by itself would take about two thirds of the time built into the
  app, but it can't move alone: see the [roadmap](../ROADMAP.md#next-up).
- iPhones and iPads draw web pages at 60 frames a second, also the ones with a 120 Hz screen.
- A phone limits how much memory a web page may use. A part that needs more brings DadCAD down for a moment: it starts again, opens the part without the step that was
  too much, says which one, and has *Try again*. The part isn't changed, so the step is there on a computer.

## For developers

| | |
|---|---|
| `src/native/host.ts` | the page's side of the bridge: every message there is, and what it's for |
| `apps/android` | Kotlin, one activity. `npm run build`, then `gradle :app:assembleDebug` in it (SDK 36, Java 17) |
| `apps/ios` | Swift, one view controller. `npm run build`, `apps/ios/tools/web.sh`, `apps/ios/tools/generate.sh`, then Xcode |
| `npm run test:apps` | the screens as they run inside the apps, with the phone's side played by the test and a real server |
| `gradle :app:testDebugUnitTest` | Android's own logic, against the real server |
| `apps/ios/tools/check-core.sh` | the same for iPhone, on Linux or a Mac |
| `apps/android/tools/emulator.sh` | the whole Android app on an emulator or a phone, used by touch: a part made, turned and zoomed, sent out and brought in, a real server, the page's process gone. A picture of each step in `shots/android` |
| `apps/ios/tools/simulator.sh` | the same for an iPhone and an iPad in the simulator, on a Mac. Pictures in `shots/ios` |

An app and the server have the same version, and every release has both apps' packages on it: the `.apk` to install, the
unsigned `.ipa` for sideloading. TestFlight gets the signed one.
