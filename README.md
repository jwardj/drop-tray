# Drop

A shared tray for your own devices. Drop a file, photo or note on one, and it shows up on all of them.

<p align="center">
  <img src="screenshots/desktop.png" width="66%" alt="Drop on a desktop">
  <img src="screenshots/phone.png" width="23%" alt="Drop on an iPhone">
</p>

Drop runs on one Windows PC and saves everything to `Downloads\Drop`. Your other devices open it in a browser at a private `https://<your-pc>.<your-tailnet>.ts.net` address. There's no account, no cloud storage and nothing to install from an app store. The server is one file with no npm packages.

## What it does

- Send files and photos from any device. iPhone HEIC photos get previews even in Chrome and Edge.
- Send notes, or just press Ctrl+V anywhere on the page to send what's on your clipboard.
- Everything stays in the tray, newest first, on every device, until you delete it. New items show up live.
- Each item says which device sent it.
- Install it like an app: "Install app" on a computer, Add to Home Screen on an iPhone. On the iPhone, Save opens the share sheet so you can put a file in Photos or Files.
- Drag a file out of the tray onto your desktop (Chrome and Edge).

## Why not Taildrop?

Tailscale already has Taildrop, and it's great for pushing one file to one device. Drop is for stuff that waits. Send a photo from your phone now and grab it on your laptop tonight. Copy a link you sent from any device. Scroll back to what you sent last week. And it handles text and your clipboard too.

## How I use it

I built Drop for myself and have used it all semester, since early October. Close to 200 photos, screenshots, PDFs and notes have gone through it between my iPhone, iPad and computers. Most of that is photos of handwritten work, plus homework PDFs going to my iPad and coming back marked up. It hasn't given me a single problem. If you already use Tailscale, I'd recommend trying it.

## What you need

- A Windows PC to keep Drop on, with [Node.js](https://nodejs.org) 18 or newer
- [Tailscale](https://tailscale.com/download) on that PC and on every device you want to use Drop from, signed in to the same account

## Install

1. Install Tailscale on the PC and sign in.
2. Install Node.js.
3. Download this repo (Code, then Download ZIP), unzip it and double-click `install.cmd`.

The installer copies Drop to `%LOCALAPPDATA%\Drop`, sets it to start with Windows and turns on Tailscale Serve. If Tailscale prints a link, open it and click Enable so your tailnet can use HTTPS. Then Drop opens in your browser. If Tailscale can't turn the address on, run `install.cmd` as administrator.

To add your phone, install Tailscale on it and sign in. In Drop on the PC, click "Add a device" and scan the QR code. In Safari, tap Share, then Add to Home Screen.

## How it works

`server.js` is a plain Node HTTP server listening only on `127.0.0.1:8080`, so nothing on your Wi-Fi or the internet can reach it directly. `tailscale serve` puts it on your tailnet at an HTTPS address, and that does three things:

- Your phone can reach the PC from any network. That includes cellular, and campus or office Wi-Fi that stops devices from seeing each other.
- The page gets real HTTPS. Browsers want that before they'll let a page be installed as an app or read your clipboard.
- Only your devices can open it. Tailscale passes along the sender's address, which is how Drop knows to label an item "From iphone".

New items reach every open page through Server-Sent Events. The item list is a JSON file in `%LOCALAPPDATA%\Drop\data`, and files keep their own names in `Downloads\Drop`.

## Moving to another PC

On the new PC, open `https://<your-old-pc>.<your-tailnet>.ts.net/setup.cmd`. You get a one-file installer with Drop inside it. Running it sets Drop up on the new PC and copies over your items and files.

## Security

- Any device that can reach the PC over your tailnet can open Drop. If you've shared the PC with other people in Tailscale, they can open it too.
- Drop only answers requests addressed to `localhost` or a `.ts.net` name, and it refuses changes sent from other websites. A page you visit can't read your tray or post to it.
- The page loads fonts from Google Fonts and the QR code library from cdnjs. When a HEIC photo needs a preview, it loads a decoder from jsDelivr.

## Commands

```
node server.js                 run in this console
node server.js --background    run hidden and restart if it stops (what Windows startup uses)
node server.js --import <url>  copy the items and files from another Drop
node test.js                   run the checks
```

Settings come from environment variables: `PORT` (8080), `DROP_DIR` (`Downloads\Drop`) and `DATA` (`data` next to `server.js`).

## Uninstall

In PowerShell:

```powershell
Get-CimInstance Win32_Process -Filter "Name='node.exe'" | ? CommandLine -like '*\Drop\server.js*' | % { Stop-Process -Id $_.ProcessId }
tailscale serve reset
Remove-Item "$([Environment]::GetFolderPath('Startup'))\Drop.lnk", "$env:LOCALAPPDATA\Drop" -Recurse
```

`tailscale serve reset` clears every Serve setting on that PC, so skip it if you share anything else that way. Your files stay in `Downloads\Drop`.

## License

MIT
