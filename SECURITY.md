# Security

This document covers how to verify a release download, the state of code
signing, and the database key rotation procedure. The workflows and the
packaging configuration are documented where they live

## Verifying a downloaded installer

Every release publishes a SHA-256 checksums file next to each installer:

- Windows: `SHA256SUMS-windows.txt` (the `.exe`)
- macOS: `SHA256SUMS-macos.txt` (the `.dmg` files)
- Linux: `SHA256SUMS-linux.txt` (the `.AppImage` and the `.deb`)

Each file lists the SHA-256 hash of its installer(s). Before running an
installer, download the checksums file for your platform into the same
folder as the installer and check the hash.

macOS:

```sh
shasum -a 256 -c SHA256SUMS-macos.txt
```

Linux:

```sh
sha256sum -c SHA256SUMS-linux.txt
```

A matching installer prints `OK`. If it prints `FAILED`, or the file is
not listed, do not run the installer — re-download it, and if it still
does not match, the release may have been tampered with.

Windows (PowerShell):

```powershell
(Get-FileHash <installer-file> -Algorithm SHA256).Hash
```

Compare the hash it prints (case-insensitively) with the hash for that
installer in `SHA256SUMS-windows.txt`. If they differ, do not run the
installer.

## Code signing

Release installers are built only from the public source code by the
public release-build workflow on GitHub-hosted runners, so a release
binary is traceable to the exact public commit and workflow run that
produced it. Windows signing through SignPath (SignPath Foundation
free code signing for open source projects) is being set up; see
[CODE_SIGNING_POLICY.md](CODE_SIGNING_POLICY.md) for the policy, roles,
and current status. Until the first signed release ships, the Windows
and macOS installers are **unsigned** and first-run warnings
(SmartScreen on Windows, Gatekeeper on macOS) are expected. No signing
certificate, key, or SignPath API token is committed to this
repository; the API token lives only as a GitHub Actions secret in the
public source repository. The SHA-256 checksums above are the way to
confirm a download is the one that was released; for a signed Windows
release, also check Properties > Digital Signatures on the installer.

There is no auto-updater: download new releases manually from the
Releases page and verify the checksum as above.

## Release integrity

- Installers are uploaded to a GitHub Release without `--clobber`, so a
  re-run cannot silently overwrite an installer that is already attached.
  To re-package a release, delete the old installer and checksums assets
  from the release first, then re-run the desktop workflow.
- The release is only published once every installer **and** its SHA-256
  checksums file are attached.
- Third-party GitHub Actions used by the workflows are pinned to a full
  commit SHA (the version each tracks is in a trailing comment), so a
  mutable tag can never change what code a step runs.

## The public release and its token

Installers are mirrored to the public `up-tier/byoe-release` repository
fresh single-commit snapshot (README + HELP only) to the public repo's
`main` and force-moves the tag, so its two `git push --force` commands
are required by that README-only design; the public repo never carries
history or source.

The sync uses the repository secret `PUBLIC_SYNC_TOKEN`, currently a
classic personal access token for the @up-tier account with the `repo`
and `workflow` scopes. It can be replaced with a fine-grained token
scoped to the single public repository (`up-tier/byoe-release`) with
Contents read/write, but that token must be created by someone with the
@up-tier account (Settings > Developer settings > Fine-grained tokens)
and stored as the `PUBLIC_SYNC_TOKEN` secret; it cannot be created from
this workflow. Until then the classic token stays in use.

## Core app state encryption

The core app state (`AppStateData`: recipes, broker registrations,
account snapshots with positions/cash, sleeves, settings, audit logs)
is encrypted at rest with the same whole-blob AES-256-GCM envelope as
the trade database (magic header `UPSTATE1`, fresh IV per save; the
crypto is shared code in `src/core/storage/dbEncryption.ts`). The
serialized state lives in local storage under `uptier_byoe_state_v2`.

- The 32-byte state key is random per machine and is stored only in
  the Electron secure vault under the named key `state:core-state-key`,
  wrapped by `safeStorage` (DPAPI / Keychain / Secret Service). The
  renderer holds the unwrapped key in memory only; it is never written
  to local storage, and there is no generic decrypt bridge — the
  renderer can ask the vault only for named keys.
- **No migration.** The pre-encryption plaintext state
  (`uptier_byoe_state_v1`) is deleted unread on first run of an
  encrypted build. The app is pre-release with a single tester who
  wipes old data on upgrade; a backup-file restore is the way back.
- **Fallback.** When the vault bridge is absent (web preview) or the
  OS keychain is unavailable, the state is stored as plaintext JSON
  under the same v2 key and the mode is disclosed in the UI (Orders
  tab) as not encrypted — encryption never locks the user out. If a
  keychain later becomes available, a plaintext blob is re-saved
  encrypted on load.
- **Corruption.** If a v2 blob cannot be decrypted or parsed, it is
  left untouched and saves are blocked; the app shows an error gate
  whose only action is an explicit user reset (or a backup restore).
  A corrupt blob is never silently overwritten by a fresh state.
- **Rotation.** There is no automatic rotation. To rotate the state
  key: export a backup, quit, delete the `uptier_byoe_state_v2` local
  storage entry and the `state:core-state-key` vault entry, restart
  (a fresh key and default state are created), and import the backup.

## Database key rotation

The trade/order log is an encrypted SQLite database
(`uptier-byoe.sqlite`) whose key is a per-machine random 32-byte key,
stored keychain-encrypted as `uptier-byoe.key` in the app's user-data
folder. There is no automatic key rotation. To rotate the key manually:

1. Quit the app.
2. Export a plaintext backup from the app (HELP.md covers backup and
   restore) and confirm the backup file is complete.
3. Delete `uptier-byoe.key` and `uptier-byoe.sqlite` from the user-data
   folder.
4. Restart the app. It generates a fresh key and an empty database.
5. Import the backup. Confirm your orders, fills and cost basis are
   intact before deleting the old key file or the old database copy.

Keep the old key file and a copy of the old database until the restore
is confirmed: a copy of the old encrypted database can only be opened
with the old key.
