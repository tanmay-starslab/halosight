# Release signing for in-app updates

Until these steps are done, the desktop app cannot install updates itself. At launch (and every 6 hours) it checks GitHub Releases and shows a card with a Download button for the right installer, and says that automatic install is off for this build.

Once a release is signed and the matching public key is embedded, the same card offers Install and restart.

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

5. Install that first signed release by hand. Builds without the key (0.9.x) cannot update themselves into it. From then on the app offers Install and restart for every later signed release.

To check: on a signed build, Help, Check for Updates offers Install and restart instead of a download link.

The public key is never typed into `src-tauri/tauri.conf.json` (its `plugins.updater.pubkey` stays empty in the repository); the release workflow passes it through a generated `updater.conf.json` using the `TAURI_UPDATER_PUBKEY` variable.
