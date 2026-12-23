# Release signing for in-app updates

The desktop app has one update control: a small pill at the right end of the header. It is hidden while the app is up to date and during a check. The app checks 25 seconds after launch and then every 6 hours, and stays silent when the check fails. Help, Check for Updates (and the command palette entry) runs the same check on request and shows the same popover; a manual check ignores Skip.

What you see in each state:

| Pill | When | Popover |
| --- | --- | --- |
| Update available | A newer release exists and this build cannot install it (every 0.9.x build, or any build without the key) | Version, the start of the release notes, Download (the installer for your OS and CPU, or the Releases page), Release notes, Skip this version. It says that this build cannot install updates itself. |
| Downloading 42% | Signed build with the key: the update downloads in the background and is checked against the key | Version, notes, progress |
| Restart to update (blue) | The download is ready | Restart to update, Later, Release notes. Nothing is installed until you press Restart to update; Later keeps the pill. |
| Restarting | After Restart to update | Buttons are locked |
| Updated to 0.9.5 | Once, on the first launch after the version went up | The notes of that release, Release notes, Close |

If a background download fails the pill returns to Update available with the reason. Skip this version hides the pill until a newer version appears. Escape closes the popover and returns focus to the pill. In windows up to 1360 pixels wide the pill is an icon with the same colours and tooltip, so the header never overlaps.

Until the steps below are done, no build can install updates itself: the pill only offers Download. Once a release is signed and the matching public key is embedded, later releases show Downloading, then Restart to update.

These steps are one time and need the repository owner. Nothing here has been run for you and no key exists yet.

1. Generate the key pair on your own machine:

   ```
   npx tauri signer generate -w ~/.tauri/halosight.key
   ```

   Pick a password. This prints the public key and writes the private key file.

2. Back up the private key file and its password in two places you control (password manager plus an offline copy). If the key is lost, installed apps can never accept another update and every user must reinstall by hand. Never commit it.

3. In the GitHub repository settings, add:
   - secret `TAURI_SIGNING_PRIVATE_KEY`: the full contents of the private key file
   - secret `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`: the password from step 1
   - variable `TAURI_UPDATER_PUBKEY`: the public key printed in step 1 (not secret)

4. Cut a release as usual. The release build merges the public key into `plugins.updater.pubkey` and uploads `latest.json` with the signatures.

5. Install that first signed release by hand. Builds without the key (0.9.x) cannot update themselves into it. From then on the app downloads every later signed release in the background and shows Restart to update.

To check: on a signed build, the pill shows Restart to update once the download has finished, instead of Update available with a download link.

The public key is never typed into `src-tauri/tauri.conf.json` (its `plugins.updater.pubkey` stays empty in the repository); the release workflow passes it through a generated `updater.conf.json` using the `TAURI_UPDATER_PUBKEY` variable.
