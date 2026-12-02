# Mujahi StreamerProof Companion App

Optional desktop companion for streamers who turn on **StreamerProof** in Chess Assist **Settings**.

- **Normal users** (`StreamerProof` OFF): No desktop app needed—everything works directly inside Chrome/Lemur.
- **Streamers** (`StreamerProof` ON): Chess Assist draws **zero arrows or boxes on the webpage**, and streams your live overlay to this companion window protected with OS-level capture exclusion (`WDA_EXCLUDEFROMCAPTURE` on Windows 10 2004+/11, `NSWindowSharingNone` on macOS).
- **Result**: Arrows/eval appear cleanly on your monitor, while OBS Display Capture, Window Capture, and Discord Screen Share see only a clean chessboard.

## Quick Run (Requires Node.js)

```bash
cd mujahi-chess-engine/companion
npm install
npm start
```

Or build a standalone portable Windows `.exe`:

```bash
npm run build:win
```

## Usage

1. Launch **Mujahi StreamerProof** (it runs silently in your System Tray).
2. Right-click the Tray icon → **Test Demo Arrows** to confirm in OBS that the overlay is visible to your eyes and completely invisible in OBS.
3. In Chrome on `chess.com`, open Chess Assist → **⚙ Settings** → turn on **StreamerProof** (shows `· Connected`).
4. Switch anytime between **Board Overlay Mode** (transparent click-through arrows directly over Chess.com) and **Mini-HUD Mode** (floating mini-board) from the System Tray menu.
5. Press `Alt+Shift+H` in the browser tab if you also want to hide/show the floating corner bubble while live.
